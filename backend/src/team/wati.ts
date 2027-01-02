/**
 * What the team does in WATI, and what it still owes customers.
 *
 * WATI tells us about every reply and who sent it. It has no event or field for an agent opening a chat, for being
 * online, or for a chat's unread messages. So "active" goes by replies, chats opened from the Hub and calls, and
 * "unanswered" is what customers wrote since our last contact.
 * Who replied: the code word at the end of the message (codes.ts), else the WATI login it was sent from.
 */
import { createHash } from "node:crypto";
import { Schema, model, type Types } from "mongoose";
import { Call } from "../calls/models";
import { OPEN, WAITING } from "../customers/crm";
import { teamMember } from "../customers/fill";
import { phoneKey, who } from "../customers/link";
import { Customer } from "../customers/models";
import { deliveryState } from "../leads/catchup";
import { Lead, LeadMessage, WatiSettings } from "../leads/models";
import { logger } from "../lib/logger";
import { oneAtATime } from "../lib/oneAtATime";
import { signedBy, signersOf } from "./codes";
import { kindOf } from "./promise";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** a promise older than this is history, not something to remind of */
const PROMISE_DAYS = 30;
/** who shares a WATI login goes by the code words of this long */
const SIGNED_DAYS = 30;
/** how far back customers' messages count as waiting for an answer here */
export const UNANSWERED_DAYS = 7;

const replySchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  /** the same for the webhook and the catch-up, which bring the same reply */
  key: { type: String, required: true },
  /** the customer's number (customers/link.ts phoneKey) */
  chat: { type: String, required: true },
  operator: { type: String, default: "" },
  email: { type: String, default: "" },
  kind: { type: String, enum: ["promise", "courtesy", "answer"], required: true },
  /** of a promise only: the customer's log keeps the rest */
  text: { type: String, default: "" },
  /** its last letters, where the code word stands; "" = a picture or voice note */
  end: { type: String },
  /** whose code word it ends with; null = nobody's */
  signedBy: { type: Schema.Types.ObjectId, default: null },
  at: { type: Date, required: true },
});
replySchema.index({ userId: 1, key: 1 }, { unique: true });
replySchema.index({ userId: 1, chat: 1, at: 1 });
replySchema.index({ userId: 1, at: 1 });
replySchema.index({ at: 1 }, { expireAfterSeconds: (100 * DAY) / 1000 });
export const WatiReply = model("WatiReply", replySchema);

/** a promise nobody has kept yet, one per customer */
const promiseSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  chat: { type: String, required: true },
  conversationId: { type: String, default: "" },
  /** null = nothing is owed */
  firstAt: { type: Date, default: null },
  /** "still checking": the reminder counts from the last one */
  lastAt: { type: Date, default: null },
  text: { type: String, default: "" },
  operator: { type: String, default: "" },
  email: { type: String, default: "" },
  signedBy: { type: Schema.Types.ObjectId, default: null },
  /** somebody said the customer has been answered another way */
  doneAt: { type: Date, default: null },
  doneBy: { type: String, default: "" },
});
promiseSchema.index({ userId: 1, chat: 1 }, { unique: true });
promiseSchema.index({ userId: 1, lastAt: 1 });
export const WatiPromise = model("WatiPromise", promiseSchema);

/** everybody who ever answered in WATI */
const operatorSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  name: { type: String, required: true },
  email: { type: String, default: "" },
  lastReplyAt: { type: Date, default: null },
});
operatorSchema.index({ userId: 1, name: 1 }, { unique: true });
export const WatiOperator = model("WatiOperator", operatorSchema);

interface Reply {
  waId: string;
  operator: string;
  email?: string;
  text: string;
  type?: string;
  conversationId?: string;
  at: Date;
}

/** Two requests can insert the same one at the same moment: the second then finds it there. */
async function upsert(run: () => PromiseLike<any>) {
  try {
    return await run();
  } catch (e: any) {
    if (e?.code !== 11000) throw e;
    return run();
  }
}

/**
 * An agent answered in WATI. Gives the name of whoever signed it with their code word, or "".
 * Never fails: the customer's record must be updated whatever happens here.
 */
export async function noteReply(userId: Types.ObjectId, r: Reply): Promise<string> {
  let by = "";
  try {
    const signed = signedBy(r.text, await signersOf(userId));
    by = signed?.person.name ?? "";
    const chat = phoneKey(r.waId);
    if (!chat || r.at.getTime() < Date.now() - 90 * DAY) return by;
    const email = String(r.email ?? "").trim().toLowerCase().slice(0, 200);
    const key = `${chat}:${Math.floor(r.at.getTime() / 1000)}:${createHash("sha1").update(r.text).digest("hex").slice(0, 12)}`;
    // "Thank you AT" is still only a courtesy
    const kind = kindOf(signed ? signed.rest : r.text, r.type);
    const res = await upsert(() =>
      WatiReply.updateOne({ userId, key }, { $setOnInsert: { chat, operator: r.operator, email, at: r.at }, $set: { kind, text: kind === "promise" ? r.text.slice(0, 300) : "", end: r.text.trim().slice(-END), signedBy: signed?.person._id ?? null } }, { upsert: true }),
    );
    if (!res.upsertedCount && !res.modifiedCount) return by;
    await upsert(() => WatiOperator.updateOne({ userId, name: r.operator }, { $max: { lastReplyAt: r.at }, ...(email ? { $set: { email } } : {}) }, { upsert: true }));
    await settle(userId, chat, r.conversationId);
  } catch (e: any) {
    logger.warn(`WATI reply not counted for the team's activity: ${e?.message ?? e}`);
  }
  return by;
}
const END = 40;

/** Somebody's code word changed: whose the replies of the last weeks are. */
export async function signAgain(userId: Types.ObjectId) {
  const [people, replies]: [any[], any[]] = await Promise.all([
    signersOf(userId),
    WatiReply.find({ userId, at: { $gte: new Date(Date.now() - SIGNED_DAYS * DAY) }, end: { $gt: "" } }).select("end signedBy chat kind").lean(),
  ]);
  const changed = replies.flatMap((r) => {
    const id = signedBy(r.end, people)?.person._id ?? null;
    return String(id) === String(r.signedBy ?? null) ? [] : [{ r, id }];
  });
  if (!changed.length) return;
  await WatiReply.bulkWrite(changed.map(({ r, id }) => ({ updateOne: { filter: { _id: r._id }, update: { $set: { signedBy: id as any } } } })));
  for (const chat of new Set(changed.filter((x) => x.r.kind === "promise").map((x) => x.r.chat))) await settle(userId, chat);
}

/**
 * What this customer is still owed, worked out from all replies: the catch-up brings old ones late.
 * A promise stands until a reply that is neither another promise nor a mere "thank you".
 */
const settle = (userId: Types.ObjectId, chat: string, conversationId = "") =>
  oneAtATime(`promise:${userId}:${chat}`, async () => {
    const [replies, before]: [any[], any] = await Promise.all([
      WatiReply.find({ userId, chat, kind: { $ne: "courtesy" }, at: { $gte: new Date(Date.now() - PROMISE_DAYS * DAY) } }).sort({ at: 1, _id: 1 }).lean(),
      WatiPromise.findOne({ userId, chat }).lean(),
    ]);
    /** the promises since the last real answer */
    const owing: any[] = [];
    for (const r of replies) {
      if (r.kind === "answer" || (before?.doneAt && r.at <= before.doneAt)) owing.length = 0;
      else owing.push(r);
    }
    const first = owing[0];
    const last = owing.at(-1);
    if (!last && !before) return;
    await upsert(() =>
      WatiPromise.updateOne(
        { userId, chat },
        {
          $set: {
            firstAt: first?.at ?? null, lastAt: last?.at ?? null, text: last?.text ?? "", operator: last?.operator ?? "", email: last?.email ?? "", signedBy: last?.signedBy ?? null,
            ...(conversationId ? { conversationId } : {}),
          },
        },
        { upsert: true },
      ),
    );
  });

/** which login a WATI name belongs to: by email address, else by name as the team writes it */
export function matcher(people: any[], team: string[]) {
  const on = people.filter((u) => u.active !== false);
  const names = on.map((u) => u.name || u.email);
  return (operator: string, email = ""): any | null => {
    const byEmail = email && on.find((u) => u.email === email);
    if (byEmail) return byEmail;
    const name = teamMember(names, operator) ?? teamMember(names, teamMember(team, operator) ?? "");
    return name ? on[names.indexOf(name)] : null;
  };
}

/**
 * Whose a reply is. Signed: the signer's. Else the person's whose WATI login it is, unless they sign themselves and
 * others sign on that login too: then nobody can tell.
 */
async function credits(userId: Types.ObjectId, people: any[], team: string[], now: Date) {
  const rows: { _id: { operator: string; email: string; signedBy: unknown }; at: Date; today: number }[] = await WatiReply.aggregate([
    { $match: { userId, at: { $gte: new Date(now.getTime() - SIGNED_DAYS * DAY) } } },
    {
      $group: {
        _id: { operator: "$operator", email: "$email", signedBy: { $ifNull: ["$signedBy", null] } },
        at: { $max: "$at" },
        // written ones of the last day; a picture can't carry a code word
        today: { $sum: { $cond: [{ $and: [{ $gte: ["$at", new Date(now.getTime() - DAY)] }, { $gt: ["$end", ""] }] }, 1, 0] } },
      },
    },
  ]);
  const byId = new Map(people.filter((u) => u.active !== false).map((u) => [String(u._id), u]));
  const signers = new Map<string, Set<string>>();
  for (const { _id: k } of rows) if (k.signedBy && byId.has(String(k.signedBy))) signers.set(k.operator, (signers.get(k.operator) ?? new Set()).add(String(k.signedBy)));
  const own = matcher(people, team);
  const of = (operator: string, email = "", signed: unknown = null): any | null => {
    if (signed) return byId.get(String(signed)) ?? null;
    const u = own(operator, email);
    return u && (!u.watiCodes?.length || [...(signers.get(operator) ?? [])].every((id) => id === String(u._id))) ? u : null;
  };
  return { rows, of, own, signers };
}
type Credits = Awaited<ReturnType<typeof credits>>;

export interface Owed {
  id: string;
  /** the login of who promised; null = no login has that WATI name */
  memberId: string | null;
  by: string;
  name: string;
  phone: string;
  customerId: string | null;
  chatLink: string;
  text: string;
  promisedAt: Date;
  lastAt: Date;
  /** the reminder comes then */
  dueAt: Date;
  due: boolean;
}

/** Customers who were told "we will let you know" and heard nothing since, longest waiting first. */
export async function owedTo(userId: Types.ObjectId, people: any[], afterHours: number, now: Date, known?: Credits): Promise<Owed[]> {
  const [rows, st]: [any[], any] = await Promise.all([
    WatiPromise.find({ userId, lastAt: { $gte: new Date(now.getTime() - PROMISE_DAYS * DAY) } }).sort({ firstAt: 1 }).limit(1000).lean(),
    WatiSettings.findOne({ userId }).select("team endpoint").lean(),
  ]);
  if (!rows.length) return [];
  const chats = rows.map((r) => r.chat);
  const [customers, leads]: [any[], any[]] = await Promise.all([
    Customer.find({ userId, phoneKey: { $in: chats } }).select("name company phone phoneKey stage activities.type activities.at").lean(),
    Lead.find({ userId, waId: { $in: chats } }).select("waId name").sort({ lastMessageAt: 1 }).lean(),
  ]);
  const customer = new Map(customers.map((c) => [c.phoneKey, c]));
  const leadName = new Map(leads.map((l) => [phoneKey(l.waId), l.name]));
  const account = /\/(\d{4,})\/?$/.exec(st?.endpoint ?? "")?.[1];
  const { of } = known ?? (await credits(userId, people, st?.team ?? [], now));
  return rows.flatMap((r) => {
    const c = customer.get(r.chat);
    if (c?.stage === "lost") return [];
    // told on the phone, in the shop or by email
    if ((c?.activities ?? []).some((a: any) => ["call", "visit", "email"].includes(a.type) && a.at > r.lastAt)) return [];
    const u = of(r.operator, r.email, r.signedBy);
    const dueAt = new Date(r.lastAt.getTime() + afterHours * HOUR);
    return [
      {
        id: String(r._id), memberId: u ? String(u._id) : null, by: u ? u.name || u.email : r.operator, name: c ? who(c) : leadName.get(r.chat) || `+${r.chat}`, phone: `+${r.chat}`,
        customerId: c ? String(c._id) : null, chatLink: account && r.conversationId ? `https://live.wati.io/${account}/teamInbox/${r.conversationId}` : "",
        text: r.text, promisedAt: r.firstAt, lastAt: r.lastAt, dueAt, due: dueAt <= now,
      },
    ];
  });
}

/** The customer was answered another way. `memberId`: only if this person promised it. false = there is no such promise. */
export async function markDone(userId: Types.ObjectId, id: string, by: string, people: any[], memberId: string | null) {
  const p: any = /^[0-9a-f]{24}$/i.test(id) ? await WatiPromise.findOne({ _id: id, userId, lastAt: { $ne: null } }).lean() : null;
  if (!p) return false;
  if (memberId) {
    const st: any = await WatiSettings.findOne({ userId }).select("team").lean();
    if (String((await credits(userId, people, st?.team ?? [], new Date())).of(p.operator, p.email, p.signedBy)?._id) !== memberId) return false;
  }
  await WatiPromise.updateOne({ _id: p._id }, { $set: { doneAt: new Date(), doneBy: by } });
  await settle(userId, p.chat);
  return true;
}

// ---------------------------------------------------------------- is somebody working?

export type Activity =
  | "working" // did something lately
  | "quiet" // nothing lately, but nobody waits for them either
  | "idle" // nothing lately, and customers wait
  | "unlinked" // no WATI reply of theirs was ever seen
  | "unknown"; // WATI isn't telling us about replies

export interface WatiView {
  state: Activity | null;
  /** the newest of reply, opened chat and call */
  lastAt: Date | null;
  lastReplyAt: Date | null;
  lastOpenedAt: Date | null;
  lastOpenedName: string;
  lastCallAt: Date | null;
  /** since they checked in to this shift */
  replies: number;
  customers: number;
  /** their customers' messages since our last contact (the last 7 days), from how many customers, since when */
  unread: number;
  waiting: number;
  waitingSince: Date | null;
  promised: number;
  promisedDue: number;
}

const byMember = <T extends { at: Date }>(map: Map<string, T>, id: string, x: T) => {
  const old = map.get(id);
  if (!old || x.at > old.at) map.set(id, x);
};

/** what customers wrote since we last contacted them, per agent's name ("" = nobody's) */
async function unanswered(userId: Types.ObjectId, now: Date) {
  const since = new Date(now.getTime() - UNANSWERED_DAYS * DAY);
  const out = new Map<string, { unread: number; waiting: number; since: Date }>();
  const customers: any[] = await Customer.find({ userId, stage: OPEN, lastInboundAt: { $gte: since }, ...WAITING } as any).select("phoneKey assignee lastContactAt lastInboundAt").limit(5000).lean();
  if (!customers.length) return out;
  const leads: any[] = await Lead.find({ userId, lastMessageAt: { $gte: since }, waId: { $gt: "" } }).select("waId").lean();
  const chatOf = new Map(leads.map((l) => [String(l._id), phoneKey(l.waId)]));
  const waiting = new Map(customers.map((c) => [c.phoneKey, { c, n: 0, first: null as Date | null }]));
  const messages: any[] = await LeadMessage.find({ leadId: { $in: leads.filter((l) => waiting.has(phoneKey(l.waId))).map((l) => l._id) }, direction: "in", at: { $gte: since } })
    .select("leadId at")
    .lean();
  for (const m of messages) {
    const w = waiting.get(chatOf.get(String(m.leadId))!);
    if (!w || m.at <= (w.c.lastContactAt ?? 0)) continue;
    w.n++;
    if (!w.first || m.at < w.first) w.first = m.at;
  }
  for (const { c, n, first } of waiting.values()) {
    const from = first ?? c.lastInboundAt;
    const a = out.get(c.assignee ?? "") ?? { unread: 0, waiting: 0, since: from };
    out.set(c.assignee ?? "", { unread: a.unread + Math.max(1, n), waiting: a.waiting + 1, since: from < a.since ? from : a.since });
  }
  return out;
}

/**
 * Everybody's WATI activity. `at`: per login, the check-in record shown on the board and whether they are working now.
 */
export async function watiBoard(userId: Types.ObjectId, people: any[], s: { idleAfterMin: number; promiseAfterHours: number }, at: Map<string, { a: any; active: boolean }>, now: Date) {
  const starts = [...at.values()].filter((x) => x.a).map((x) => x.a.periods[0].in.getTime());
  const st: any = await WatiSettings.findOne({ userId }).select("team lastReplyAt lastWebhookAt catchUp").lean();
  const credit = await credits(userId, people, st?.team ?? [], now);
  const [operators, replies, calls, open, owed]: any[] = await Promise.all([
    WatiOperator.find({ userId }).lean(),
    starts.length ? WatiReply.find({ userId, at: { $gte: new Date(Math.min(...starts)) } }).select("operator email signedBy chat at").lean() : [],
    Call.find({ userId, createdAt: { $gte: new Date(now.getTime() - DAY) }, $or: [{ direction: "out" }, { answeredAt: { $ne: null } }] }).select("agent createdAt answeredAt endedAt status").lean(),
    unanswered(userId, now),
    owedTo(userId, people, s.promiseAfterHours, now, credit),
  ]);
  // no reply from anybody for a day, or messages the webhook missed: silence says nothing about a person then
  const connected = !!st?.lastReplyAt && now.getTime() - st.lastReplyAt.getTime() < DAY && deliveryState(st, now.getTime()) !== "missed";

  const last = new Map<string, { at: Date }>();
  const strangers: { name: string; lastReplyAt: Date }[] = [];
  for (const { _id: k, at } of credit.rows) {
    const u = credit.of(k.operator, k.email, k.signedBy);
    if (u) byMember(last, String(u._id), { at });
  }
  const recent = new Set(credit.rows.map((r) => r._id.operator));
  for (const o of operators) {
    const u = credit.own(o.name, o.email);
    // their last reply is older than what was just counted
    if (u && !recent.has(o.name) && o.lastReplyAt) byMember(last, String(u._id), { at: o.lastReplyAt });
    else if (!u && !credit.signers.has(o.name) && o.lastReplyAt && now.getTime() - o.lastReplyAt.getTime() < UNANSWERED_DAYS * DAY) strangers.push({ name: o.name, lastReplyAt: o.lastReplyAt });
  }
  /** written in the last day on a shared login, without a code word */
  const unsigned = new Map<string, number>();
  for (const { _id: k, today } of credit.rows) if (!k.signedBy && today && credit.signers.has(k.operator) && !credit.of(k.operator, k.email)) unsigned.set(k.operator, (unsigned.get(k.operator) ?? 0) + today);
  const own = new Map<string, any[]>();
  const known = new Map<string, string>(); // names repeat in every reply
  for (const r of replies) {
    const k = `${r.operator}|${r.email}|${r.signedBy ?? ""}`;
    if (!known.has(k)) known.set(k, String(credit.of(r.operator, r.email, r.signedBy)?._id ?? ""));
    const id = known.get(k)!;
    if (id) own.set(id, [...(own.get(id) ?? []), r]);
  }

  const views = new Map<string, WatiView>();
  for (const u of people) {
    const id = String(u._id);
    const name = u.name || u.email;
    const { a, active } = at.get(id) ?? { a: null, active: false };
    const mine = calls.filter((c: any) => c.agent === name);
    // talking now (a call that never ended is given up after two hours)
    const talking = mine.some((c: any) => c.status === "active" && c.answeredAt && now.getTime() - c.answeredAt.getTime() < 2 * HOUR);
    const lastCallAt = talking ? now : mine.reduce((t: Date | null, c: any) => ((c.endedAt ?? c.createdAt) > (t ?? 0) ? (c.endedAt ?? c.createdAt) : t), null);
    const lastReplyAt = last.get(id)?.at ?? null;
    const lastOpenedAt = u.watiOpenedAt ?? null;
    const lastAt = [lastReplyAt, lastOpenedAt, lastCallAt].reduce<Date | null>((t, x) => (x && (!t || x > t) ? x : t), null);
    const w = open.get(name);
    const p = owed.filter((x: Owed) => x.memberId === id);
    // somebody who has just come in gets the same minutes before their first reply
    const quietFor = a?.openSince ? now.getTime() - Math.max(lastAt?.getTime() ?? 0, a.openSince.getTime()) : 0;
    const inShift = a ? (own.get(id) ?? []).filter((r) => a.periods.some((x: any, i: number) => r.at >= x.in && (x.out ? r.at <= x.out : i === a.periods.length - 1 && active))) : [];
    const state: Activity | null = !active
      ? null
      : quietFor <= s.idleAfterMin * MIN
        ? "working"
        : !connected
          ? "unknown"
          : !lastReplyAt
            ? "unlinked"
            : w || p.some((x: Owed) => x.due)
              ? "idle"
              : "quiet";
    views.set(id, {
      state, lastAt, lastReplyAt, lastOpenedAt, lastOpenedName: u.watiOpenedName ?? "", lastCallAt,
      replies: inShift.length, customers: new Set(inShift.map((r) => r.chat)).size,
      unread: w?.unread ?? 0, waiting: w?.waiting ?? 0, waitingSince: w?.since ?? null,
      promised: p.length, promisedDue: p.filter((x: Owed) => x.due).length,
    });
  }
  const nobody = open.get("");
  const all = [...open.values()] as { unread: number; waiting: number }[];
  return {
    views,
    summary: {
      connected, lastReplyAt: (st?.lastReplyAt ?? null) as Date | null, strangers, unsigned: [...unsigned].map(([name, count]) => ({ name, count })), unassigned: nobody ? { unread: nobody.unread, waiting: nobody.waiting } : null,
      unread: all.reduce((n, x) => n + x.unread, 0), waiting: all.reduce((n, x) => n + x.waiting, 0),
      promised: owed.length, promisedDue: owed.filter((x: Owed) => x.due).length,
    },
  };
}
