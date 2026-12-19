/** The CRM's views of the customers: pipeline board, follow-ups, and where leads come from and what becomes of them. */
import type { Types } from "mongoose";
import { DETAILS } from "./fill";
import { today, who } from "./link";
import { Customer, STAGES } from "./models";
import { addMoney, dealValues, type Amount, type Money } from "./value";

const DAY = 24 * 3600_000;
export const OPEN = { $nin: ["customer", "lost"] };
/** they wrote after our last contact */
export const WAITING = { $expr: { $gt: ["$lastInboundAt", { $ifNull: ["$lastContactAt", new Date(0)] }] } };
const LIGHT = "-activities -notes -importedText -firstMessage";

const card = (c: any, value: Amount | null) => {
  const car = c.vehicles?.at(-1);
  return {
    id: String(c._id), name: who(c), phone: c.phone, stage: c.stage, interest: c.interest, assignee: c.assignee,
    lookingFor: c.lookingFor, vehicle: car ? [car.year, car.make, car.model].filter(Boolean).join(" ") : "", availability: c.availability ?? "",
    missing: c.missing ?? [], value, followUpOn: c.followUpOn, followUpNote: c.followUpNote, lastMessage: c.lastMessage ?? "",
    lastInboundAt: c.lastInboundAt ?? null, lastContactAt: c.lastContactAt ?? null, stageAt: c.stageAt ?? c.createdAt,
    waiting: !!c.lastInboundAt && +new Date(c.lastInboundAt) > +new Date(c.lastContactAt ?? 0),
  };
};

/** one column per stage; won and lost show the last 30 days */
export async function pipeline(userId: Types.ObjectId, filter: Record<string, any>) {
  const valueOf = await dealValues(userId);
  const since = new Date(Date.now() - 30 * DAY);
  const columns = await Promise.all(
    STAGES.map(async (stage) => {
      const final = stage === "customer" || stage === "lost";
      const rows: any[] = await Customer.find({ ...filter, userId, stage, ...(final ? { stageAt: { $gte: since } } : {}) })
        .select(LIGHT)
        .sort(final ? { stageAt: -1 } : { lastInboundAt: -1, updatedAt: -1 })
        .limit(5000)
        .lean();
      const value: Money = {};
      for (const c of rows) addMoney(value, valueOf(c));
      return { stage, count: rows.length, value, cards: rows.slice(0, 50).map((c) => card(c, valueOf(c))) };
    }),
  );
  return { columns, today: today() };
}

/** who to get back to: customers waiting for an answer, and planned follow-ups */
export async function followUps(userId: Types.ObjectId, assignee: string | null) {
  const now = today();
  const base: Record<string, any> = { userId, stage: { $ne: "lost" }, ...(assignee === null ? {} : { assignee }) };
  const list = async (filter: Record<string, any>, sort: Record<string, 1 | -1>) => {
    const [count, rows] = await Promise.all([
      Customer.countDocuments(filter),
      Customer.find(filter).select(LIGHT).sort(sort).limit(100).lean(),
    ]);
    return { count, rows: rows.map((c) => card(c, null)) };
  };
  const byDate = { followUpOn: 1, _id: 1 } as const;
  const [waiting, overdue, due, upcoming, noPlan] = await Promise.all([
    list({ ...base, stage: OPEN, ...WAITING }, { lastInboundAt: -1 }),
    list({ ...base, followUpOn: { $gt: "", $lt: now } }, byDate),
    list({ ...base, followUpOn: now }, byDate),
    list({ ...base, followUpOn: { $gt: now } }, byDate),
    Customer.countDocuments({ ...base, stage: { $in: ["contacted", "interested", "sourcing", "quoted", "closing"] }, followUpOn: "" }),
  ]);
  return { waiting, overdue, due, upcoming, noPlan, today: now };
}

/** customers who came in over the last N days, and how far they got since */
export async function stats(userId: Types.ObjectId, days: number) {
  const from = new Date(+new Date(`${today()}T00:00:00+04:00`) - (days - 1) * DAY);
  const [rows, sales, valueOf]: [any[], any[], (c: any) => Amount | null] = await Promise.all([
    Customer.find({ userId, createdAt: { $gte: from } })
      .select("source adSource country partCategory stage lostReason missing assignee lastContactAt activities.type activities.to")
      .limit(50_000)
      .lean(),
    // sales in the period, whenever the customer first came
    Customer.find({ userId, stage: "customer", stageAt: { $gte: from } }).select("dealValue phoneKey").lean(),
    dealValues(userId),
  ]);
  const blank = () => ({ total: 0, contacted: 0, quoted: 0, won: 0, lost: 0 });
  type Row = ReturnType<typeof blank>;
  const groups = { source: new Map<string, Row>(), ad: new Map<string, Row>(), country: new Map<string, Row>(), category: new Map<string, Row>(), agent: new Map<string, Row>() };
  const totals = blank();
  const lostReasons = new Map<string, number>();
  const missing: Record<string, number> = Object.fromEntries(DETAILS.map((d) => [d, 0]));
  for (const c of rows) {
    const been = new Set([c.stage, ...(c.activities ?? []).filter((a: any) => a.type === "stage").map((a: any) => a.to)]);
    const won = c.stage === "customer";
    const quoted = ["quoted", "closing", "customer"].some((s) => been.has(s));
    const reached = { contacted: quoted || !!c.lastContactAt || been.has("contacted") || been.has("interested"), quoted, won, lost: c.stage === "lost" };
    const count = (r: Row) => {
      r.total++;
      for (const [k, v] of Object.entries(reached)) if (v) r[k as keyof Row]++;
    };
    count(totals);
    for (const [g, key] of [["source", c.source], ["ad", c.adSource], ["country", c.country], ["category", c.partCategory], ["agent", c.assignee]] as const) {
      const k = key ?? "";
      if (g === "ad" && !k) continue;
      if (!groups[g].has(k)) groups[g].set(k, blank());
      count(groups[g].get(k)!);
    }
    if (reached.lost) lostReasons.set(c.lostReason ?? "", (lostReasons.get(c.lostReason ?? "") ?? 0) + 1);
    for (const d of c.missing ?? []) if (d in missing) missing[d]++;
  }
  const revenue: Money = {};
  for (const c of sales) addMoney(revenue, valueOf(c));
  const list = (m: Map<string, Row>) => [...m].map(([key, r]) => ({ key, ...r })).sort((a, b) => b.total - a.total).slice(0, 12);
  return {
    days, totals, sales: sales.length, revenue,
    by: { source: list(groups.source), ad: list(groups.ad), country: list(groups.country), category: list(groups.category), agent: list(groups.agent) },
    lostReasons: [...lostReasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 12),
    missing,
  };
}
