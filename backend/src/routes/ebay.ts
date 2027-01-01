/** Connect an eBay seller account via OAuth (user consent). */
import express, { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import { encrypt } from "../lib/crypto";
import { consentUrl, exchangeCode, seedUserToken, USER_SCOPES } from "../lib/ebay/auth";
import { TradingClient } from "../lib/ebay/trading";
import { logger } from "../lib/logger";
import { SellClient } from "../lib/ebay/sell";
import { businessOf, isAdmin } from "../lib/access";
import { requireAuth, sessionUser } from "../middleware/auth";
import { HttpError, parseBody } from "../middleware/error";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../models/Store";
import { logDropped, makeTrigger, MessageNotify, parseNotification, subscribe, verifyNotification } from "../modules/messages/notifications";
import { challengeResponse, parsePush, subscribePush, TOPIC, type PublicKey, pushProblem } from "../modules/messages/push";
import { runAccountSync } from "../services/accountSync";

const router = Router();

// ------------------------------------------------------------- instant messages (eBay Platform Notifications)

/** a notification means "this account has new messages": run its messages sync now (throttled; swappable in tests) */
export const notificationDeps = {
  syncNow: makeTrigger(async (storeId) => {
    const store = (await Store.findById(storeId)) as StoreDocument | null;
    if (store) await runAccountSync(store, ["messages"], undefined, undefined, { alert: true });
  }),
  publicKey: undefined as ((kid: string) => Promise<PublicKey>) | undefined,
};

/** eBay POSTs a SOAP envelope here. Answer 200 at once; the payload is only a hint, never trusted. */
router.post("/notifications", express.text({ type: () => true, limit: "2mb" }), async (req, res) => {
  res.status(200).send("OK");
  try {
    const n = parseNotification(typeof req.body === "string" ? req.body : "");
    const verdict = verifyNotification(n);
    if (verdict === "invalid") {
      logDropped("bad signature", `event ${JSON.stringify(n.event.slice(0, 40))}`);
      return;
    }
    if (!n.recipient) return void logDropped("no recipient in it", `event ${JSON.stringify(n.event.slice(0, 40))}`);
    const rx = new RegExp(`^${n.recipient.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
    const stores = await Store.find({ ebayUserId: rx }).select("_id").lean();
    if (!stores.length) logDropped("its recipient is not a connected store", `recipient ${JSON.stringify(n.recipient.slice(0, 64))}, event ${JSON.stringify(n.event.slice(0, 40))}`);
    for (const s of stores) {
      await MessageNotify.updateOne(
        { storeId: s._id },
        { $set: { lastNotificationAt: new Date(), lastEvent: n.event }, $inc: { notifications: 1 } },
        { upsert: true },
      );
      void notificationDeps.syncNow(String(s._id));
    }
  } catch (e: any) {
    logger.warn(`instant messages: couldn't handle a notification: ${e?.message ?? e}`);
  }
});

/** eBay checks that this address is ours before it sends anything (and again when the destination changes). */
router.get("/message-events", (req, res) => {
  const code = req.query.challenge_code;
  if (typeof code !== "string" || !code || code.length > 500) throw new HttpError(400, "challenge_code is missing");
  res.json({ challengeResponse: challengeResponse(code) });
});

/** New-message alerts (Notification API). Signed by eBay; still only a hint to sync now. */
router.post("/message-events", async (req, res) => {
  let problem: string;
  try {
    problem = await pushProblem(String(req.headers["x-ebay-signature"] ?? ""), (req as any).rawBody, req.body, notificationDeps.publicKey);
  } catch (e: any) {
    // couldn't read eBay's key: not an answer about this alert, so let eBay send it again
    logDropped("signature key unreadable", String(e?.message ?? e).slice(0, 200));
    return void res.status(503).end();
  }
  if (problem) {
    logDropped("new-message alert with a bad signature", problem);
    return void res.status(412).end();
  }
  res.status(204).end();
  try {
    const n = parsePush(req.body);
    if (n.topic !== TOPIC || n.fromEbay) return; // eBay's own mails aren't buyer messages
    const rx = new RegExp(`^${n.recipient.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
    const stores = n.recipient ? await Store.find({ ebayUserId: rx }).select("_id").lean() : [];
    for (const s of stores) {
      await MessageNotify.updateOne(
        { storeId: s._id },
        { $set: { lastNotificationAt: new Date(), lastEvent: n.topic }, $inc: { notifications: 1 } },
        { upsert: true },
      );
      void notificationDeps.syncNow(String(s._id));
    }
    if (!stores.length) {
      // eBay may send an account id instead of the username: check every account that has alerts on
      logDropped("new-message alert for an unknown account name, so all accounts with alerts were checked");
      const all = await MessageNotify.find({ pushEnabledAt: { $ne: null }, pushError: "" }).select("storeId").lean();
      for (const s of all) void notificationDeps.syncNow(String(s.storeId));
    }
  } catch (e: any) {
    logger.warn(`instant messages: couldn't handle an alert: ${e?.message ?? e}`);
  }
});

/** Claude spend a month for an account that only needs replies and questions answered */
const SERVICE_BUDGET_USD = 20;

/** `service`: connected from Customer Service. An account that is already connected stays what it is, and is shown there too. */
async function connectStore(userId: string, code: string, service = false) {
  const tokens = await exchangeCode(code);
  const ebayUserId = await new TradingClient(async () => tokens.accessToken, 0).getUserId();
  if (!ebayUserId) throw new Error("Could not read the eBay username for this account");
  const settings = { ...structuredClone(DEFAULT_SETTINGS), excludeSeller: ebayUserId };
  if (service) settings.claude.monthlyBudgetUsd = SERVICE_BUDGET_USD;
  const isNew = !(await Store.exists({ userId, ebayUserId }));
  const store = await Store.findOneAndUpdate(
    { userId, ebayUserId },
    {
      $set: {
        "auth.refreshTokenEnc": encrypt(tokens.refreshToken),
        "auth.refreshTokenExpiresAt": tokens.refreshExpiresAt,
        "auth.scopes": USER_SCOPES,
        ...(service ? { inService: true } : {}),
        // the worker takes over after the first read below
        ...(service && isNew ? { accountSyncAt: new Date() } : {}),
      },
      $unset: { "auth.rejectedAt": "", "auth.rejectedError": "" },
      $setOnInsert: {
        name: ebayUserId,
        purpose: service ? "service" : "full",
        settings,
        runner: { enabled: false, lastError: "" },
      },
    },
    { upsert: true, new: true },
  );
  // the optimizer's last error was the refused connection: it no longer applies
  await Store.updateOne({ _id: store!._id, "runner.lastError": /rejected this account's connection/ }, { $set: { "runner.lastError": "" } });
  seedUserToken(String(store!._id), tokens.accessToken, tokens.accessExpiresAt);
  logger.info(`eBay account ${ebayUserId} connected for user ${userId}`);
  // instant messages: subscribe in the background (never blocks or fails the connection)
  void subscribe(store!._id, new TradingClient(async () => tokens.accessToken, store!.siteId));
  void subscribePush(store!._id, new SellClient(async () => tokens.accessToken)).catch((e) => logger.warn("instant messages: setup after connecting failed", e));
  // its messages and orders right away: the worker may be busy reading another account's listings
  if (service && isNew) {
    void runAccountSync(store as unknown as StoreDocument, ["messages", "orders"]).catch((e) => logger.warn(`first read of ${ebayUserId} failed: ${e?.message ?? e}`));
  }
  return store!;
}

/** The user who started this connection and where, or null when the link is expired or not ours. */
function stateUser(state: string): { uid: string; service: boolean } | null {
  try {
    const { uid, service } = jwt.verify(state, env.jwtSecret) as { uid?: unknown; service?: unknown };
    return typeof uid === "string" && uid ? { uid, service: service === true } : null;
  } catch {
    return null;
  }
}

const LINK_EXPIRED = "Connection link expired - please try again";
/** Without this check, a seller who opens someone else's link would connect their eBay account to that person's login. */
const OTHER_USER = "This connection was started by a different user. Sign in and click Connect eBay account yourself.";

/** Step 1: frontend asks for the eBay consent URL and redirects the browser there. ?service=1 = for Customer Service. */
router.get("/connect-url", requireAuth, (req, res) => {
  const service = req.query.service === "1";
  const state = jwt.sign({ uid: req.userId, ...(service ? { service } : {}) }, env.jwtSecret, { expiresIn: "20m" });
  res.json({ url: consentUrl(state, service) });
});

/** Step 2 (automatic): eBay redirects here (set as the RuName "Auth accepted URL"). */
router.get("/callback", async (req, res) => {
  const code = String(req.query.code ?? "");
  const state = String(req.query.state ?? "");
  const from = stateUser(state);
  const page = `${env.frontendUrl}/${from?.service ? "service" : "stores"}`;
  const fail = (msg: string) => res.redirect(`${page}?ebayError=${encodeURIComponent(msg)}`);
  if (!code) return fail("eBay did not return an authorization code (consent declined?)");
  if (!from) return fail(LINK_EXPIRED);
  const signedIn = await sessionUser(req);
  if (!signedIn) {
    // eBay may send the browser straight to the API's own address, where the website's cookie isn't sent:
    // the website finishes through /exchange, which checks who is signed in
    return res.redirect(`${page}?${new URLSearchParams({ ebayCode: code, ebayState: state })}`);
  }
  if (businessOf(signedIn) !== from.uid || !isAdmin(signedIn)) return fail(OTHER_USER);
  try {
    const store = await connectStore(from.uid, code, from.service);
    res.redirect(from.service ? `${page}?connected=${encodeURIComponent(store.name)}` : `${page}/${store._id}?connected=1`);
  } catch (e: any) {
    logger.error("eBay connect failed", e);
    fail(e?.message ?? "eBay connection failed");
  }
});

/** Step 2 (from the website: see /callback), or the manual fallback: paste the URL eBay redirected to (useful on localhost without https). */
router.post("/exchange", requireAuth, async (req, res) => {
  const body = parseBody(
    z.union([z.object({ code: z.string().min(1), state: z.string().min(1) }), z.object({ redirectUrl: z.string().min(5) })]),
    req.body,
  );
  let code: string;
  let state: string | null;
  if ("code" in body) {
    ({ code, state } = body);
  } else {
    code = body.redirectUrl.trim();
    state = null;
    try {
      const u = new URL(code);
      code = u.searchParams.get("code") ?? code;
      state = u.searchParams.get("state");
    } catch {
      /* raw code pasted */
    }
    code = decodeURIComponent(code);
  }
  const from = state === null ? null : stateUser(state);
  if (state !== null) {
    if (!from) throw new HttpError(400, LINK_EXPIRED);
    if (from.uid !== req.userId) throw new HttpError(403, OTHER_USER);
  }
  const store = await connectStore(req.userId!, code, from?.service);
  res.json({ store: { id: String(store._id), name: store.name, ebayUserId: store.ebayUserId } });
});

export default router;
