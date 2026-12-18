/** How customers connect to leads and quotations: the phone number, however it was typed. */
import type { Types } from "mongoose";
import { Customer, STAGES, type Stage } from "./models";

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

/** A quotation was made or paid: move its customer forward (never back; a lost customer who buys is won again). */
export async function advanceStage(userId: Types.ObjectId | string, who: { customerId?: unknown; phone?: string | null }, to: Stage) {
  const key = phoneKey(who.phone ?? "");
  const filter = who.customerId ? { _id: who.customerId } : key ? { phoneKey: key } : null;
  if (!filter) return;
  const from: Stage[] = STAGES.slice(0, STAGES.indexOf(to));
  if (to === "customer") from.push("lost");
  await Customer.updateOne({ userId, ...filter, stage: { $in: from } } as any, { $set: { stage: to, lostReason: "" } });
}
