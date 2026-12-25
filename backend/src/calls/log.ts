/** Calls as they happen: each is written once, and shows in the customer's log and the team's day. */
import type { Types } from "mongoose";
import { phoneKey, saveUnique } from "../customers/link";
import { Customer } from "../customers/models";
import { oneAtATime } from "../lib/oneAtATime";
import { HttpError } from "../middleware/error";
import { Call, type CALL_STATUSES, type OUTCOMES } from "./models";

type Status = (typeof CALL_STATUSES)[number];

export const OUTCOME_TEXT: Record<(typeof OUTCOMES)[number], string> = {
  interested: "Interested", wants_price: "Wants a price", call_back: "Call back later", not_interested: "Not interested", wrong_number: "Wrong number", other: "Other",
};

const length = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);

/** "They called, talked 2 min 5 s. Interested. Wants the left one" */
export function callText(c: any): string {
  const them = c.direction === "in";
  const what: Record<string, string> = {
    answered: `${them ? "They called" : "Called"}${c.seconds ? `, talked ${length(c.seconds)}` : ""}`,
    missed: "Missed call from them",
    busy: "Called, line busy",
    failed: "Call didn't go through",
  };
  return [what[c.status] ?? "Called, no answer", c.outcome && OUTCOME_TEXT[c.outcome as keyof typeof OUTCOME_TEXT], c.note].filter(Boolean).join(". ");
}

/**
 * A call is over. Only the first one to say so counts (a closing tab and the phone can both report it).
 * Talking counts as a contact; a call nobody answered is only noted, so the customer still shows as waiting.
 */
export async function endCall(userId: Types.ObjectId, id: Types.ObjectId, end: { status: Exclude<Status, "active">; reason?: string }) {
  const now = new Date();
  const open: any = await Call.findOne({ _id: id, userId }).lean();
  if (!open || open.status !== "active") return open;
  const talked = end.status === "answered";
  const seconds = talked && open.answeredAt ? Math.max(0, Math.round((+now - +open.answeredAt) / 1000)) : 0;
  const c: any = await Call.findOneAndUpdate(
    { _id: id, userId, status: "active" },
    { $set: { status: end.status, reason: (end.reason ?? "").slice(0, 200), endedAt: now, seconds } },
    { returnDocument: "after" },
  ).lean();
  if (!c) return Call.findOne({ _id: id, userId }).lean();
  return c.customerId ? oneAtATime(`call-log:${c.customerId}`, () => logCall(userId, c)) : c;
}

/** the call in its customer's log */
async function logCall(userId: Types.ObjectId, c: any) {
  if (c.status === "failed" || c.status === "cancelled") return c;
  const now = c.endedAt ?? new Date();
  const talked = c.status === "answered";
  if (c.status === "missed") {
    // several agents' phones rang: somebody answered, or it was noted already
    const near = { $gte: new Date(+c.createdAt - 90_000), $lte: new Date(+c.createdAt + 90_000) };
    if (await Call.exists({ _id: { $ne: c._id }, userId, customerId: c.customerId, direction: "in", createdAt: near, $or: [{ answeredAt: { $ne: null } }, { activityId: { $ne: null } }] })) return c;
  }
  const customer: any = await Customer.findOne({ _id: c.customerId, userId }).select("stage assignee").lean();
  if (!customer) return c;
  const entry = { _id: c._id, type: talked ? "call" : "note", text: callText(c), by: c.agent, at: c.createdAt };
  const entries: object[] = [entry];
  const set: Record<string, unknown> = {};
  if (talked && customer.stage === "new") {
    Object.assign(set, { stage: "contacted", stageAt: now });
    entries.push({ type: "stage", from: "new", to: "contacted", by: c.agent, at: now });
  }
  const max = talked ? { lastContactAt: now } : c.status === "missed" ? { lastInboundAt: now } : null;
  await Customer.updateOne(
    { _id: c.customerId, userId },
    { $push: { activities: { $each: entries } }, ...(Object.keys(set).length ? { $set: set } : {}), ...(max ? { $max: max } : {}) },
  );
  // somebody nobody looks after goes to the agent who talked to them
  if (talked && c.agent && !customer.assignee) await Customer.updateOne({ _id: c.customerId, userId, assignee: "" }, { $set: { assignee: c.agent } });
  return Call.findOneAndUpdate({ _id: c._id }, { $set: { activityId: c._id } }, { returnDocument: "after" }).lean();
}

/** the agent's note after the call: the customer's log entry says the same */
export async function noteCall(userId: Types.ObjectId, id: Types.ObjectId, b: { outcome?: string; note?: string; followUpOn?: string; followUpNote?: string }) {
  const { followUpOn, followUpNote, ...set } = b;
  const c: any = await Call.findOneAndUpdate({ _id: id, userId }, { $set: set }, { returnDocument: "after" }).lean();
  if (!c?.customerId) return c;
  if (c.activityId) await Customer.updateOne({ _id: c.customerId, userId, "activities._id": c.activityId }, { $set: { "activities.$.text": callText(c) } });
  if (followUpOn !== undefined) await Customer.updateOne({ _id: c.customerId, userId }, { $set: { followUpOn, followUpNote: followUpOn ? (followUpNote ?? "") : "" } });
  return c;
}

/** somebody we didn't know: save them as a customer, with this call in their log */
export async function saveCaller(userId: Types.ObjectId, id: Types.ObjectId, name: string) {
  const c: any = await Call.findOne({ _id: id, userId }).lean();
  if (!c) return null;
  if (c.contactType) throw new HttpError(409, `This number is already saved for ${c.contactName}`);
  const customer = new Customer({ userId, name, phone: c.number, phoneKey: phoneKey(c.number), source: "phone", assignee: c.agent, createdBy: c.agent });
  await saveUnique(customer);
  const linked: any = await Call.findOneAndUpdate(
    { _id: id, userId },
    { $set: { contactType: "customer", customerId: customer._id, contactName: name } },
    { returnDocument: "after" },
  ).lean();
  return linked.status === "active" ? linked : logCall(userId, linked);
}
