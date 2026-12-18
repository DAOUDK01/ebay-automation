/**
 * The owner's end-of-day view: which deals are close to winning and who handles them, and what each agent did on
 * a day. Deals are as they stand now; the day's numbers are counted from the customers' logs.
 */
import type { Types } from "mongoose";
import { Lead, WatiSettings } from "../leads/models";
import { Quote } from "../quotes/models";
import { phoneKey, today, who } from "./link";
import { Customer, STAGES } from "./models";

type Money = Record<string, number>;
const add = (m: Money, v: { amount: number; currency: string } | null) => {
  if (v) m[v.currency] = Math.round(((m[v.currency] ?? 0) + v.amount) * 100) / 100;
};

export interface AgentRow {
  /** "" = not assigned to anybody */
  name: string;
  // as things stand now
  open: number;
  quoted: number;
  closing: number;
  closingValue: Money;
  overdue: number;
  // on the day
  contacts: number;
  added: number;
  toClosing: number;
  won: number;
  wonValue: Money;
  lost: number;
}

export async function teamReport(userId: Types.ObjectId, day: string) {
  const from = new Date(`${day}T00:00:00+04:00`); // a day in the UAE
  const to = new Date(+from + 24 * 3600_000);
  const now = today();
  const inDay = { $gte: from, $lt: to };
  const noAgent: Record<string, any> = { userId, status: { $nin: ["won", "lost"] }, assignee: "" };
  const [open, addedRows, dayRows, quotes, st, unassignedCount, unassigned]: any[] = await Promise.all([
    Customer.find({ userId, stage: { $nin: ["customer", "lost"] } }).select("-activities -notes").lean(),
    Customer.find({ userId, createdAt: inDay }).select("assignee").lean(),
    Customer.aggregate([
      { $match: { userId, activities: { $elemMatch: { at: inDay } } } },
      {
        $project: {
          name: 1, company: 1, phone: 1, phoneKey: 1, assignee: 1, dealValue: 1,
          activities: { $filter: { input: "$activities", cond: { $and: [{ $gte: ["$$this.at", from] }, { $lt: ["$$this.at", to] }] } } },
        },
      },
    ]),
    Quote.find({ userId, status: { $ne: "cancelled" }, total: { $gt: 0 } }).select("customerId customer.phone currency total").sort({ createdAt: -1 }).limit(5000).lean(),
    WatiSettings.findOne({ userId }).select("team").lean(),
    Lead.countDocuments(noAgent),
    Lead.find(noAgent).select("name waId vehicle partDescription partNumbers lastMessage availability lastMessageAt").sort({ lastMessageAt: -1 }).limit(50).lean(),
  ]);

  // what a deal is worth: the amount the agent entered, else the customer's newest quotation
  const quoteOf = new Map<string, { amount: number; currency: string }>();
  for (const q of quotes) {
    const key = q.customerId ? String(q.customerId) : phoneKey(q.customer?.phone ?? "");
    if (key && !quoteOf.has(key)) quoteOf.set(key, { amount: q.total, currency: q.currency });
  }
  const valueOf = (c: any) => (c.dealValue > 0 ? { amount: c.dealValue, currency: "AED" } : quoteOf.get(String(c._id)) ?? (c.phoneKey ? quoteOf.get(c.phoneKey) : undefined) ?? null);

  const agents = new Map<string, AgentRow>();
  const agent = (name: string) => {
    const n = name ?? "";
    if (!agents.has(n)) agents.set(n, { name: n, open: 0, quoted: 0, closing: 0, closingValue: {}, overdue: 0, contacts: 0, added: 0, toClosing: 0, won: 0, wonValue: {}, lost: 0 });
    return agents.get(n)!;
  };
  for (const name of st?.team ?? []) agent(name); // an agent who did nothing shows too

  const deals = [];
  for (const c of open) {
    const a = agent(c.assignee);
    a.open++;
    if (c.followUpOn && c.followUpOn < now) a.overdue++;
    if (c.stage !== "closing" && c.stage !== "quoted") continue;
    const value = valueOf(c);
    a[c.stage as "closing" | "quoted"]++;
    if (c.stage === "closing") add(a.closingValue, value);
    deals.push({
      id: String(c._id), name: who(c), phone: c.phone, stage: c.stage, interest: c.interest, assignee: c.assignee, lookingFor: c.lookingFor,
      vehicle: c.vehicles?.length ? [c.vehicles.at(-1).year, c.vehicles.at(-1).make, c.vehicles.at(-1).model].filter(Boolean).join(" ") : "",
      value, closeOn: c.closeOn ?? "", followUpOn: c.followUpOn, followUpNote: c.followUpNote, lastContactAt: c.lastContactAt, stageAt: c.stageAt ?? c.createdAt,
    });
  }
  // closing first, then the date it should close (none last), then the longest waiting
  deals.sort((a, b) => STAGES.indexOf(b.stage) - STAGES.indexOf(a.stage) || (a.closeOn || "9999").localeCompare(b.closeOn || "9999") || +new Date(a.stageAt) - +new Date(b.stageAt));

  for (const c of addedRows) agent(c.assignee).added++;
  const events = [];
  for (const c of dayRows) {
    const list = [...c.activities].sort((a: any, b: any) => +new Date(a.at) - +new Date(b.at));
    for (const a of list) {
      if (["call", "whatsapp", "visit", "email"].includes(a.type)) agent(a.by).contacts++;
      events.push({ id: String(a._id), customerId: String(c._id), name: who(c), type: a.type, text: a.text, from: a.from ?? "", to: a.to ?? "", by: a.by, at: a.at });
    }
    // where the customer ended the day: moved there and back again doesn't count
    const moves = list.filter((a: any) => a.type === "stage");
    const last = moves.at(-1);
    if (!last || last.to === moves[0].from) continue;
    const row = agent(last.by);
    if (last.to === "closing") row.toClosing++;
    else if (last.to === "lost") row.lost++;
    else if (last.to === "customer") {
      row.won++;
      add(row.wonValue, valueOf(c));
    }
  }
  events.sort((a, b) => +new Date(b.at) - +new Date(a.at));

  const rows = [...agents.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || b.closing - a.closing || b.won - a.won || b.contacts - a.contacts || a.name.localeCompare(b.name));
  const sum = (k: "closing" | "contacts" | "won" | "lost" | "overdue" | "quoted" | "open") => rows.reduce((n, r) => n + r[k], 0);
  const sumMoney = (k: "closingValue" | "wonValue") => {
    const m: Money = {};
    for (const r of rows) for (const [currency, amount] of Object.entries(r[k])) add(m, { amount, currency });
    return m;
  };
  return {
    day,
    today: now,
    team: st?.team ?? [],
    totals: {
      closing: sum("closing"), closingValue: sumMoney("closingValue"), quoted: sum("quoted"), open: sum("open"), overdue: sum("overdue"),
      contacts: sum("contacts"), won: sum("won"), wonValue: sumMoney("wonValue"), lost: sum("lost"),
    },
    agents: rows,
    deals: deals.slice(0, 300),
    events: events.slice(0, 300),
    unassigned: {
      count: unassignedCount,
      leads: unassigned.map((l: any) => ({
        id: String(l._id), name: l.name || (l.waId ? `+${l.waId}` : "Customer"), vehicle: l.vehicle, availability: l.availability,
        request: l.partDescription || l.partNumbers?.join(", ") || l.lastMessage, at: l.lastMessageAt,
      })),
    },
  };
}
