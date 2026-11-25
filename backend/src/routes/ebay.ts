/** Connect an eBay seller account via OAuth (user consent). */
import express, { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import { encrypt } from "../lib/crypto";
import { consentUrl, exchangeCode, seedUserToken, USER_SCOPES } from "../lib/ebay/auth";
import { TradingClient } from "../lib/ebay/trading";
import { logger } from "../lib/logger";
import { requireAuth } from "../middleware/auth";
import { HttpError, parseBody } from "../middleware/error";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../models/Store";
import { makeTrigger, MessageNotify, parseNotification, subscribe, verifyNotification } from "../modules/messages/notifications";
import { runAccountSync } from "../services/accountSync";

const router = Router();

// ------------------------------------------------------------- instant messages (eBay Platform Notifications)

/** a notification means "this account has new messages": run its messages sync now (throttled; swappable in tests) */
export const notificationDeps = {
  syncNow: makeTrigger(async (storeId) => {
    const store = (await Store.findById(storeId)) as StoreDocument | null;
    if (store) await runAccountSync(store, ["messages"]);
  }),
};

/** eBay POSTs a SOAP envelope here. Answer 200 at once; the payload is only a hint, never trusted. */
router.post("/notifications", express.text({ type: () => true, limit: "2mb" }), async (req, res) => {
  res.status(200).send("OK");
  try {
    const n = parseNotification(typeof req.body === "string" ? req.body : "");
    const verdict = verifyNotification(n);
    if (verdict === "invalid") {
      logger.warn(`instant messages: ignored a notification with a bad signature (${n.event || "no event"})`);
      return;
    }
    if (!n.recipient) return;
    const rx = new RegExp(`^${n.recipient.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
    const stores = await Store.find({ ebayUserId: rx }).select("_id").lean();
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

async function connectStore(userId: string, code: string) {
  const tokens = await exchangeCode(code);
  const ebayUserId = await new TradingClient(async () => tokens.accessToken, 0).getUserId();
  if (!ebayUserId) throw new Error("Could not read the eBay username for this account");
  const store = await Store.findOneAndUpdate(
    { userId, ebayUserId },
    {
      $set: {
        "auth.refreshTokenEnc": encrypt(tokens.refreshToken),
        "auth.refreshTokenExpiresAt": tokens.refreshExpiresAt,
        "auth.scopes": USER_SCOPES,
      },
      $unset: { "auth.rejectedAt": "", "auth.rejectedError": "" },
      $setOnInsert: {
        name: ebayUserId,
        settings: { ...structuredClone(DEFAULT_SETTINGS), excludeSeller: ebayUserId },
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
  return store!;
}

/** Step 1: frontend asks for the eBay consent URL and redirects the browser there. */
router.get("/connect-url", requireAuth, (req, res) => {
  const state = jwt.sign({ uid: req.userId }, env.jwtSecret, { expiresIn: "20m" });
  res.json({ url: consentUrl(state) });
});

/** Step 2 (automatic): eBay redirects here (set as the RuName "Auth accepted URL"). */
router.get("/callback", async (req, res) => {
  const fail = (msg: string) => res.redirect(`${env.frontendUrl}/stores?ebayError=${encodeURIComponent(msg)}`);
  const code = String(req.query.code ?? "");
  const state = String(req.query.state ?? "");
  if (!code) return fail("eBay did not return an authorization code (consent declined?)");
  let uid: string;
  try {
    uid = (jwt.verify(state, env.jwtSecret) as { uid: string }).uid;
  } catch {
    return fail("Connection link expired - please try again");
  }
  try {
    const store = await connectStore(uid, code);
    res.redirect(`${env.frontendUrl}/stores/${store._id}?connected=1`);
  } catch (e: any) {
    logger.error("eBay connect failed", e);
    fail(e?.message ?? "eBay connection failed");
  }
});

/** Step 2 (manual fallback): paste the URL eBay redirected to (useful on localhost without https). */
router.post("/exchange", requireAuth, async (req, res) => {
  const { redirectUrl } = parseBody(z.object({ redirectUrl: z.string().min(5) }), req.body);
  let code = redirectUrl.trim();
  try {
    const u = new URL(redirectUrl);
    code = u.searchParams.get("code") ?? code;
  } catch {
    /* raw code pasted */
  }
  if (!code) throw new HttpError(400, "No code found in that URL");
  const store = await connectStore(req.userId!, decodeURIComponent(code));
  res.json({ store: { id: String(store._id), name: store.name, ebayUserId: store.ebayUserId } });
});

export default router;
