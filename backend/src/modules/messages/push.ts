/**
 * Instant messages via eBay's REST Notification API (topic NEW_MESSAGE).
 *
 * This replaces the Trading API platform notifications in notifications.ts as the way alerts arrive: eBay
 * accepted that subscription but never created an alert for it. The old one is left in place (harmless).
 *
 *  - one "destination" (our address) per eBay keyset, managed with the app's own token
 *  - one NEW_MESSAGE subscription per connected account, made with that account's token; it needs the
 *    commerce.message + commerce.notification.subscription permissions, so older accounts must reconnect
 *  - eBay proves the address is ours with a GET ?challenge_code=, then POSTs signed JSON to it
 *
 * As before, an alert is only a "check now" signal: a normal messages sync reads the message from eBay.
 * The keyset may be shared with another app, so destinations and subscriptions that aren't ours are not touched.
 */
import { createHash, createHmac, createVerify } from "node:crypto";
import type { Types } from "mongoose";
import { env } from "../../config/env";
import { appAccessToken, SCOPE_MESSAGE, SCOPE_NOTIFY } from "../../lib/ebay/auth";
import { SellClient } from "../../lib/ebay/sell";
import { logger } from "../../lib/logger";
import { MessageNotify } from "./notifications";

const API = "/commerce/notification/v1";
export const TOPIC = "NEW_MESSAGE";
const DESTINATION_NAME = "listing_optimizer_messages";

export type RestApi = Pick<SellClient, "get" | "post" | "put">;

/** Where eBay sends the alerts. The same string is part of the challenge answer, so it must not vary. */
export function pushUrl(): string {
  const base = env.publicApiUrl || `${env.frontendUrl.replace(/\/+$/, "")}/api`;
  return `${base}/ebay/message-events`;
}

/** Shared secret for eBay's address check (32-80 letters/digits): derived, so api and worker agree without a new setting. */
export const verificationToken = () => createHmac("sha256", env.encryptionKey).update("ebay-message-events").digest("hex");

export const challengeResponse = (code: string, token = verificationToken(), url = pushUrl()) =>
  createHash("sha256").update(code).update(token).update(url).digest("hex");

/** Client for the keyset-level calls (topics, destinations, public keys). */
export const appClient = (): RestApi => new SellClient(appAccessToken);

export const canPush = (scopes: string[] | undefined) => [SCOPE_MESSAGE, SCOPE_NOTIFY].every((s) => (scopes ?? []).includes(s));

// ---------------------------------------------------------------- subscribe

/** Every row of a continuation_token paged list. */
async function listAll(api: RestApi, path: string, key: string): Promise<any[]> {
  const rows: any[] = [];
  let token = "";
  for (let page = 0; page < 20; page++) {
    const r: any = await api.get(`${API}${path}`, { limit: 100, continuation_token: token });
    rows.push(...(r?.[key] ?? []));
    const next = String(r?.next ?? "");
    token = next ? (new URL(next, "https://api.ebay.com").searchParams.get("continuation_token") ?? "") : "";
    if (!token) break;
  }
  return rows;
}

const errorId = (e: any) => Number(e?.body?.errors?.[0]?.errorId ?? 0);

async function ensureDestination(app: RestApi, url: string): Promise<string> {
  const find = async () => (await listAll(app, "/destination", "destinations")).find((d) => d?.deliveryConfig?.endpoint === url);
  const body = { name: DESTINATION_NAME, status: "ENABLED", deliveryConfig: { endpoint: url, verificationToken: verificationToken() } };
  let mine = await find();
  if (!mine) {
    let failure: unknown = null;
    try {
      await app.post(`${API}/destination`, body);
    } catch (e: any) {
      // 195003: eBay wants an address for its "your endpoint is down" mails first; never overwrite one
      if (errorId(e) === 195003 && env.ebay.alertEmail) {
        await app.put(`${API}/config`, { alertEmail: env.ebay.alertEmail });
        await app.post(`${API}/destination`, body);
      } else if (errorId(e) === 195003) {
        throw new Error("eBay needs an alert email for this app first (set EBAY_ALERT_EMAIL on the server)");
      } else failure = e;
    }
    // the api and the worker may both have tried: what counts is that it exists now
    mine = await find();
    if (!mine) throw failure ?? new Error("eBay didn't list the new alerts address yet");
  }
  // disabled, or marked down by eBay after failed deliveries
  if (mine.status !== "ENABLED") await app.put(`${API}/destination/${encodeURIComponent(mine.destinationId)}`, body);
  return String(mine.destinationId);
}

async function ensureSubscription(app: RestApi, user: RestApi, destinationId: string) {
  const mine = (await listAll(user, "/subscription", "subscriptions")).filter((s) => s?.topicId === TOPIC);
  const ours = mine.find((s) => s.destinationId === destinationId);
  if (ours) {
    if (ours.status !== "ENABLED") await user.post(`${API}/subscription/${encodeURIComponent(ours.subscriptionId)}/enable`);
    return;
  }
  if (mine.length) throw new Error("Another app already receives this account's message alerts through the same eBay keys");
  const topic: any = await app.get(`${API}/topic/${TOPIC}`);
  const payload = (topic?.supportedPayloads ?? []).find((p: any) => !p.deprecated && p.deliveryProtocol === "HTTPS");
  if (!payload) throw new Error("eBay doesn't offer new-message alerts to this app");
  await user.post(`${API}/subscription`, {
    topicId: TOPIC,
    status: "ENABLED",
    destinationId,
    payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: payload.schemaVersion },
  });
}

/** Set up (or repair) one account's alerts. Never throws: the outcome is saved for the status shown in the app. */
export async function subscribePush(storeId: Types.ObjectId, user: RestApi, app: RestApi = appClient()) {
  const url = pushUrl();
  const now = new Date();
  if (!/^https:\/\//i.test(url)) return { ok: false, error: "Instant messages need a public https address (set PUBLIC_API_URL / FRONTEND_URL)" };
  let error = "";
  try {
    await ensureSubscription(app, user, await ensureDestination(app, url));
  } catch (e: any) {
    error = String(e?.message ?? e).slice(0, 400) || "unknown error";
    logger.warn(`instant messages: couldn't set up new-message alerts for ${storeId}: ${error}`);
  }
  const before = await MessageNotify.findOneAndUpdate(
    { storeId },
    { $set: { pushUrl: url, pushError: error, pushCheckedAt: now } },
    { upsert: true },
  ).lean();
  if (!error && (!before?.pushEnabledAt || before.pushError)) {
    await MessageNotify.updateOne({ storeId }, { $set: { pushEnabledAt: now } });
    logger.info(`instant messages: new-message alerts are set up for ${storeId}`);
  }
  return { ok: !error, error };
}

const STARTED_AT = Date.now();

/** Once a day, after a restart, or when the address changed; nothing until the account has the permissions. */
export async function ensurePush(store: { _id: Types.ObjectId; auth?: { scopes?: string[] } | null }, user: RestApi, app?: RestApi, startedAt = STARTED_AT) {
  const url = pushUrl();
  if (!canPush(store.auth?.scopes) || !/^https:\/\//i.test(url)) return null;
  const st = await MessageNotify.findOne({ storeId: store._id }).select("pushUrl pushCheckedAt").lean();
  const last = st?.pushCheckedAt ? new Date(st.pushCheckedAt).getTime() : 0;
  if (st?.pushUrl === url && last >= startedAt && Date.now() - last < 24 * 3600_000) return null;
  return subscribePush(store._id, user, app);
}

// ---------------------------------------------------------------- receive

const KEY_TTL_MS = 3600_000;
const MAX_KEY_READS_PER_MIN = 10;
export interface PublicKey {
  pem: string;
  /** "sha1" unless eBay says otherwise */
  digest: string;
}
const keys = new Map<string, PublicKey & { at: number }>();
let keyReads: number[] = [];

/** eBay's public key `kid` (cached an hour). Reads are capped: anyone can post made-up key ids to the address. */
export async function publicKey(kid: string, app: RestApi = appClient(), now = Date.now()): Promise<PublicKey> {
  const c = keys.get(kid);
  if (c && now - c.at < KEY_TTL_MS) return c;
  keyReads = keyReads.filter((t) => now - t < 60_000);
  if (keyReads.length >= MAX_KEY_READS_PER_MIN) throw new Error("too many unknown signature keys");
  keyReads.push(now);
  const r: any = await app.get(`${API}/public_key/${encodeURIComponent(kid)}`);
  const raw = String(r?.key ?? "").replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
  if (!raw) throw new Error("eBay returned no public key");
  const digest = String(r?.digest ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const key = {
    pem: `-----BEGIN PUBLIC KEY-----\n${raw.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n`,
    digest: ["sha256", "sha384", "sha512"].includes(digest) ? digest : "sha1",
  };
  if (keys.size > 50) keys.clear();
  keys.set(kid, { ...key, at: now });
  return key;
}

/**
 * Is this alert signed by eBay? "" = yes, otherwise why not (safe to log: no message content).
 * X-EBAY-SIGNATURE = base64 of { kid, signature }. Signed is the JSON body: checked as the exact bytes received,
 * then as eBay's own SDK rebuilds it (parsed + stringified; differs when eBay escapes characters, e.g. \u00e4).
 * Throws when the key couldn't be read (then eBay should try again).
 */
export async function pushProblem(header: string, raw: Buffer | undefined, body: unknown, getKey: (kid: string) => Promise<PublicKey> = publicKey): Promise<string> {
  if (!header) return "no signature header";
  let sig: { kid?: unknown; signature?: unknown };
  try {
    sig = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return "signature header unreadable";
  }
  if (typeof sig?.kid !== "string" || !/^[\w-]{1,100}$/.test(sig.kid) || typeof sig.signature !== "string") return "signature header incomplete";
  let key: PublicKey;
  try {
    key = await getKey(sig.kid);
  } catch (e: any) {
    if (e?.status === 404) return "eBay doesn't know its key";
    throw e;
  }
  const rebuilt = Buffer.from(JSON.stringify(body) ?? "");
  const signature = sig.signature;
  const signed = (data: Buffer) => createVerify(key.digest).update(data).verify(key.pem, signature, "base64");
  try {
    if ((raw && signed(raw)) || signed(rebuilt)) return "";
  } catch (e: any) {
    return `signature couldn't be checked: ${String(e?.message ?? e).slice(0, 100)}`;
  }
  return `signature doesn't match (${key.digest}, ${raw?.length ?? 0} bytes received, ${rebuilt.length} rebuilt, ${raw?.equals(rebuilt) ? "same" : "different"})`;
}

export interface PushEvent {
  topic: string;
  recipient: string;
  fromEbay: boolean;
}

export function parsePush(body: any): PushEvent {
  const d = body?.notification?.data;
  return {
    topic: String(body?.metadata?.topic ?? ""),
    recipient: String(d?.recipientUsername ?? ""),
    fromEbay: d?.conversationType === "FROM_EBAY",
  };
}
