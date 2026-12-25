/** /api/customers: potential and existing customers, their cars, follow-ups and contact history. */
import express, { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { AVAILABILITY, Lead, LeadMessage, WatiSettings } from "../leads/models";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { Quote } from "../quotes/models";
import { followUps, OPEN, pipeline, stats, WAITING } from "./crm";
import { DETAILS, PART_CATEGORIES } from "./fill";
import { importZoho } from "./import";
import { customerFromLead, moveStage, phoneKey, phoneRegex, saveUnique, today, who } from "./link";
import { ACTIVITY_TYPES, Customer, CUSTOMER_TYPES, INTERESTS, isFinal, SOURCES, STAGES } from "./models";
import { teamReport } from "./report";

const uid = (req: Request) => new Types.ObjectId(req.userId!);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const oid = (v: unknown, what = "Customer") => {
  const s = String(v ?? "");
  if (!/^[0-9a-f]{24}$/i.test(s)) throw new HttpError(404, `${what} not found`);
  return new Types.ObjectId(s);
};
const text = (max: number) => z.string().trim().max(max);
const day = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "must be a date");

const body = z
  .object({
    name: text(120),
    company: text(160),
    type: z.enum(CUSTOMER_TYPES),
    phone: text(40),
    otherPhone: text(40),
    doNotCall: z.boolean(),
    email: text(120),
    language: text(40),
    country: text(60),
    city: text(80),
    address: text(500),
    trn: text(40),
    source: z.enum(SOURCES),
    stage: z.enum(STAGES),
    lostReason: text(300),
    dealValue: z.coerce.number().min(0).max(100_000_000),
    closeOn: day,
    interest: z.enum(INTERESTS),
    lookingFor: text(1000),
    partCategory: z.enum(["", ...PART_CATEGORIES]),
    partSide: text(60),
    partCondition: z.enum(["", "new", "used"]),
    vehicles: z
      .array(z.object({ make: text(60), model: text(60), year: text(4), vin: text(17).transform((v) => v.toUpperCase()), notes: text(200), leadId: text(24) }).partial())
      .max(50),
    tags: z.array(text(40).min(1)).max(20),
    assignee: text(60),
    followUpOn: day,
    followUpNote: text(300),
    notes: text(4000),
  })
  .partial();

const publicCustomer = (c: any) => ({
  id: String(c._id),
  name: c.name,
  company: c.company,
  type: c.type,
  phone: c.phone,
  /** for wa.me links */
  waNumber: c.phoneKey,
  otherPhone: c.otherPhone,
  doNotCall: !!c.doNotCall,
  email: c.email,
  language: c.language,
  country: c.country,
  city: c.city,
  address: c.address,
  trn: c.trn,
  source: c.source,
  stage: c.stage,
  stageAt: c.stageAt ?? c.createdAt,
  lostReason: c.lostReason,
  dealValue: c.dealValue ?? 0,
  closeOn: c.closeOn ?? "",
  interest: c.interest,
  lookingFor: c.lookingFor,
  partCategory: c.partCategory ?? "",
  partSide: c.partSide ?? "",
  partCondition: c.partCondition ?? "",
  availability: c.availability ?? "",
  stockNote: c.stockNote ?? "",
  adSource: c.adSource ?? "",
  firstMessage: c.firstMessage ?? "",
  lastMessage: c.lastMessage ?? "",
  lastInboundAt: c.lastInboundAt ?? null,
  messages: c.messages ?? 0,
  chatLink: c.chatLink ?? "",
  missing: c.missing ?? [],
  /** the AI is going to read their imported messages */
  reading: !!c.enrichAfter,
  vehicles: c.vehicles ?? [],
  tags: c.tags ?? [],
  assignee: c.assignee,
  followUpOn: c.followUpOn,
  followUpNote: c.followUpNote,
  notes: c.notes,
  activities: [...(c.activities ?? [])]
    .sort((a: any, b: any) => +new Date(b.at) - +new Date(a.at))
    .map((a: any) => ({ id: String(a._id), type: a.type, text: a.text, from: a.from ?? "", to: a.to ?? "", by: a.by, at: a.at })),
  lastContactAt: c.lastContactAt,
  createdBy: c.createdBy,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const myName = async (req: Request) => {
  const me: any = await User.findById(uid(req)).select("email name").lean();
  return me?.name || me?.email || "";
};

function listFilter(req: Request) {
  const filter: Record<string, any> = { userId: uid(req) };
  const pick = (k: string, allowed: readonly string[]) => {
    const v = String(req.query[k] ?? "");
    if (allowed.includes(v)) filter[k] = v;
  };
  pick("stage", STAGES);
  pick("type", CUSTOMER_TYPES);
  pick("source", SOURCES);
  pick("interest", INTERESTS);
  pick("partCategory", PART_CATEGORIES);
  pick("availability", AVAILABILITY);
  const lacks = String(req.query.missing ?? "");
  if (lacks === "any") filter["missing.0"] = { $exists: true };
  else if ((DETAILS as readonly string[]).includes(lacks)) filter.missing = lacks;
  if (req.query.waiting === "1") {
    Object.assign(filter, WAITING);
    filter.stage ??= OPEN;
  }
  const assignee = String(req.query.assignee ?? "");
  if (assignee) filter.assignee = assignee === "-" ? "" : assignee;
  if (req.query.due === "1") {
    filter.followUpOn = { $gt: "", $lte: today() };
    filter.stage ??= { $ne: "lost" };
  }
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  if (q) {
    const rx = { $regex: esc(q), $options: "i" };
    const fields = ["name", "company", "phone", "otherPhone", "email", "city", "lookingFor", "tags", "notes", "vehicles.make", "vehicles.model", "vehicles.vin"];
    const or: Record<string, unknown>[] = fields.map((f) => ({ [f]: rx }));
    // a number typed any way: "056 497" finds +971 56 497 4989
    const digits = q.replace(/\D/g, "").replace(/^0+/, "");
    if (digits.length >= 4 && /^[\d\s+()-]+$/.test(q)) or.push({ phoneKey: { $regex: digits } });
    filter.$or = or;
  }
  return filter;
}

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  // a cell starting with = + - @ would run as a formula in Excel (phone numbers are fine)
  if (/^[=+\-@\t\r]/.test(s) && !/^\+?[\d\s()-]+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const isoDay = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : "");

const CSV: [string, (c: any) => unknown][] = [
  ["Name", (c) => c.name],
  ["Company", (c) => c.company],
  ["Type", (c) => c.type],
  ["Phone", (c) => c.phone],
  ["Other phone", (c) => c.otherPhone],
  ["Do not call", (c) => (c.doNotCall ? "yes" : "")],
  ["Email", (c) => c.email],
  ["Language", (c) => c.language],
  ["Country", (c) => c.country],
  ["City", (c) => c.city],
  ["Address", (c) => c.address],
  ["TRN", (c) => c.trn],
  ["Source", (c) => c.source],
  ["Stage", (c) => c.stage],
  ["Interest", (c) => c.interest],
  ["Deal value (AED)", (c) => c.dealValue || ""],
  ["Expected to close", (c) => c.closeOn],
  ["Looking for", (c) => c.lookingFor],
  ["Part type", (c) => c.partCategory],
  ["Side", (c) => c.partSide],
  ["New or used", (c) => c.partCondition],
  ["Stock", (c) => c.availability],
  ["Details missing", (c) => (c.missing ?? []).join("; ")],
  ["First message", (c) => c.firstMessage],
  ["Last message", (c) => c.lastMessage],
  ["Ad", (c) => c.adSource],
  ["Vehicles", (c) => (c.vehicles ?? []).map((v: any) => [v.year, v.make, v.model, v.vin].filter(Boolean).join(" ")).join("; ")],
  ["Tags", (c) => (c.tags ?? []).join("; ")],
  ["Assigned to", (c) => c.assignee],
  ["Follow up on", (c) => c.followUpOn],
  ["Follow-up note", (c) => c.followUpNote],
  ["Notes", (c) => c.notes],
  ["Last contact", (c) => isoDay(c.lastContactAt)],
  ["Added", (c) => isoDay(c.createdAt)],
];

/** ?assignee=Ali, "-" = nobody's, none = everybody's */
const agentOf = (req: Request) => (req.query.assignee ? (req.query.assignee === "-" ? "" : String(req.query.assignee).slice(0, 60)) : null);

/** a car corrected here is corrected on the lead it was read from too (the AI leaves it alone then), and its stock check runs again */
async function correctLeadCar(userId: Types.ObjectId, v: { leadId?: string; make?: string; model?: string; year?: string; vin?: string }) {
  const lead: any = await Lead.findOne({ _id: oid(v.leadId, "Lead"), userId });
  if (!lead) return;
  const changed = (["make", "model", "year", "vin"] as const).filter((k) => (v[k] ?? "") !== (lead.car?.[k] ?? ""));
  if (!changed.length) return;
  for (const k of changed) lead.set(`car.${k}`, v[k] ?? "");
  lead.edited = [...new Set([...(lead.edited ?? []), ...changed])];
  lead.vehicle = [v.year, v.make, v.model].filter(Boolean).join(" ");
  lead.analyzeAfter = new Date();
  await lead.save();
}

export function customersRouter() {
  const r = Router();

  r.get("/pipeline", async (req, res) => {
    const agent = agentOf(req);
    res.json(await pipeline(uid(req), agent === null ? {} : { assignee: agent }));
  });

  r.get("/followups", async (req, res) => {
    res.json(await followUps(uid(req), agentOf(req)));
  });

  r.get("/stats", async (req, res) => {
    const days = Number(req.query.days);
    res.json(await stats(uid(req), [7, 30, 90].includes(days) ? days : 30));
  });

  /** a Zoho leads export; without ?apply=1 it only says what would happen */
  r.post("/import", express.raw({ type: () => true, limit: 25 * 1024 * 1024 }), async (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) throw new HttpError(400, "The file is empty");
    const name = String(req.query.name ?? "leads.csv").slice(0, 200);
    res.json(await importZoho(uid(req), name, buf, { apply: req.query.apply === "1", ai: req.query.ai === "1", createdBy: "Zoho import" }));
  });

  /** give customers to an agent, or share them equally between several: ids, or everybody the filters (?...) find */
  r.post("/assign", async (req, res) => {
    const b = parseBody(
      z.object({ ids: z.array(z.string()).max(500).optional(), all: z.literal(true).optional(), agents: z.array(text(60).min(1)).min(1, "choose an agent").max(50) }),
      req.body,
    );
    if (!b.ids?.length && !b.all) throw new HttpError(400, "Choose customers first");
    const userId = uid(req);
    const filter = b.all ? listFilter(req) : { _id: { $in: b.ids!.map((x) => oid(x)) }, userId };
    const rows: any[] = await Customer.find(filter).select("leadId").sort({ createdAt: -1 }).limit(20_000).lean();
    const agents = [...new Set(b.agents)];
    for (const [i, assignee] of agents.entries()) {
      const mine = rows.filter((_, n) => n % agents.length === i);
      await Customer.updateMany({ _id: { $in: mine.map((c) => c._id) }, userId }, { $set: { assignee } });
      await Lead.updateMany({ _id: { $in: mine.map((c) => c.leadId).filter(Boolean) }, userId }, { $set: { assignee } });
    }
    res.json({ assigned: rows.length });
  });

  r.get("/", async (req, res) => {
    const filter = listFilter(req);
    const userId = uid(req);
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const sort: Record<string, 1 | -1> = req.query.due === "1" ? { followUpOn: 1, _id: 1 } : { updatedAt: -1, _id: 1 };
    const [rows, total, stages, due] = await Promise.all([
      Customer.find(filter).select("-activities -importedText").sort(sort).skip((page - 1) * 50).limit(50).lean(),
      Customer.countDocuments(filter),
      Customer.aggregate([{ $match: { userId } }, { $group: { _id: "$stage", n: { $sum: 1 } } }]),
      Customer.countDocuments({ userId, followUpOn: { $gt: "", $lte: today() }, stage: { $ne: "lost" } }),
    ]);
    res.json({ customers: rows.map(publicCustomer), total, page, pageSize: 50, stages: Object.fromEntries(stages.map((s) => [s._id, s.n])), due, today: today() });
  });

  /** the list as a spreadsheet (same filters) */
  r.get("/export.csv", async (req, res) => {
    const rows = await Customer.find(listFilter(req)).select("-activities -importedText").sort({ updatedAt: -1 }).limit(20_000).lean();
    const lines = [CSV.map(([h]) => h), ...rows.map((c) => CSV.map(([, get]) => get(c)))].map((cells) => cells.map(csvCell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="customers-${today()}.csv"`);
    res.send(`\ufeff${lines.join("\r\n")}`); // BOM: Excel reads Arabic names correctly
  });

  /** the team's day: deals close to winning, what each agent did, leads nobody has */
  r.get("/report", async (req, res) => {
    const d = String(req.query.day ?? "");
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
    res.json(await teamReport(uid(req), valid ? d : today()));
  });

  /** is this number saved already? */
  r.get("/lookup", async (req, res) => {
    const key = phoneKey(String(req.query.phone ?? ""));
    const c: any = key.length >= 7 ? await Customer.findOne({ userId: uid(req), phoneKey: key }).select("name company phone stage").lean() : null;
    res.json({ customer: c ? { id: String(c._id), name: who(c), stage: c.stage } : null });
  });

  r.post("/", async (req, res) => {
    const { stage, ...b } = parseBody(body, req.body ?? {});
    if (!b.name && !b.phone && !b.company) throw new HttpError(400, "Enter at least a name, a company or a phone number");
    const c = new Customer({ ...b, interestBy: b.interest && b.interest !== "warm" ? "hand" : "auto", userId: uid(req), phoneKey: phoneKey(b.phone ?? ""), createdBy: await myName(req) });
    if (stage) moveStage(c, stage, c.assignee);
    if (stage === "lost") c.lostReason = b.lostReason ?? "";
    await saveUnique(c);
    res.status(201).json({ customer: publicCustomer(c) });
  });

  /** save a WhatsApp lead's customer: a new record, or its car and request added to the one with that number */
  r.post("/from-lead", async (req, res) => {
    const { leadId } = parseBody(z.object({ leadId: z.string() }), req.body);
    const lead = await Lead.findOne({ _id: oid(leadId, "Lead"), userId: uid(req) }).lean();
    if (!lead) throw new HttpError(404, "Lead not found");
    const { customer, created } = await customerFromLead(lead, { createdBy: await myName(req) });
    res.status(created ? 201 : 200).json({ customer: publicCustomer(customer), created });
  });

  /** hand WhatsApp leads to an agent: they join the agent's customers */
  r.post("/assign-leads", async (req, res) => {
    const b = parseBody(z.object({ leadIds: z.array(z.string()).min(1).max(100), assignee: text(60).min(1, "choose an agent") }), req.body);
    const userId = uid(req);
    const leads = await Lead.find({ _id: { $in: b.leadIds.map((x) => oid(x, "Lead")) }, userId });
    const createdBy = await myName(req);
    for (const lead of leads) {
      lead.assignee = b.assignee;
      await lead.save();
      await customerFromLead(lead.toObject(), { createdBy }); // one after another: two leads may be the same person
    }
    res.json({ assigned: leads.length });
  });

  const customerOf = async (req: Request) => {
    const c = await Customer.findOne({ _id: oid(req.params.id), userId: uid(req) });
    if (!c) throw new HttpError(404, "Customer not found");
    return c;
  };

  /** one customer with their WhatsApp requests and quotations */
  r.get("/:id", async (req, res) => {
    const c = await customerOf(req);
    const userId = uid(req);
    const key = c.phoneKey;
    const byPhone = key.length >= 7;
    const [leads, quotes]: [any[], any[]] = await Promise.all([
      byPhone
        ? Lead.find({ userId, waId: phoneRegex(key) })
            .select("waId conversationId status availability vehicle partDescription partNumbers lastMessage lastMessageAt")
            .sort({ lastMessageAt: -1 })
            .limit(100)
            .lean()
        : [],
      Quote.find({ userId, $or: [{ customerId: c._id }, ...(byPhone ? [{ "customer.phone": phoneRegex(key) }] : [])] })
        .select("number invoiceNumber status currency total createdAt customerId customer.phone items.description")
        .sort({ createdAt: -1 })
        .limit(200)
        .lean(),
    ]);
    const mine = quotes.filter((q) => (q.customerId ? String(q.customerId) === String(c._id) : phoneKey(q.customer?.phone ?? "") === key));
    const own = leads.filter((l) => phoneKey(l.waId) === key);
    const [messages, st] = await Promise.all([
      own.length ? LeadMessage.find({ leadId: { $in: own.map((l) => l._id) }, direction: "in" }).select("text type at").sort({ at: -1, _id: -1 }).limit(50).lean() : [],
      WatiSettings.findOne({ userId }).select("endpoint").lean(),
    ]);
    const account = /\/(\d{4,})\/?$/.exec(st?.endpoint ?? "")?.[1];
    const chat = own.find((l) => l.conversationId)?.conversationId;
    const bought: Record<string, number> = {};
    for (const q of mine) if (q.status === "paid") bought[q.currency] = (bought[q.currency] ?? 0) + (q.total ?? 0);
    res.json({
      customer: { ...publicCustomer(c), chatLink: account && chat ? `https://live.wati.io/${account}/teamInbox/${chat}` : c.chatLink },
      /** what they wrote, oldest first (imported customers: without times) */
      messages: messages.length
        ? messages.reverse().map((m) => ({ text: m.text || `[${m.type}]`, at: m.at as Date | null }))
        : c.importedText.split("\n").filter(Boolean).map((t) => ({ text: t, at: null })),
      leads: own.map((l) => ({
          id: String(l._id), status: l.status, availability: l.availability, vehicle: l.vehicle,
          request: l.partDescription || l.partNumbers?.join(", ") || l.lastMessage, at: l.lastMessageAt,
      })),
      quotes: mine.map((q) => ({
        id: String(q._id), number: q.number, invoiceNumber: q.invoiceNumber, status: q.status, currency: q.currency, total: q.total,
        firstItem: q.items?.[0]?.description ?? "", createdAt: q.createdAt,
      })),
      /** paid quotations, per currency */
      bought,
      today: today(),
    });
  });

  r.patch("/:id", async (req, res) => {
    const c = await customerOf(req);
    const { stage, ...b } = parseBody(body, req.body);
    if (b.interest && b.interest !== c.interest) c.interestBy = "hand";
    c.set(b);
    if (b.phone !== undefined) c.phoneKey = phoneKey(b.phone);
    if (stage) moveStage(c, stage, c.assignee);
    if (c.stage !== "lost") c.lostReason = "";
    if (!c.name && !c.phone && !c.company) throw new HttpError(400, "Keep at least a name, a company or a phone number");
    await saveUnique(c);
    for (const v of b.vehicles ?? []) if (v.leadId) await correctLeadCar(uid(req), v);
    // the lead they came from follows: its agent, and won / lost
    if (c.leadId && (b.assignee !== undefined || (stage && isFinal(stage)))) {
      const set = { ...(b.assignee !== undefined ? { assignee: c.assignee } : {}), ...(stage && isFinal(stage) ? { status: stage === "lost" ? "lost" : "won" } : {}) };
      await Lead.updateOne({ _id: c.leadId, userId: uid(req) }, { $set: set });
    }
    res.json({ customer: publicCustomer(c) });
  });

  /** log a call, message, visit or note; optionally plan the next follow-up with it */
  r.post("/:id/activities", async (req, res) => {
    const c = await customerOf(req);
    const b = parseBody(
      z.object({ type: z.enum(ACTIVITY_TYPES), text: text(2000).min(1), by: text(60).optional(), followUpOn: day.optional(), followUpNote: text(300).optional() }),
      req.body,
    );
    if (c.activities.length >= 2000) throw new HttpError(400, "This customer's log is full (2,000 entries)");
    const at = new Date();
    const set: Record<string, unknown> = {};
    if (b.type !== "note") {
      set.lastContactAt = at;
      if (c.stage === "new") Object.assign(set, { stage: "contacted", stageAt: at });
    }
    if (b.followUpOn !== undefined) {
      set.followUpOn = b.followUpOn;
      set.followUpNote = b.followUpOn ? (b.followUpNote ?? "") : "";
    }
    // counted for the agent who looks after them unless somebody else is named
    const by = b.by || c.assignee || (await myName(req));
    const entries: object[] = [{ type: b.type, text: b.text, by, at }];
    if (set.stage) entries.push({ type: "stage", from: c.stage, to: set.stage, by, at });
    // $push: two people logging at once both keep their entry
    const saved = await Customer.findOneAndUpdate(
      { _id: c._id, userId: uid(req) },
      { $push: { activities: { $each: entries } }, $set: set },
      { returnDocument: "after" },
    ).lean();
    if (!saved) throw new HttpError(404, "Customer not found");
    res.status(201).json({ customer: publicCustomer(saved) });
  });

  r.delete("/:id/activities/:activityId", async (req, res) => {
    const saved = await Customer.findOneAndUpdate(
      { _id: oid(req.params.id), userId: uid(req) },
      { $pull: { activities: { _id: oid(req.params.activityId, "Log entry"), type: { $ne: "stage" } } } },
      { returnDocument: "after" },
    ).lean();
    if (!saved) throw new HttpError(404, "Customer not found");
    res.json({ customer: publicCustomer(saved) });
  });

  r.delete("/:id", async (req, res) => {
    await (await customerOf(req)).deleteOne(); // their leads and quotations stay
    res.json({ ok: true });
  });

  return r;
}
