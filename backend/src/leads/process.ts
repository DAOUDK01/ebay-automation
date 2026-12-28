/**
 * Customer messages -> lead records. A message is stored at once; the lead is analysed (AI reads the car /
 * parts / numbers, then checks inventory) by the worker once the customer has paused for a moment, so a burst
 * of messages costs one check.
 */
import type { Types } from "mongoose";
import { hasWords, httpsIn } from "../customers/fill";
import { phoneKey, syncLead } from "../customers/link";
import { Customer } from "../customers/models";
import { logger } from "../lib/logger";
import { oneAtATime } from "../lib/oneAtATime";
import { env } from "../config/env";
import { dedupe } from "../master/partNumbers";
import { masterSpend } from "../master/models";
import { decodeVin } from "../master/vin";
import { extractRequest } from "./extract";
import { matchInventory } from "./match";
import { Lead, LeadMessage, WatiSettings } from "./models";

/** a new message joins the customer's open lead if it was active this recently, else it starts a new lead */
export const LEAD_WINDOW_MS = 7 * 24 * 3600_000;
/** wait this long after the last message before analysing */
export const QUIET_MS = 30_000;
/** recovered leads leave the rest of the month's AI budget to customers writing now */
const RECOVERED_BUDGET_SHARE = 0.8;

type LeadDoc = InstanceType<typeof Lead>;

/** fields the team corrected by hand: the AI never overwrites them */
export const EDITABLE = ["make", "model", "year", "vin", "partDescription", "partNumbers"] as const;

/** Read the conversation again (unless only re-checking stock), check inventory, set the colour. */
export async function analyzeLead(lead: LeadDoc, opts: { reextract?: boolean } = {}): Promise<LeadDoc> {
  const st = await WatiSettings.findOne({ userId: lead.userId }).lean();
  const saving = lead.recovered && (await masterSpend(lead.userId)) >= env.masterClaudeBudgetUsd * RECOVERED_BUDGET_SHARE;
  const useClaude = st?.useClaude !== false && !saving;
  const msgs = await LeadMessage.find({ leadId: lead._id, direction: "in" }).sort({ at: 1 }).limit(60).lean();
  const text = msgs.map((m) => m.text).filter(Boolean).join("\n");
  const edited = new Set<string>((lead.get("edited") as string[]) ?? []);
  let note = saving && st?.useClaude !== false ? "Not read by the AI: the rest of this month's budget is kept for new customers." : "";
  if (opts.reextract !== false && text) {
    // only the ad's ready-made text so far: nothing for the AI to read
    const x = await extractRequest(lead.userId, hasWords(text) ? text : "", useClaude);
    note ||= x.note;
    const car = lead.car ?? ({} as any);
    if (!edited.has("make")) lead.set("car.make", x.make || car.make || "");
    if (!edited.has("model")) lead.set("car.model", x.model || car.model || "");
    if (!edited.has("year")) lead.set("car.year", x.year || car.year || "");
    if (!edited.has("vin")) lead.set("car.vin", x.vin || car.vin || "");
    if (!edited.has("partDescription") && x.partDescription) lead.partDescription = x.partDescription;
    // the whole conversation is read again each time, so this replaces earlier guesses
    if (!edited.has("partNumbers")) lead.partNumbers = dedupe(x.partNumbers).slice(0, 10);
    if (x.city) lead.city = x.city;
    if (x.condition) lead.condition = x.condition;
    if (x.searchTerms.length) lead.searchTerms = x.searchTerms;
  }
  // a VIN fills in what the customer didn't say (make / model / year); what they or the team said stays
  const vin = lead.car?.vin ?? "";
  if (vin && (!lead.car?.make || !lead.car?.model || !lead.car?.year)) {
    const d = await decodeVin(vin).catch(() => null);
    if (d) {
      if (!lead.car?.make && d.make && !edited.has("make")) lead.set("car.make", d.make);
      if (!lead.car?.model && d.model && !edited.has("model")) lead.set("car.model", d.model);
      if (!lead.car?.year && d.year && !edited.has("year")) lead.set("car.year", String(d.year));
      if (d.note) note = [note, `VIN: ${d.note}`].filter(Boolean).join(" ");
    }
  }
  lead.vehicle = [lead.car?.year, lead.car?.make, lead.car?.model].filter(Boolean).join(" ");
  const m = await matchInventory(
    lead.userId,
    {
      make: lead.car?.make ?? "",
      model: lead.car?.model ?? "",
      year: lead.car?.year ?? "",
      partNumbers: lead.partNumbers,
      partDescription: lead.partDescription,
      searchTerms: lead.searchTerms.length ? lead.searchTerms : lead.partDescription.split(/[,;]+/).map((s) => s.trim()).filter(Boolean),
    },
    hasWords(text) ? text : "",
    useClaude,
  );
  lead.availability = m.availability;
  lead.set("ai", {
    verdict: m.availability,
    summary: m.summary,
    matches: m.matches,
    checkedAt: new Date(),
    error: m.error,
    costUsd: (lead.ai?.costUsd ?? 0) + m.costUsd,
  });
  lead.extractError = note;
  lead.checkedAt = new Date();
  if (m.availability === "not_found") {
    if (!lead.assignee && st?.unavailableAssignee) lead.assignee = st.unavailableAssignee;
    if (lead.status === "new") lead.status = "sourcing";
  }
  lead.crmAt = null;
  await lead.save();
  await syncLead(lead); // its customer record fills in
  return lead;
}

export interface Incoming {
  waMessageId?: string;
  waId: string;
  name?: string;
  text: string;
  type?: string;
  at?: Date;
  source?: string;
  conversationId?: string;
  sourceUrl?: string;
  /** found by the catch-up, perhaps days later */
  recovered?: boolean;
  /** an agent has replied since */
  answered?: boolean;
}

/**
 * Store a customer message (once, even if delivered twice) on their open lead or a new one. null = duplicate.
 * One customer's messages are stored one after another: WATI delivers a burst of messages at the same moment,
 * and two at once would each start a new lead. (One API process receives the webhooks.)
 */
export function ingestMessage(userId: Types.ObjectId | string, m: Incoming): Promise<LeadDoc | null> {
  return m.waId ? oneAtATime(`${userId}:${m.waId}`, () => storeMessage(userId, m)) : storeMessage(userId, m);
}

async function storeMessage(userId: Types.ObjectId | string, m: Incoming): Promise<LeadDoc | null> {
  if (m.waMessageId && (await LeadMessage.exists({ userId, waMessageId: m.waMessageId }))) return null;
  const at = m.at ?? new Date();
  let lead = m.waId
    ? await Lead.findOne({ userId, waId: m.waId, status: { $nin: ["won", "lost"] }, lastMessageAt: { $gte: new Date(at.getTime() - LEAD_WINDOW_MS) } }).sort({ lastMessageAt: -1 })
    : null;
  let closed = false;
  if (!lead && m.recovered) {
    // from the middle of a conversation the team has closed: it belongs there, and doesn't open it again
    lead = await Lead.findOne({ userId, waId: m.waId, status: { $in: ["won", "lost"] }, lastMessageAt: { $gte: at }, createdAt: { $lte: new Date(at.getTime() + LEAD_WINDOW_MS) } }).sort({ lastMessageAt: 1 });
    closed = !!lead;
  }
  if (!lead) {
    lead = new Lead({ userId, waId: m.waId, name: m.name ?? "", source: m.source ?? "wati" });
    // as old as its message, so it can't reopen a deal settled since
    if (m.recovered) lead.set({ recovered: true, createdAt: at });
  }
  try {
    await LeadMessage.create({ userId, leadId: lead._id, waMessageId: m.waMessageId ?? "", direction: "in", type: m.type ?? "text", text: m.text, at });
  } catch (e: any) {
    if (e?.code === 11000) return null; // the same webhook raced in twice
    throw e;
  }
  if (m.name && !lead.name) lead.name = m.name;
  if (!lead.adSource) lead.adSource = httpsIn(m.sourceUrl);
  if (m.conversationId) lead.conversationId = m.conversationId;
  const text = (m.type && m.type !== "text" && !m.text ? `[${m.type}]` : m.text).slice(0, 500);
  // a recovered message can be older than what is already there
  if (lead.isNew || !m.recovered || at >= lead.lastMessageAt) {
    lead.lastMessage = text;
    lead.lastMessageAt = at;
    lead.lastInboundAt = at;
  }
  if (!m.recovered) lead.recovered = false; // writing now: no longer a leftover
  if (!closed) {
    if (!m.answered) lead.unread = (lead.unread ?? 0) + 1;
    if (m.text) lead.analyzeAfter = new Date(Date.now() + QUIET_MS);
  }
  await lead.save();
  // somebody we know wrote again: they are waiting for an answer
  const key = phoneKey(m.waId);
  if (key) {
    const who = { userId, phoneKey: key };
    await Customer.updateOne(who, { $inc: { messages: 1 } });
    const newer = m.recovered ? { $or: [{ lastInboundAt: null }, { lastInboundAt: { $lt: at } }] } : {};
    await Customer.updateOne({ ...who, ...newer }, { $set: { lastMessage: text, lastInboundAt: at } });
  }
  return lead;
}

/** Worker: analyse leads whose customer has gone quiet (and older leads never analysed). */
export async function analyzeDueLeads(max = 10) {
  for (let n = 0; n < max; n++) {
    const now = new Date();
    const lead = await Lead.findOneAndUpdate(
      { $or: [{ analyzeAfter: { $lte: now } }, { analyzeAfter: null, "ai.checkedAt": null, lastMessageAt: { $gte: new Date(Date.now() - LEAD_WINDOW_MS) } }] },
      { $set: { analyzeAfter: new Date(Date.now() + 10 * 60_000) } }, // claimed: retried in 10 min if this run dies
      { returnDocument: "after", sort: { recovered: 1, analyzeAfter: 1 } }, // customers writing now first
    );
    if (!lead) return;
    try {
      await analyzeLead(lead);
    } catch (e: any) {
      logger.warn(`lead ${lead._id}: analysis failed: ${e?.message ?? e}`);
      await Lead.updateOne({ _id: lead._id }, { $set: { "ai.error": String(e?.message ?? e).slice(0, 300), "ai.checkedAt": new Date() } });
    } finally {
      // done unless a newer message arrived meanwhile (it set its own analyzeAfter)
      await Lead.updateOne({ _id: lead._id, analyzeAfter: { $gt: new Date(Date.now() + 5 * 60_000) } }, { $set: { analyzeAfter: null } });
    }
  }
}
