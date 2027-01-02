/** The start page: an admin sees the whole business, a member their own work. CRM days are UAE days, shifts Pakistan's. */
import { Router } from "express";
import { Types } from "mongoose";
import { Call } from "../calls/models";
import { followUps } from "../customers/crm";
import { today } from "../customers/link";
import { Customer } from "../customers/models";
import { Lead } from "../leads/models";
import { User } from "../models/User";
import { Quote } from "../quotes/models";
import { entriesOf, settingsOf, summaryOf } from "../team/roster";
import { dayOf } from "../team/shifts";
import { z } from "zod";
import { WORK_MODEL_IDS } from "../lib/models";
import { parseBody } from "../middleware/error";
import { AI_JOBS } from "../models/Usage";
import { aiOverview, chooseModel } from "./ai";

const CONTACT = ["call", "whatsapp", "visit", "email"];

/** `name` null = everybody */
async function work(userId: Types.ObjectId, name: string | null) {
  const day = today();
  const from = new Date(`${day}T00:00:00+04:00`);
  const month = new Date(`${day.slice(0, 7)}-01T00:00:00+04:00`);
  const yesterday = new Date(from.getTime() - 24 * 3600_000);
  const mine: Record<string, string> = name === null ? {} : { assignee: name };
  const openLead: Record<string, any> = { userId, status: { $nin: ["won", "lost"] } };
  const [f, newLeads, unassigned, leadsToday, leadsYesterday, quotesToday, callsToday, contacts, closing, wonThisMonth] = await Promise.all([
    followUps(userId, name),
    Lead.countDocuments({ userId, status: "new", ...mine }),
    Lead.countDocuments({ ...openLead, assignee: "" }),
    Lead.countDocuments({ userId, ...mine, createdAt: { $gte: from } }),
    Lead.countDocuments({ userId, ...mine, createdAt: { $gte: yesterday, $lt: from } }),
    Quote.countDocuments({ userId, createdAt: { $gte: from }, ...(name === null ? {} : { createdBy: name }) }),
    // an incoming call rings on every phone: only the one who took it had a call
    Call.countDocuments({ userId, createdAt: { $gte: from }, $or: [{ direction: "out" }, { answeredAt: { $ne: null } }, { status: "answered" }], ...(name === null ? {} : { agent: name }) }),
    Customer.aggregate<{ _id: string; n: number }>([
      { $match: { userId, "activities.at": { $gte: from } } },
      { $unwind: "$activities" },
      { $match: { "activities.at": { $gte: from }, "activities.type": { $in: CONTACT }, ...(name === null ? {} : { "activities.by": name }) } },
      { $group: { _id: "$activities.by", n: { $sum: 1 } } },
      { $sort: { n: -1, _id: 1 } },
    ]),
    Customer.countDocuments({ userId, ...mine, stage: "closing" }),
    Customer.countDocuments({ userId, ...mine, stage: "customer", stageAt: { $gte: month } }),
  ]);
  // what to do first: promised dates that have passed, then today's, then whoever waits for an answer
  const seen = new Set<string>();
  const next = [
    ...f.overdue.rows.map((c) => ({ ...c, why: "overdue" as const })),
    ...f.due.rows.map((c) => ({ ...c, why: "due" as const })),
    ...f.waiting.rows.map((c) => ({ ...c, why: "waiting" as const })),
  ].filter((c) => !seen.has(c.id) && seen.add(c.id));
  return {
    today: day,
    waiting: f.waiting.count, overdue: f.overdue.count, due: f.due.count,
    newLeads, unassigned, leadsToday, leadsYesterday, quotesToday, callsToday, closing, wonThisMonth,
    contactsToday: contacts.reduce((n, c) => n + c.n, 0),
    next: next.slice(0, 6).map(({ id, name, phone, stage, interest, assignee, lookingFor, vehicle, lastMessage, followUpOn, followUpNote, lastInboundAt, why }) => ({ id, name, phone, stage, interest, assignee, lookingFor, vehicle, lastMessage, followUpOn, followUpNote, lastInboundAt, why })),
    /** customer contacts logged today, per person (admins) */
    agents: name === null ? contacts.map((c) => ({ name: c._id || "", contacts: c.n })) : [],
  };
}

export function dashboardRouter() {
  const r = Router();
  r.get("/", async (req, res) => {
    const now = new Date();
    const { id, name, admin } = req.member!;
    const [w, u, s] = await Promise.all([work(new Types.ObjectId(req.userId!), admin ? null : name), User.findById(id).lean(), settingsOf(req.userId!)]);
    // their own last 30 days
    const from = dayOf(new Date(now.getTime() - 29 * 24 * 3600_000));
    const entries = (await entriesOf(req.userId!, [u], s, from, dayOf(now), now)).get(String(u!._id))!;
    res.json({ ...w, attendance: entries.length ? summaryOf(entries, now) : null });
  });

  // admins only: neither is on the members' list in lib/access
  r.get("/ai", async (req, res) => void res.json(await aiOverview(req.userId!)));
  r.put("/ai", async (req, res) => {
    const { job, model } = parseBody(z.object({ job: z.enum(AI_JOBS), model: z.enum(WORK_MODEL_IDS) }), req.body);
    await chooseModel(req.userId!, job, model);
    res.json(await aiOverview(req.userId!));
  });
  return r;
}
