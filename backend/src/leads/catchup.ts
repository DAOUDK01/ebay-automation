/**
 * Catch up from WATI: reads conversations through WATI's API and stores what its webhook didn't deliver.
 * WATI switches a webhook off for good after enough failed deliveries, so without this every message since is lost.
 *
 * - quick run (hourly): contacts WATI changed lately, which includes every new customer
 * - full run (daily, after the token is saved, and "Catch up now"): every contact, because WATI does not change a
 *   contact's lastUpdated when somebody known writes again
 *
 * Runs in the API process, like the webhook, so one customer's messages are stored one after another. Messages carry
 * the same id here and in the webhook: running twice, or stopping halfway, stores nothing twice.
 */
import type { Types } from "mongoose";
import { recordReply } from "../customers/link";
import { decrypt } from "../lib/crypto";
import { logger, sleep } from "../lib/logger";
import { noteReply } from "../team/wati";
import { LeadMessage, WatiSettings } from "./models";
import { ingestMessage } from "./process";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const DEFAULT_DAYS = 14;
const PAGE = 50;
/** a run that hasn't reported for this long died with its process */
const STALE_MS = 5 * MIN;
/** a message this fresh may still be on its way through the webhook */
const GRACE_MS = 5 * MIN;

/** replaced in tests */
export const catchUpDeps = { fetch: ((...a: Parameters<typeof fetch>) => fetch(...a)) as typeof fetch, pauseMs: 400, retryMs: 3000 };

class WatiError extends Error {
  constructor(
    message: string,
    /** the whole run is pointless (wrong token), not just this request */
    readonly fatal = false,
  ) {
    super(message);
  }
}

/** One read from WATI. The token never appears in errors or logs. */
async function watiGet(endpoint: string, token: string, path: string): Promise<any> {
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(catchUpDeps.retryMs * attempt);
    let res: Response;
    try {
      res = await catchUpDeps.fetch(`${endpoint}/api/v1/${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      last = "WATI didn't answer";
      continue;
    }
    if (res.status === 401 || res.status === 403) throw new WatiError("WATI doesn't accept this API token: make a new one in WATI and save it here", true);
    if (res.status === 429 || res.status >= 500) {
      last = res.status === 429 ? "WATI asked us to slow down" : `WATI had a problem (${res.status})`;
      const wait = Number(res.headers.get("retry-after"));
      if (wait > 0) await sleep(Math.min(wait, 60) * 1000);
      continue;
    }
    if (!res.ok) throw new WatiError(`WATI answered ${res.status}`, res.status === 404 && path.startsWith("getContacts"));
    const json: any = await res.json().catch(() => null);
    if (!json) throw new WatiError("WATI's answer couldn't be read");
    return json;
  }
  throw new WatiError(last);
}

/** "Bearer eyJ..." as WATI shows it -> the token itself */
export const cleanToken = (s: string) => s.trim().replace(/^bearer\s+/i, "").trim();

/** Does WATI accept this token for this account? Throws the reason if not. */
export async function checkToken(endpoint: string, token: string) {
  const r = await watiGet(endpoint, token, "getContacts?pageSize=1&pageNumber=1");
  if (!Array.isArray(r.contact_list)) throw new WatiError("WATI didn't return this account's contacts: check the account number");
}

/** An agent's own answer in WATI (not the bot's): their name, else "" */
export function agentOf(b: any): string {
  const operator = String(b.operatorName ?? "").trim().slice(0, 60);
  return !operator || b.chatbotTriggeredEventId || b.botType || /\bbot\b/i.test(operator) ? "" : operator;
}

/** when it was sent: the webhook and the API give the same second */
export const sentAt = (b: any): Date =>
  b.timestamp && /^\d+$/.test(String(b.timestamp)) ? new Date(Number(b.timestamp) * 1000) : b.created ? new Date(b.created) : new Date();

interface Contact {
  waId: string;
  name: string;
  sourceUrl: string;
  updated: number;
}

async function listContacts(endpoint: string, token: string, beat: () => Promise<unknown>): Promise<Contact[]> {
  const out = new Map<string, Contact>();
  for (let page = 1; page <= 1000; page++) {
    const r = await watiGet(endpoint, token, `getContacts?pageSize=${PAGE}&pageNumber=${page}`);
    const list: any[] = Array.isArray(r.contact_list) ? r.contact_list : [];
    for (const c of list) {
      const waId = String(c.wAid ?? "");
      if (!/^\d{6,20}$/.test(waId) || out.has(waId)) continue;
      const updated = Date.parse(c.lastUpdated ?? "");
      out.set(waId, {
        waId,
        name: String(c.fullName ?? "").slice(0, 100),
        sourceUrl: String((c.customParams ?? []).find((p: any) => p?.name === "source_url")?.value ?? ""),
        updated: Number.isFinite(updated) ? updated : Date.now(),
      });
    }
    if (!list.length || !r.link?.nextPage) break;
    await beat();
    await sleep(catchUpDeps.pauseMs);
  }
  return [...out.values()].sort((a, b) => b.updated - a.updated); // newest customers first
}

/** One contact's messages since then, oldest first. */
async function messagesSince(endpoint: string, token: string, waId: string, since: number): Promise<any[]> {
  const out = new Map<string, any>();
  for (let page = 1; page <= 20; page++) {
    const r = await watiGet(endpoint, token, `getMessages/${waId}?pageSize=${PAGE}&pageNumber=${page}`);
    const items = r.messages?.items;
    if (!Array.isArray(items)) throw new WatiError("WATI didn't return the conversation");
    let older = false;
    for (const m of items) {
      const at = sentAt(m).getTime();
      if (at < since) older = true;
      else if (m.eventType === "message" && m.id) out.set(String(m.id), m);
    }
    if (older || items.length < PAGE) break; // newest first; this answer's "nextPage" is always empty
    await sleep(catchUpDeps.pauseMs);
  }
  return [...out.values()].sort((a, b) => sentAt(a).getTime() - sentAt(b).getTime());
}

/** Store what is missing from one conversation. */
async function storeMissing(userId: Types.ObjectId, c: Contact, msgs: any[]) {
  const known = new Set(await LeadMessage.find({ userId, waMessageId: { $in: msgs.map((m) => String(m.id)) } }).distinct("waMessageId"));
  const lastReply = msgs.reduce((t, m) => (m.owner === true && agentOf(m) ? Math.max(t, sentAt(m).getTime()) : t), 0);
  let found = 0;
  let newest: Date | null = null;
  for (const m of msgs) {
    const at = sentAt(m);
    if (m.owner === true) {
      const operator = agentOf(m);
      if (!operator) continue;
      const text = String(m.text ?? "");
      const signer = await noteReply(userId, { waId: c.waId, operator, email: m.operatorEmail, text, type: String(m.type ?? "text"), conversationId: String(m.conversationId ?? ""), at });
      await recordReply(userId, { waId: c.waId, operator: signer || operator, text, at });
      continue;
    }
    if (known.has(String(m.id))) continue;
    const lead = await ingestMessage(userId, {
      waMessageId: String(m.id),
      waId: c.waId,
      name: c.name === c.waId ? "" : c.name,
      text: String(m.text ?? ""),
      type: String(m.type ?? "text"),
      conversationId: String(m.conversationId ?? ""),
      sourceUrl: c.sourceUrl,
      at,
      recovered: true,
      answered: at.getTime() <= lastReply,
    });
    if (!lead) continue;
    found++;
    newest = at;
  }
  return { found, newest };
}

/** Claim and run whatever is due, one account at a time. Called every few seconds by the API process. */
export async function catchUpDue(now = Date.now()) {
  const all = await WatiSettings.find({ "catchUp.tokenEnc": { $gt: "" } }).select("_id catchUp").lean();
  for (const s of all) {
    const c: any = s.catchUp ?? {};
    if (c.running && c.beatAt && now - +c.beatAt < STALE_MS) continue;
    // a run that died is started again as it was
    const full = !!c.requestedAt || (c.running && c.full) || !c.fullThrough || now - +c.fullThrough >= DAY;
    const lastTry = Math.max(+(c.startedAt ?? 0), +(c.finishedAt ?? 0));
    if (!c.requestedAt && !c.running && now - lastTry < HOUR) continue;
    const claimed: any = await WatiSettings.findOneAndUpdate(
      { _id: s._id, "catchUp.beatAt": c.beatAt ?? null, "catchUp.running": { $ne: !c.running } },
      {
        $set: {
          "catchUp.running": true, "catchUp.full": full, "catchUp.startedAt": new Date(now), "catchUp.beatAt": new Date(now),
          "catchUp.checked": 0, "catchUp.total": 0, "catchUp.found": 0,
        },
      },
      { returnDocument: "after" },
    ).lean();
    if (claimed) await run(claimed, full, now);
  }
}

async function run(st: any, full: boolean, now: number) {
  const mine = { _id: st._id };
  const c = st.catchUp;
  const set = (v: object) => WatiSettings.updateOne(mine, { $set: v });
  const beat = (v: object = {}) => set({ "catchUp.beatAt": new Date(), ...v });
  const done: Record<string, unknown> = { "catchUp.running": false, "catchUp.error": "" };
  let checked = 0;
  let found = 0;
  let failed = 0;
  let missedAt: Date | null = null;
  try {
    const token = decrypt(c.tokenEnc);
    const asked = c.requestedAt ? +c.requestedAt - (c.days || DEFAULT_DAYS) * DAY : Infinity;
    const through = full ? c.fullThrough : c.through;
    // an hour of overlap: messages already stored are skipped
    const since = Math.min(asked, through ? +through - HOUR : now - DEFAULT_DAYS * DAY);
    const everyone = await listContacts(st.endpoint, token, beat);
    const contacts = full ? everyone : everyone.filter((x) => x.updated >= since - DAY);
    await beat({ "catchUp.total": contacts.length });
    let inARow = 0;
    for (const contact of contacts) {
      try {
        const r = await storeMissing(st.userId, contact, await messagesSince(st.endpoint, token, contact.waId, since));
        found += r.found;
        if (r.newest && (!missedAt || r.newest > missedAt) && r.newest.getTime() < Date.now() - GRACE_MS) missedAt = r.newest;
        inARow = 0;
      } catch (e: any) {
        failed++;
        if (e?.fatal || ++inARow >= 5) throw e;
        logger.warn(`WATI catch-up: one conversation skipped: ${e?.message ?? e}`);
      }
      checked++;
      if (checked % 5 === 0) await beat({ "catchUp.checked": checked, "catchUp.found": found });
      // the token was removed or replaced meanwhile
      if (checked % 25 === 0 && (await WatiSettings.findOne(mine).select("catchUp.tokenEnc").lean())?.catchUp?.tokenEnc !== c.tokenEnc) break;
      await sleep(catchUpDeps.pauseMs);
    }
    if (failed) done["catchUp.error"] = `${failed} conversation${failed === 1 ? "" : "s"} couldn't be read: they are tried again`;
    // everything up to the start of this run is in (unless something was skipped: the next run looks there again)
    else if (checked === contacts.length) {
      done["catchUp.through"] = new Date(now);
      if (full) done["catchUp.fullThrough"] = new Date(now);
    }
  } catch (e: any) {
    // our own database or code errors aren't shown as they are
    done["catchUp.error"] = e instanceof WatiError ? e.message : "The catch-up stopped unexpectedly: it is tried again within the hour";
    logger.warn(`WATI catch-up stopped: ${e?.message ?? e}`);
  }
  if (missedAt) done["catchUp.missedAt"] = missedAt;
  await set({ ...done, "catchUp.finishedAt": new Date(), "catchUp.checked": checked, "catchUp.found": found });
  // asked for again while this ran: that request stays
  if (c.requestedAt) await WatiSettings.updateOne({ ...mine, "catchUp.requestedAt": c.requestedAt }, { $set: { "catchUp.requestedAt": null } });
  if (found) logger.info(`WATI catch-up: ${found} missed message(s) stored from ${checked} conversation(s)`);
}

/** no customer message for this long is unusual for a shop with ads running */
export const QUIET_HOURS = 4;

/**
 * Is WATI still delivering? "missed" = the catch-up found messages newer than the last delivery (it is broken),
 * "quiet" = nothing for hours (it may be), "" = fine or never set up.
 */
export function deliveryState(s: any, now = Date.now()): "" | "quiet" | "missed" {
  const last = +(s.lastWebhookAt ?? 0);
  const missed = +(s.catchUp?.missedAt ?? 0);
  if (missed > last) return "missed";
  if (!last || now - last < QUIET_HOURS * HOUR) return "";
  // the catch-up looked after that and WATI has nothing new either: just a quiet time
  const c = s.catchUp ?? {};
  if (c.tokenEnc && !c.error && c.through && now - +c.through < 2 * HOUR) return "";
  return "quiet";
}
