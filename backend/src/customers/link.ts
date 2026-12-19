/**
 * How customers connect to leads and quotations (the phone number, however it was typed), and how they move
 * through the stages. Every move is written to the customer's log with the agent and the time: the daily
 * team report is counted from it.
 */
import type { Types } from "mongoose";
import { Lead, LeadMessage, WatiSettings } from "../leads/models";
import { logger } from "../lib/logger";
import { oneAtATime } from "../lib/oneAtATime";
import { HttpError } from "../middleware/error";
import { categoryOf, countryOf, isName, languageOf, ownWords, sameName, sideOf } from "./fill";
import { Customer, isFinal, STAGES, type Stage } from "./models";

/**
 * "+971 56 497 4989", "00971564974989", "056 497 4989", "564974989" -> "971564974989".
 * A number without a country code is taken as a UAE one.
 */
export function phoneKey(phone: string): string {
  const raw = String(phone ?? "").trim();
  let d = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return d.replace(/^9710/, "971");
  d = d.replace(/^00/, "").replace(/^9710/, "971");
  if (/^0\d{8,9}$/.test(d)) return `971${d.slice(1)}`;
  if (/^5\d{8}$/.test(d)) return `971${d}`;
  return d;
}

/** finds a number inside free text whatever its spaces and dashes (check the result with phoneKey) */
export const phoneRegex = (key: string) => new RegExp(`${key.slice(-8).split("").join("\\D*")}\\D*$`);

/** today in the UAE, "2026-12-18" */
export const today = (at = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export const who = (c: any) => c.name || c.company || c.phone || "a customer";

/** save, turning a second customer with the same number into a clear message */
export async function saveUnique(c: any) {
  const clash = async () => {
    if (!c.phoneKey) return;
    const other: any = await Customer.findOne({ userId: c.userId, phoneKey: c.phoneKey, _id: { $ne: c._id } }).select("name company phone").lean();
    if (other) throw new HttpError(409, `This phone number is already saved for ${who(other)}`);
  };
  await clash();
  try {
    await c.save();
  } catch (e: any) {
    if (e?.code === 11000) await clash(); // saved twice at the same moment
    throw e;
  }
}

/** Change the stage and log it (the caller saves). `by` = the agent it counts for. */
export function moveStage(c: any, to: Stage, by: string) {
  if (c.stage === to) return;
  const at = new Date();
  c.activities.push({ type: "stage", from: c.stage, to, by, at });
  c.stage = to;
  c.stageAt = at;
  if (to !== "lost") c.lostReason = "";
}

const rank = (s: string) => STAGES.indexOf(s as Stage);

/**
 * A quotation was made or paid: its customer moves on. A new quotation also brings back somebody who bought or
 * was lost before (they want something again), but doesn't move a deal that is already further along.
 */
export async function advanceStage(userId: Types.ObjectId | string, find: { customerId?: unknown; phone?: string | null }, to: "quoted" | "customer") {
  const key = phoneKey(find.phone ?? "");
  const filter = find.customerId ? { _id: find.customerId } : key ? { phoneKey: key } : null;
  if (!filter) return;
  const c: any = await Customer.findOne({ userId, ...filter } as any);
  if (!c || (to === "quoted" && !isFinal(c.stage) && rank(c.stage) >= rank("quoted"))) return;
  moveStage(c, to, c.assignee);
  await c.save();
}

const carKey = (v: any) => (v.vin ? `vin:${v.vin}` : [v.year, v.make, v.model].join("|")).toLowerCase();
const CAR = ["make", "model", "year", "vin"] as const;

/** the lead's car: one entry per lead that grows as they tell us more, not a new car each time */
function putCar(c: any, lead: any) {
  const car = Object.fromEntries(CAR.map((k) => [k, lead.car?.[k] ?? ""])) as Record<(typeof CAR)[number], string>;
  if (!car.make && !car.model && !car.vin) return;
  const id = String(lead._id);
  const same = (v: any) => v.leadId === id || carKey(v) === carKey(car) || (!!car.vin && v.vin === car.vin);
  // a car we know less about: nothing it says contradicts this one ("Nissan" -> "Nissan Patrol 2020")
  const less = (v: any) => CAR.some((k) => v[k]) && CAR.every((k) => !v[k] || v[k].toLowerCase() === car[k].toLowerCase());
  const known = c.vehicles.find(same) ?? c.vehicles.find(less);
  if (!known) c.vehicles.push({ ...car, notes: "", leadId: id });
  else {
    for (const k of CAR) if (car[k]) known[k] = car[k];
    if (!known.leadId) known.leadId = id;
  }
}

/** agents share new customers in turn, when switched on */
async function nextAgent(userId: unknown): Promise<string> {
  const st = await WatiSettings.findOneAndUpdate({ userId, autoAssign: true, "team.0": { $exists: true } } as any, { $inc: { assignCount: 1 } }, { returnDocument: "before" }).lean();
  return st ? st.team[(st.assignCount ?? 0) % st.team.length] : "";
}

interface FromLead {
  createdBy: string;
  create?: boolean;
  statusChanged?: boolean;
  /** by the app after reading messages, not by somebody's click: an older request doesn't change where things stand */
  auto?: boolean;
}

/**
 * The customer behind a WhatsApp lead: a new record, or the one with that number, filled with everything the lead
 * tells. What the team typed stays. The lead's agent and status carry over: quoted / won / lost move the customer;
 * a new request from somebody who bought or was lost before opens them again.
 * create: false = only update somebody already saved.
 */
export const customerFromLead = (lead: any, opts: FromLead) =>
  // two leads of one person at the same moment would each add their car
  oneAtATime(`customer:${lead.userId}:${phoneKey(lead.waId ?? "") || lead._id}`, () => fillCustomer(lead, opts));

async function fillCustomer(lead: any, opts: FromLead) {
  const userId = lead.userId;
  const key = phoneKey(lead.waId ?? "");
  const found: any = (key && (await Customer.findOne({ userId, phoneKey: key }))) || (await Customer.findOne({ userId, leadId: lead._id }));
  if (!found && opts.create === false) return { customer: null, created: false };
  const c: any =
    found ||
    new Customer({
      userId,
      name: lead.name || (key ? "" : "Customer"),
      phone: key ? `+${key}` : "",
      phoneKey: key,
      createdBy: opts.createdBy,
      source: lead.source === "manual" ? "other" : "whatsapp",
      lastContactAt: null,
    });
  if (lead.name && !isName(c.name)) c.name = lead.name;
  if (lead.assignee) c.assignee = lead.assignee;
  else if (opts.auto) {
    if (!found) c.assignee = await nextAgent(userId);
    // their next request goes to the agent who knows them
    if (c.assignee) await Lead.updateOne({ _id: lead._id, assignee: "" }, { $set: { assignee: c.assignee } });
  }

  const otherLead = !!c.leadId && String(c.leadId) !== String(lead._id);
  const current: any = opts.auto && otherLead ? await Lead.findOne({ _id: c.leadId, userId }).select("createdAt").lean() : null;
  const older = !!current && current.createdAt > lead.createdAt;

  putCar(c, lead);
  const wants = [lead.partDescription, (lead.partNumbers ?? []).join(", ")].filter(Boolean).join(" - ");
  const before = otherLead ? "" : c.leadWants;
  if (wants && wants !== before) {
    if (before && c.lookingFor.includes(before)) c.lookingFor = c.lookingFor.replace(before, () => wants);
    else if (!c.lookingFor.toLowerCase().includes(wants.toLowerCase())) c.lookingFor = [c.lookingFor, wants].filter(Boolean).join("\n");
    c.lookingFor = c.lookingFor.slice(0, 1000);
  }

  // what the messages themselves tell
  const ids = key ? await Lead.find({ userId, waId: lead.waId }).distinct("_id") : [lead._id];
  const msgs = await LeadMessage.find({ leadId: { $in: ids }, direction: "in" }).select("text type at").sort({ at: 1, _id: 1 }).limit(300).lean();
  const words = msgs.map((m) => m.text).filter(Boolean);
  if (!c.firstMessage) c.firstMessage = (words[0] ?? "").slice(0, 1000);
  if (msgs.length > c.messages) c.messages = msgs.length;
  if (lead.lastInboundAt && (!c.lastInboundAt || lead.lastInboundAt > c.lastInboundAt)) {
    c.lastInboundAt = lead.lastInboundAt;
    c.lastMessage = lead.lastMessage;
  }
  c.language ||= languageOf(ownWords(words.join("\n")));
  c.country ||= countryOf(key);
  c.city ||= lead.city ?? "";
  c.adSource ||= lead.adSource ?? "";
  if (!older) {
    const part = lead.partDescription || "";
    if (part) Object.assign(c, { partCategory: categoryOf(part), partSide: sideOf(part) });
    if (lead.condition || otherLead) c.partCondition = lead.condition ?? "";
    c.availability = lead.availability === "unknown" ? "" : lead.availability ?? "";
    c.stockNote = (lead.ai?.summary ?? "").slice(0, 500);
  }

  const reopen = opts.auto ? lead.createdAt > (c.stageAt ?? 0) : otherLead || opts.statusChanged;
  const to: Stage = lead.status === "quoted" ? "quoted" : lead.status === "sourcing" ? "sourcing" : "new";
  if (older) {
    /* an earlier request: the newer one says where things stand */
  } else if (lead.status === "won") moveStage(c, "customer", c.assignee);
  else if (lead.status === "lost") {
    // another request of theirs may still be open
    const open = key ? await Lead.exists({ userId, waId: lead.waId, _id: { $ne: lead._id }, status: { $nin: ["won", "lost"] } }) : null;
    if (!open && c.stage !== "customer") moveStage(c, "lost", c.assignee);
  } else if (isFinal(c.stage)) {
    if (reopen) moveStage(c, to, c.assignee);
  } else if (to !== "new" && rank(c.stage) < rank(to)) moveStage(c, to, c.assignee);
  if (!older && (opts.auto || !isFinal(lead.status === "won" ? "customer" : lead.status) || !c.leadId)) {
    c.leadId = lead._id;
    c.leadWants = wants;
  }
  await saveUnique(c);
  return { customer: c, created: !found };
}

/** Fill the customer record from a lead that was just read. A failure never stops the lead itself. */
export async function syncLead(lead: any) {
  const fresh = lead.toObject ? lead.toObject() : lead;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await customerFromLead(fresh, { createdBy: "WhatsApp", auto: true });
      break;
    } catch (e: any) {
      // saved at the same moment by somebody else: once more from what is there now
      if (attempt === 2) logger.warn(`lead ${fresh._id}: customer record not updated: ${e?.message ?? e}`);
    }
  }
  await Lead.updateOne({ _id: fresh._id }, { $set: { crmAt: new Date() } });
}

/** Leads from before the CRM (and any missed), oldest first so the newest request has the last word. */
export async function syncDueLeads(max = 100) {
  const leads = await Lead.find({ crmAt: null, "ai.checkedAt": { $ne: null } }).sort({ lastMessageAt: 1 }).limit(max).lean();
  for (const lead of leads) await syncLead(lead);
  return leads.length;
}

/**
 * An agent answered in WATI: the customer isn't waiting any more, and it counts as that agent's contact (one log
 * entry per agent, customer and day). Somebody nobody looks after goes to the team member who answered first.
 */
export async function recordReply(userId: Types.ObjectId, m: { waId: string; operator: string; text: string; at: Date }) {
  const key = phoneKey(m.waId);
  if (!key) return;
  let c: any = await Customer.findOne({ userId, phoneKey: key }).lean();
  if (!c) {
    const lead = await Lead.findOne({ userId, waId: m.waId }).sort({ lastMessageAt: -1 }).lean();
    if (!lead) return; // a chat that isn't a request
    await syncLead(lead);
    c = await Customer.findOne({ userId, phoneKey: key }).lean();
    if (!c) return;
  }
  const st = await WatiSettings.findOne({ userId }).select("team").lean();
  const agent = st?.team?.find((t) => sameName(t, m.operator));
  const by = agent ?? m.operator;
  const dayStart = new Date(`${today(m.at)}T00:00:00+04:00`);
  const mine = { _id: c._id };
  await Customer.updateOne(mine, { $max: { lastContactAt: m.at } });
  await Customer.updateOne(
    { ...mine, activities: { $not: { $elemMatch: { type: "whatsapp", by, at: { $gte: dayStart } } } } },
    { $push: { activities: { type: "whatsapp", by, at: m.at, text: m.text.slice(0, 300) } } },
  );
  await Customer.updateOne({ ...mine, stage: "new" }, { $set: { stage: "contacted", stageAt: m.at }, $push: { activities: { type: "stage", from: "new", to: "contacted", by, at: m.at } } });
  if (agent && !c.assignee) {
    await Customer.updateOne({ ...mine, assignee: "" }, { $set: { assignee: agent } });
    await Lead.updateMany({ userId, waId: m.waId, assignee: "", status: { $nin: ["won", "lost"] } }, { $set: { assignee: agent } });
  }
}
