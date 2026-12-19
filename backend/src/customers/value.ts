/** What a deal is worth: the amount the agent entered, else the customer's newest quotation. */
import type { Types } from "mongoose";
import { Quote } from "../quotes/models";
import { phoneKey } from "./link";

export type Money = Record<string, number>;
export interface Amount {
  amount: number;
  currency: string;
}
export const addMoney = (m: Money, v: Amount | null) => {
  if (v) m[v.currency] = Math.round(((m[v.currency] ?? 0) + v.amount) * 100) / 100;
};

export async function dealValues(userId: Types.ObjectId): Promise<(c: any) => Amount | null> {
  const quotes: any[] = await Quote.find({ userId, status: { $ne: "cancelled" }, total: { $gt: 0 } })
    .select("customerId customer.phone currency total")
    .sort({ createdAt: -1 })
    .limit(5000)
    .lean();
  const newest = new Map<string, Amount>();
  for (const q of quotes) {
    const key = q.customerId ? String(q.customerId) : phoneKey(q.customer?.phone ?? "");
    if (key && !newest.has(key)) newest.set(key, { amount: q.total, currency: q.currency });
  }
  return (c) => (c.dealValue > 0 ? { amount: c.dealValue, currency: "AED" } : newest.get(String(c._id)) ?? (c.phoneKey ? newest.get(c.phoneKey) : undefined) ?? null);
}
