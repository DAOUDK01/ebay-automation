/**
 * How customers connect to leads and quotations (the phone number, however it was typed), and how they move
 * through the stages. Every move is written to the customer's log with the agent and the time: the daily
 * team report is counted from it.
 */
import type { Types } from "mongoose";
import { Lead } from "../leads/models";
import { HttpError } from "../middleware/error";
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

/** keep what a lead's customer wants and drives, without repeating it */
const carKey = (v: any) => (v.vin ? `vin:${v.vin}` : [v.year, v.make, v.model].join("|")).toLowerCase();

/**
 * The customer behind a WhatsApp lead: a new record, or the one with that number with the lead's car and request
 * added. The lead's agent and status carry over: quoted / won / lost move the customer; a new request from
 * somebody who bought or was lost before opens them again.
 * create: false = only update somebody already saved.
 */
export async function customerFromLead(lead: any, opts: { createdBy: string; create?: boolean; statusChanged?: boolean }) {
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
  if (lead.assignee) c.assignee = lead.assignee;

  const car = { make: lead.car?.make ?? "", model: lead.car?.model ?? "", year: lead.car?.year ?? "", vin: lead.car?.vin ?? "", notes: "" };
  if ((car.make || car.model || car.vin) && !c.vehicles.some((v: any) => carKey(v) === carKey(car))) c.vehicles.push(car);
  const wants = [lead.partDescription, (lead.partNumbers ?? []).join(", ")].filter(Boolean).join(" - ");
  if (wants && !c.lookingFor.toLowerCase().includes(wants.toLowerCase())) c.lookingFor = [c.lookingFor, wants].filter(Boolean).join("\n").slice(0, 1000);

  const otherLead = !!c.leadId && String(c.leadId) !== String(lead._id);
  if (lead.status === "won") moveStage(c, "customer", c.assignee);
  else if (lead.status === "lost") {
    // another request of theirs may still be open
    const open = key ? await Lead.exists({ userId, waId: lead.waId, _id: { $ne: lead._id }, status: { $nin: ["won", "lost"] } }) : null;
    if (!open && c.stage !== "customer") moveStage(c, "lost", c.assignee);
  } else if (isFinal(c.stage)) {
    if (otherLead || opts.statusChanged) moveStage(c, lead.status === "quoted" ? "quoted" : "new", c.assignee);
  } else if (lead.status === "quoted" && rank(c.stage) < rank("quoted")) moveStage(c, "quoted", c.assignee);
  if (!isFinal(lead.status === "won" ? "customer" : lead.status) || !c.leadId) c.leadId = lead._id;
  await saveUnique(c);
  return { customer: c, created: !found };
}
