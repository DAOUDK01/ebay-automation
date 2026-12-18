/**
 * Instant messages via eBay Platform Notifications (Trading API).
 *
 * Each connected account is subscribed (SetNotificationPreferences) to AskSellerQuestion and
 * MyMessagesM2MMessage. eBay then POSTs a SOAP message to /api/ebay/notifications the moment a buyer
 * writes. We treat it purely as a "check now" signal: nothing in the payload is trusted or stored - a
 * normal messages sync fetches the new messages from eBay. With EBAY_DEV_ID set, the payload's
 * signature is verified too; repeated notifications for one account are throttled.
 *
 * The eBay keyset may be shared with another app, so we never change a main ApplicationURL that is
 * already set: we add a named delivery URL (DeliveryURLDetails) and point only our users at it
 * (DeliveryURLName). eBay refuses named URLs while the keyset has no main URL at all (error 21546
 * "Preference DeliveryURL is required"), so in that case only we set the main URL to ours too.
 */
import { createHash } from "node:crypto";
import { Schema, model, type Types } from "mongoose";
import { env } from "../../config/env";
import { txt, xmlEscape, type TradingClient } from "../../lib/ebay/trading";
import { logger } from "../../lib/logger";

export const NOTIFY_EVENTS = ["AskSellerQuestion", "MyMessagesM2MMessage"] as const;
export const DELIVERY_NAME = "listing_optimizer_messages";
/** at most one notification-triggered sync per account in this window (more are folded into it) */
export const THROTTLE_MS = 20_000;
/** eBay's timestamps must be this fresh for a signed notification to count */
const MAX_SKEW_MS = 10 * 60_000;

// ---------------------------------------------------------------- per-store subscription state

const notifySchema = new Schema(
  {
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, unique: true },
    enabledAt: { type: Date, default: null },
    url: { type: String, default: "" },
    error: { type: String, default: "" },
    lastAttemptAt: { type: Date, default: null },
    lastNotificationAt: { type: Date, default: null },
    lastEvent: { type: String, default: "" },
    notifications: { type: Number, default: 0 },
    /** what eBay itself reports about the subscription (see checkSubscription) */
    checkedAt: { type: Date, default: null },
    check: { type: Schema.Types.Mixed, default: null },
    /** new-message alerts of the REST Notification API (see push.ts) */
    pushEnabledAt: { type: Date, default: null },
    pushUrl: { type: String, default: "" },
    pushError: { type: String, default: "" },
    pushCheckedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
export const MessageNotify = model("MessageNotify", notifySchema);

/** Where eBay should send notifications (must be public https). */
export function notificationUrl(): string {
  const base = env.publicApiUrl || `${env.frontendUrl.replace(/\/+$/, "")}/api`;
  return `${base}/ebay/notifications`;
}

// ---------------------------------------------------------------- subscribe

/** setAppUrl: also make `url` the keyset's main ApplicationURL (only when it has none). */
export function buildSubscribeXml(url: string, setAppUrl = false) {
  return (
    `<ApplicationDeliveryPreferences>` +
    (setAppUrl ? `<ApplicationURL>${xmlEscape(url)}</ApplicationURL>` : "") +
    `<ApplicationEnable>Enable</ApplicationEnable>` +
    `<DeviceType>Platform</DeviceType>` +
    `<DeliveryURLDetails><DeliveryURLName>${DELIVERY_NAME}</DeliveryURLName><DeliveryURL>${xmlEscape(url)}</DeliveryURL><Status>Enable</Status></DeliveryURLDetails>` +
    `</ApplicationDeliveryPreferences>` +
    `<DeliveryURLName>${DELIVERY_NAME}</DeliveryURLName>` +
    `<UserDeliveryPreferenceArray>` +
    NOTIFY_EVENTS.map((e) => `<NotificationEnable><EventType>${e}</EventType><EventEnable>Enable</EventEnable></NotificationEnable>`).join("") +
    `</UserDeliveryPreferenceArray>`
  );
}

/** Subscribe one account. Never throws: the outcome is saved for the status shown in the app. */
export async function subscribe(storeId: Types.ObjectId, trading: Pick<TradingClient, "call">, url = notificationUrl()) {
  const now = new Date();
  if (!/^https:\/\//i.test(url)) {
    const error = "Instant messages need a public https address (set PUBLIC_API_URL / FRONTEND_URL)";
    await MessageNotify.updateOne({ storeId }, { $set: { error, lastAttemptAt: now, url } }, { upsert: true });
    return { ok: false, error };
  }
  // the keyset's current main URL: "" = none set, null = couldn't read it (then leave it alone)
  let appUrl: string | null = null;
  let readError = "";
  try {
    const prefs = await trading.call("GetNotificationPreferences", "<PreferenceLevel>Application</PreferenceLevel>", 1);
    appUrl = txt(prefs?.ApplicationDeliveryPreferences?.ApplicationURL).trim();
  } catch (e: any) {
    // not fatal: try the subscription anyway
    readError = String(e?.message ?? e).slice(0, 200);
  }
  let setAppUrl = appUrl === "";
  try {
    try {
      await trading.call("SetNotificationPreferences", buildSubscribeXml(url, setAppUrl), 1);
    } catch (e: any) {
      // 21546 = eBay wants a main URL, i.e. the keyset has none: nothing of another app's to keep
      if (setAppUrl || !/\[21546\]/.test(String(e?.message ?? e))) throw e;
      setAppUrl = true;
      await trading.call("SetNotificationPreferences", buildSubscribeXml(url, true), 1);
    }
    await MessageNotify.updateOne({ storeId }, { $set: { enabledAt: now, url, error: "", lastAttemptAt: now } }, { upsert: true });
    return { ok: true, error: "" };
  } catch (e: any) {
    const error = String(e?.message ?? e).slice(0, 400);
    const main = appUrl === null ? `unreadable (${readError})` : appUrl ? "set" : "none";
    logger.warn(`instant messages: subscribe failed for ${storeId} (keyset main URL: ${main}; sent ours: ${setAppUrl}): ${error}`);
    await MessageNotify.updateOne({ storeId }, { $set: { error, lastAttemptAt: now, url } }, { upsert: true });
    return { ok: false, error };
  }
}

/** when this process started: a failure from before a deploy is retried once by the new code */
const STARTED_AT = Date.now();

/** Subscribe if never done, if the address changed, or retry a failure once a day (and after a restart). */
export async function ensureSubscribed(storeId: Types.ObjectId, trading: Pick<TradingClient, "call">, startedAt = STARTED_AT) {
  const url = notificationUrl();
  const st = await MessageNotify.findOne({ storeId }).lean();
  const fresh = st?.enabledAt && st.url === url && !st.error;
  const last = st?.lastAttemptAt ? new Date(st.lastAttemptAt).getTime() : 0;
  const retryDue = !last || last < startedAt || Date.now() - last > 24 * 3600_000;
  if (fresh || (st?.error && !retryDue)) return null;
  return subscribe(storeId, trading, url);
}

// ---------------------------------------------------------------- check (read only)

const list = (v: any): any[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);

/** Our own address in full; of any other (the keyset may be shared with another app) only the host. */
function showUrl(raw: string, ours: string): string {
  if (!raw) return "";
  if (raw === ours) return "ours";
  try {
    return `other: ${new URL(raw).host}`;
  } catch {
    return "other: unreadable address";
  }
}

export interface SubscriptionCheck {
  app: { enabled: string; mainUrl: string; named: { name: string; url: string; status: string }[] } | { error: string };
  user: { deliveryName: string; events: { event: string; enable: string }[] } | { error: string };
  /** the last 2 days */
  usage: { delivered: number; queuedNew: number; queuedPending: number; expired: number; errors: number; details: string[] } | { error: string };
}

/**
 * Ask eBay what it has saved for this account's alerts and whether it delivered any. Only Get... calls:
 * nothing on eBay changes. Each part fails on its own.
 */
export async function checkSubscription(trading: Pick<TradingClient, "call">, url = notificationUrl(), now = new Date()): Promise<SubscriptionCheck> {
  const part = async <T>(run: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await run();
    } catch (e: any) {
      return { error: String(e?.message ?? e).slice(0, 300) };
    }
  };
  const app = await part(async () => {
    const r = await trading.call("GetNotificationPreferences", "<PreferenceLevel>Application</PreferenceLevel>", 1);
    const p = r?.ApplicationDeliveryPreferences;
    return {
      enabled: txt(p?.ApplicationEnable),
      mainUrl: showUrl(txt(p?.ApplicationURL).trim(), url),
      named: list(p?.DeliveryURLDetails).map((d) => ({
        name: txt(d.DeliveryURLName) === DELIVERY_NAME ? DELIVERY_NAME : "(another app's)",
        url: showUrl(txt(d.DeliveryURL).trim(), url),
        status: txt(d.Status),
      })),
    };
  });
  const user = await part(async () => {
    const r = await trading.call("GetNotificationPreferences", "<PreferenceLevel>User</PreferenceLevel>", 1);
    return {
      deliveryName: txt(r?.DeliveryURLName),
      events: list(r?.UserDeliveryPreferenceArray?.NotificationEnable).map((e) => ({ event: txt(e.EventType), enable: txt(e.EventEnable) })),
    };
  });
  const usage = await part(async () => {
    const from = new Date(now.getTime() - 2 * 86_400_000);
    const r = await trading.call("GetNotificationsUsage", `<StartTime>${from.toISOString()}</StartTime><EndTime>${now.toISOString()}</EndTime>`, 1);
    const s = r?.NotificationStatistics;
    const n = (v: any) => Number(txt(v)) || 0;
    return {
      delivered: n(s?.DeliveredCount),
      queuedNew: n(s?.QueuedNewCount),
      queuedPending: n(s?.QueuedPendingCount),
      expired: n(s?.ExpiredCount),
      errors: n(s?.ErrorCount),
      details: list(r?.NotificationDetailsArray?.NotificationDetails)
        .slice(0, 5)
        .map((d) => [txt(d.Type), txt(d.DeliveryStatus), showUrl(txt(d.DeliveryURL).trim(), url), txt(d.ErrorMessage).slice(0, 150)].filter(Boolean).join(" / ")),
    };
  });
  return { app, user, usage };
}

/** Once a day, and after a restart: save what eBay reports and write it to the log. Never throws. */
export async function checkIfDue(storeId: Types.ObjectId, trading: Pick<TradingClient, "call">, startedAt = STARTED_AT) {
  try {
    const st = await MessageNotify.findOne({ storeId }).select("checkedAt").lean();
    const last = st?.checkedAt ? new Date(st.checkedAt).getTime() : 0;
    if (last >= startedAt && Date.now() - last < 24 * 3600_000) return null;
    const check = await checkSubscription(trading);
    await MessageNotify.updateOne({ storeId }, { $set: { checkedAt: new Date(), check } }, { upsert: true });
    logger.info(`instant messages: eBay's alert settings for ${storeId}: ${JSON.stringify(check)}`);
    return check;
  } catch (e: any) {
    logger.warn(`instant messages: couldn't check the alert settings for ${storeId}: ${e?.message ?? e}`);
    return null;
  }
}

// ---------------------------------------------------------------- receive

const dropped = new Map<string, { at: number; more: number }>();
/** Say why an alert was ignored; at most once a minute per reason, since anyone can post to the address. */
export function logDropped(reason: string, detail = "", now = Date.now()): boolean {
  const d = dropped.get(reason);
  if (d && now - d.at < 60_000) {
    d.more++;
    return false;
  }
  logger.warn(`instant messages: ignored a notification - ${reason}${detail ? ` (${detail})` : ""}${d?.more ? `, and ${d.more} more since the last such line` : ""}`);
  dropped.set(reason, { at: now, more: 0 });
  return true;
}

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "i").exec(xml);
  return m ? m[1].trim() : "";
};

export interface ParsedNotification {
  event: string;
  recipient: string;
  timestamp: string;
  signature: string;
}

export function parseNotification(xml: string): ParsedNotification {
  return {
    event: tag(xml, "NotificationEventName"),
    recipient: tag(xml, "RecipientUserID"),
    timestamp: tag(xml, "Timestamp"),
    signature: tag(xml, "NotificationSignature"),
  };
}

/** eBay's signature: Base64(MD5(Timestamp + DevID + AppID + CertID)). */
export const expectedSignature = (timestamp: string, devId: string, appId: string, certId: string) =>
  createHash("md5").update(`${timestamp}${devId}${appId}${certId}`).digest("base64");

export type Verdict = "valid" | "invalid" | "unverified";

/** "unverified" = no Dev ID configured, so we can't check (the notification is only a hint anyway). */
export function verifyNotification(n: ParsedNotification, keys = { devId: env.ebay.devId, appId: env.ebay.clientId, certId: env.ebay.clientSecret }, now = Date.now()): Verdict {
  if (!keys.devId || !keys.appId || !keys.certId) return "unverified";
  if (!n.signature || !n.timestamp) return "invalid";
  const ts = Date.parse(n.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_MS) return "invalid";
  return n.signature === expectedSignature(n.timestamp, keys.devId, keys.appId, keys.certId) ? "valid" : "invalid";
}

/** Throttled "sync this account's messages now": a burst of notifications becomes one or two syncs. */
export function makeTrigger(run: (storeId: string) => Promise<unknown>, throttleMs = THROTTLE_MS) {
  const state = new Map<string, { running: boolean; again: boolean; last: number }>();
  const fire = async (storeId: string): Promise<void> => {
    const s = state.get(storeId) ?? { running: false, again: false, last: 0 };
    state.set(storeId, s);
    if (s.running) {
      s.again = true;
      return;
    }
    const wait = s.last + throttleMs - Date.now();
    if (wait > 0) {
      if (!s.again) {
        s.again = true;
        setTimeout(() => {
          s.again = false;
          void fire(storeId);
        }, wait).unref?.();
      }
      return;
    }
    s.running = true;
    s.last = Date.now();
    try {
      await run(storeId);
    } catch (e: any) {
      logger.warn(`instant messages: sync for ${storeId} failed: ${e?.message ?? e}`);
    } finally {
      s.running = false;
      if (s.again) {
        s.again = false;
        setTimeout(() => void fire(storeId), Math.max(0, s.last + throttleMs - Date.now())).unref?.();
      }
    }
  };
  return fire;
}
