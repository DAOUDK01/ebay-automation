/** /api/customers: potential and existing customers, their cars, follow-ups and contact history. */
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../leads/models";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { Quote } from "../quotes/models";
import { phoneKey, phoneRegex, today } from "./link";
import { ACTIVITY_TYPES, Customer, CUSTOMER_TYPES, INTERESTS, SOURCES, STAGES } from "./models";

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
    email: text(120),
    language: text(40),
    country: text(60),
    city: text(80),
    address: text(500),
    trn: text(40),
    source: z.enum(SOURCES),
    stage: z.enum(STAGES),
    lostReason: text(300),
    interest: z.enum(INTERESTS),
    lookingFor: text(1000),
    vehicles: z
      .array(z.object({ make: text(60), model: text(60), year: text(4), vin: text(17).transform((v) => v.toUpperCase()), notes: text(200) }).partial())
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
  email: c.email,
  language: c.language,
  country: c.country,
  city: c.city,
  address: c.address,
  trn: c.trn,
  source: c.source,
  stage: c.stage,
  lostReason: c.lostReason,
  interest: c.interest,
  lookingFor: c.lookingFor,
  vehicles: c.vehicles ?? [],
  tags: c.tags ?? [],
  assignee: c.assignee,
  followUpOn: c.followUpOn,
  followUpNote: c.followUpNote,
  notes: c.notes,
  activities: [...(c.activities ?? [])]
    .sort((a: any, b: any) => +new Date(b.at) - +new Date(a.at))
    .map((a: any) => ({ id: String(a._id), type: a.type, text: a.text, by: a.by, at: a.at })),
  lastContactAt: c.lastContactAt,
  createdBy: c.createdBy,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const who = (c: any) => c.name || c.company || c.phone || "a customer";

/** save, turning a second customer with the same number into a clear message */
async function saveUnique(c: any) {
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

const myName = async (req: Request) => {
  const me: any = await User.findById(uid(req)).select("email name").lean();
  return me?.name || me?.email || "";
};

/** the same car twice is kept once (by VIN, else year + make + model) */
const carKey = (v: any) => (v.vin ? `vin:${v.vin}` : [v.year, v.make, v.model].join("|")).toLowerCase();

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
  ["Email", (c) => c.email],
  ["Language", (c) => c.language],
  ["Country", (c) => c.country],
  ["City", (c) => c.city],
  ["Address", (c) => c.address],
  ["TRN", (c) => c.trn],
  ["Source", (c) => c.source],
  ["Stage", (c) => c.stage],
  ["Interest", (c) => c.interest],
  ["Looking for", (c) => c.lookingFor],
  ["Vehicles", (c) => (c.vehicles ?? []).map((v: any) => [v.year, v.make, v.model, v.vin].filter(Boolean).join(" ")).join("; ")],
  ["Tags", (c) => (c.tags ?? []).join("; ")],
  ["Assigned to", (c) => c.assignee],
  ["Follow up on", (c) => c.followUpOn],
  ["Follow-up note", (c) => c.followUpNote],
  ["Notes", (c) => c.notes],
  ["Last contact", (c) => isoDay(c.lastContactAt)],
  ["Added", (c) => isoDay(c.createdAt)],
];

export function customersRouter() {
  const r = Router();

  r.get("/", async (req, res) => {
    const filter = listFilter(req);
    const userId = uid(req);
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const sort: Record<string, 1 | -1> = req.query.due === "1" ? { followUpOn: 1, _id: 1 } : { updatedAt: -1, _id: 1 };
    const [rows, total, stages, due] = await Promise.all([
      Customer.find(filter).select("-activities").sort(sort).skip((page - 1) * 50).limit(50).lean(),
      Customer.countDocuments(filter),
      Customer.aggregate([{ $match: { userId } }, { $group: { _id: "$stage", n: { $sum: 1 } } }]),
      Customer.countDocuments({ userId, followUpOn: { $gt: "", $lte: today() }, stage: { $ne: "lost" } }),
    ]);
    res.json({ customers: rows.map(publicCustomer), total, page, pageSize: 50, stages: Object.fromEntries(stages.map((s) => [s._id, s.n])), due, today: today() });
  });

  /** the list as a spreadsheet (same filters) */
  r.get("/export.csv", async (req, res) => {
    const rows = await Customer.find(listFilter(req)).select("-activities").sort({ updatedAt: -1 }).limit(20_000).lean();
    const lines = [CSV.map(([h]) => h), ...rows.map((c) => CSV.map(([, get]) => get(c)))].map((cells) => cells.map(csvCell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="customers-${today()}.csv"`);
    res.send(`\ufeff${lines.join("\r\n")}`); // BOM: Excel reads Arabic names correctly
  });

  /** is this number saved already? */
  r.get("/lookup", async (req, res) => {
    const key = phoneKey(String(req.query.phone ?? ""));
    const c: any = key.length >= 7 ? await Customer.findOne({ userId: uid(req), phoneKey: key }).select("name company phone stage").lean() : null;
    res.json({ customer: c ? { id: String(c._id), name: who(c), stage: c.stage } : null });
  });

  r.post("/", async (req, res) => {
    const b = parseBody(body, req.body ?? {});
    if (!b.name && !b.phone && !b.company) throw new HttpError(400, "Enter at least a name, a company or a phone number");
    const c = new Customer({ ...b, userId: uid(req), phoneKey: phoneKey(b.phone ?? ""), createdBy: await myName(req) });
    await saveUnique(c);
    res.status(201).json({ customer: publicCustomer(c) });
  });

  /** save a WhatsApp lead's customer: a new record, or its car and request added to the one with that number */
  r.post("/from-lead", async (req, res) => {
    const { leadId } = parseBody(z.object({ leadId: z.string() }), req.body);
    const userId = uid(req);
    const lead: any = await Lead.findOne({ _id: oid(leadId, "Lead"), userId }).lean();
    if (!lead) throw new HttpError(404, "Lead not found");
    const key = phoneKey(lead.waId ?? "");
    const car = { make: lead.car?.make ?? "", model: lead.car?.model ?? "", year: lead.car?.year ?? "", vin: lead.car?.vin ?? "", notes: "" };
    const wants = [lead.partDescription, (lead.partNumbers ?? []).join(", ")].filter(Boolean).join(" - ");
    const found = key ? await Customer.findOne({ userId, phoneKey: key }) : null;
    const c: any =
      found ??
      new Customer({
        userId,
        name: lead.name || (key ? "" : "Customer"),
        phone: key ? `+${key}` : "",
        phoneKey: key,
        assignee: lead.assignee ?? "",
        createdBy: await myName(req),
        source: lead.source === "manual" ? "other" : "whatsapp",
        stage: lead.status === "won" ? "customer" : lead.status === "quoted" ? "quoted" : "new",
        lastContactAt: lead.lastMessageAt ?? null,
      });
    if ((car.make || car.model || car.vin) && !c.vehicles.some((v: any) => carKey(v) === carKey(car))) c.vehicles.push(car);
    if (wants && !c.lookingFor.toLowerCase().includes(wants.toLowerCase())) c.lookingFor = [c.lookingFor, wants].filter(Boolean).join("\n").slice(0, 1000);
    await saveUnique(c);
    res.status(found ? 200 : 201).json({ customer: publicCustomer(c), created: !found });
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
            .select("waId status availability vehicle partDescription partNumbers lastMessage lastMessageAt")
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
    const bought: Record<string, number> = {};
    for (const q of mine) if (q.status === "paid") bought[q.currency] = (bought[q.currency] ?? 0) + (q.total ?? 0);
    res.json({
      customer: publicCustomer(c),
      leads: leads
        .filter((l) => phoneKey(l.waId) === key)
        .map((l) => ({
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
    const b = parseBody(body, req.body);
    c.set(b);
    if (b.phone !== undefined) c.phoneKey = phoneKey(b.phone);
    if (c.stage !== "lost") c.lostReason = "";
    if (!c.name && !c.phone && !c.company) throw new HttpError(400, "Keep at least a name, a company or a phone number");
    await saveUnique(c);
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
      if (c.stage === "new") set.stage = "contacted";
    }
    if (b.followUpOn !== undefined) {
      set.followUpOn = b.followUpOn;
      set.followUpNote = b.followUpOn ? (b.followUpNote ?? "") : "";
    }
    // $push: two people logging at once both keep their entry
    const saved = await Customer.findOneAndUpdate(
      { _id: c._id, userId: uid(req) },
      { $push: { activities: { type: b.type, text: b.text, by: b.by || (await myName(req)), at } }, $set: set },
      { returnDocument: "after" },
    ).lean();
    if (!saved) throw new HttpError(404, "Customer not found");
    res.status(201).json({ customer: publicCustomer(saved) });
  });

  r.delete("/:id/activities/:activityId", async (req, res) => {
    const saved = await Customer.findOneAndUpdate(
      { _id: oid(req.params.id), userId: uid(req) },
      { $pull: { activities: { _id: oid(req.params.activityId, "Log entry") } } },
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
