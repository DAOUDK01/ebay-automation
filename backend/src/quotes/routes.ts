/** /api/quotes: quotations and tax invoices. */
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { advanceStage, customerFromLead } from "../customers/link";
import { Customer } from "../customers/models";
import { Lead } from "../leads/models";
import { CURRENCIES, nextNumber, Quote, QUOTE_STATUSES, QuoteSettings } from "./models";
import { amountInWords, computeTotals } from "./totals";

const uid = (req: Request) => new Types.ObjectId(req.userId!);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const oid = (v: unknown) => {
  const s = String(v ?? "");
  if (!/^[0-9a-f]{24}$/i.test(s)) throw new HttpError(404, "Quotation not found");
  return new Types.ObjectId(s);
};

async function settingsFor(userId: Types.ObjectId) {
  return (await QuoteSettings.findOne({ userId })) ?? (await QuoteSettings.findOneAndUpdate({ userId }, { $setOnInsert: { userId } }, { upsert: true, returnDocument: "after" }))!;
}

const money = z.coerce.number().min(0).max(100_000_000);
const text = (max: number) => z.string().max(max);

const itemSchema = z.object({
  description: text(500).default(""),
  partNumber: text(80).default(""),
  brand: text(80).default(""),
  condition: text(40).default(""),
  conditionType: text(60).default(""),
  warranty: text(120).default(""),
  qty: z.coerce.number().min(0).max(100_000).default(1),
  unitPrice: money.default(0),
  source: text(200).default(""),
});

const quoteBody = z.object({
  customer: z
    .object({ name: text(120), phone: text(40), email: text(120), company: text(160), address: text(500), trn: text(40) })
    .partial()
    .optional(),
  vehicle: z.object({ make: text(60), model: text(60), year: text(4), vin: text(17) }).partial().optional(),
  items: z.array(itemSchema).max(100).optional(),
  currency: z.string().trim().toUpperCase().min(2).max(8).optional(),
  vatMode: z.enum(["add", "included", "none"]).optional(),
  vatRate: z.coerce.number().min(0).max(30).optional(),
  discount: money.optional(),
  delivery: z.object({ method: z.enum(["ship", "pickup"]), cost: money.nullable(), address: text(500) }).partial().optional(),
  payment: z.object({ method: z.enum(["link", "cod", "pickup", "transfer"]), link: text(1000) }).partial().optional(),
  validityDays: z.coerce.number().int().min(0).max(365).optional(),
  notes: text(4000).optional(),
  status: z.enum(QUOTE_STATUSES).optional(),
});

/** the totals as the documents show them */
function withTotals(q: any) {
  const t = computeTotals(q.items ?? [], {
    vatMode: q.vatMode,
    vatRate: q.vatRate,
    discount: q.discount,
    shipping: q.delivery?.method === "ship" ? q.delivery?.cost : 0,
  });
  return { ...t, inWords: amountInWords(t.total, q.currency) };
}

const publicQuote = (q: any) => ({
  id: String(q._id),
  number: q.number,
  invoiceNumber: q.invoiceNumber,
  status: q.status,
  customer: q.customer,
  vehicle: q.vehicle,
  items: q.items,
  currency: q.currency,
  vatMode: q.vatMode,
  vatRate: q.vatRate,
  discount: q.discount,
  delivery: q.delivery,
  payment: q.payment,
  validityDays: q.validityDays,
  notes: q.notes,
  leadId: q.leadId ? String(q.leadId) : null,
  customerId: q.customerId ? String(q.customerId) : null,
  createdBy: q.createdBy,
  sentAt: q.sentAt,
  invoicedAt: q.invoicedAt,
  paidAt: q.paidAt,
  paidHow: q.paidHow,
  createdAt: q.createdAt,
  updatedAt: q.updatedAt,
  totals: withTotals(q),
});

const publicSettings = (s: any) => ({
  brand: s.brand,
  tagline: s.tagline,
  legalName: s.legalName,
  address: s.address,
  phone: s.phone,
  email: s.email,
  website: s.website,
  trn: s.trn,
  mapLink: s.mapLink,
  bank: s.bank,
  currency: s.currency,
  vatRate: s.vatRate,
  validityDays: s.validityDays,
  numberCode: s.numberCode,
  terms: s.terms,
  invoiceTerms: s.invoiceTerms,
  guaranteeTitle: s.guaranteeTitle,
  guarantee: s.guarantee,
});

export function quotesRouter() {
  const r = Router();

  // ------------------------------------------------------------ company details
  r.get("/settings", async (req, res) => {
    res.json({ settings: publicSettings(await settingsFor(uid(req))), currencies: CURRENCIES });
  });

  r.put("/settings", async (req, res) => {
    const b = parseBody(
      z
        .object({
          brand: text(80),
          tagline: text(200),
          legalName: text(200),
          address: text(500),
          phone: text(60),
          email: text(120),
          website: text(120),
          trn: text(40),
          mapLink: text(500),
          bank: z.object({ bankName: text(120), accountName: text(200), accountNumber: text(60), iban: text(60), swift: text(30), branch: text(120) }).partial(),
          currency: z.string().trim().toUpperCase().min(2).max(8),
          vatRate: z.coerce.number().min(0).max(30),
          validityDays: z.coerce.number().int().min(0).max(365),
          numberCode: z.string().trim().max(8).regex(/^[A-Za-z0-9]*$/, "letters and digits only"),
          terms: text(4000),
          invoiceTerms: text(2000),
          guaranteeTitle: text(80),
          guarantee: text(1000),
        })
        .partial(),
      req.body,
    );
    const s = await settingsFor(uid(req));
    const { bank, ...rest } = b;
    s.set(rest);
    if (bank) for (const [k, v] of Object.entries(bank)) s.set(`bank.${k}`, v);
    await s.save();
    res.json({ settings: publicSettings(s) });
  });

  // ------------------------------------------------------------ quotes
  r.get("/", async (req, res) => {
    const filter: Record<string, any> = { userId: uid(req) };
    const status = String(req.query.status ?? "");
    if ((QUOTE_STATUSES as readonly string[]).includes(status)) filter.status = status;
    const q = String(req.query.q ?? "").trim();
    if (q) {
      const rx = { $regex: esc(q), $options: "i" };
      filter.$or = [{ number: rx }, { invoiceNumber: rx }, { "customer.name": rx }, { "customer.phone": rx }, { "items.partNumber": rx }, { "items.description": rx }];
    }
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const [rows, total] = await Promise.all([Quote.find(filter).sort({ createdAt: -1 }).skip((page - 1) * 50).limit(50).lean(), Quote.countDocuments(filter)]);
    res.json({
      quotes: rows.map((x: any) => ({
        id: String(x._id),
        number: x.number,
        invoiceNumber: x.invoiceNumber,
        status: x.status,
        customer: x.customer,
        vehicle: x.vehicle,
        itemCount: x.items?.length ?? 0,
        firstItem: x.items?.[0]?.description ?? "",
        currency: x.currency,
        total: x.total,
        createdAt: x.createdAt,
        createdBy: x.createdBy,
      })),
      total,
      page,
      pageSize: 50,
    });
  });

  /** a new quotation (from a WhatsApp lead: customer, car and parts filled in; from a saved customer: details and car) */
  r.post("/", async (req, res) => {
    const userId = uid(req);
    const { leadId, customerId, ...body } = parseBody(quoteBody.extend({ leadId: z.string().optional(), customerId: z.string().optional() }), req.body ?? {});
    const st = await settingsFor(userId);
    const me = await User.findById(userId).select("email name").lean();
    const draft: Record<string, any> = {
      userId,
      number: await nextNumber(userId, "QT", st.numberCode),
      currency: st.currency,
      vatRate: st.vatRate,
      validityDays: st.validityDays,
      createdBy: (me as any)?.name || me?.email || "",
      items: [],
    };
    if (leadId) {
      const lead: any = await Lead.findOne({ _id: oid(leadId), userId }).lean();
      if (!lead) throw new HttpError(404, "Lead not found");
      draft.leadId = lead._id;
      // a quotation makes them a deal to follow: they join Customers
      if (!customerId) draft.customerId = (await customerFromLead(lead, { createdBy: draft.createdBy })).customer!._id;
      draft.customer = { name: lead.name ?? "", phone: lead.waId ? `+${lead.waId}` : "" };
      draft.vehicle = { make: lead.car?.make ?? "", model: lead.car?.model ?? "", year: lead.car?.year ?? "", vin: lead.car?.vin ?? "" };
      // the parts we found for them first (price from our listing), then what they asked for
      const found = (lead.ai?.matches ?? []).filter((m: any) => m.confidence !== "low" && m.inStock).slice(0, 5);
      draft.items = found.length
        ? found.map((m: any) => ({ description: m.title, partNumber: m.partNumbers?.[0] ?? "", condition: m.condition || "", qty: 1, unitPrice: m.price ?? 0, source: m.where }))
        : lead.partDescription || lead.partNumbers?.length
          ? [{ description: lead.partDescription || "", partNumber: lead.partNumbers?.[0] ?? "", qty: 1, unitPrice: 0 }]
          : [];
    }
    if (customerId) {
      const c: any = await Customer.findOne({ _id: oid(customerId), userId }).lean();
      if (!c) throw new HttpError(404, "Customer not found");
      draft.customerId = c._id;
      draft.customer = { name: c.name, phone: c.phone, email: c.email, company: c.company, trn: c.trn, address: [c.address, c.city, c.country].filter(Boolean).join(", ") };
      const car = c.vehicles?.[0];
      if (car && !draft.vehicle) draft.vehicle = { make: car.make, model: car.model, year: car.year, vin: car.vin };
    }
    const quote = new Quote({ ...draft, ...body });
    quote.total = withTotals(quote).total;
    await quote.save();
    await advanceStage(userId, { customerId: quote.customerId, phone: quote.customer?.phone }, "quoted");
    res.status(201).json({ quote: publicQuote(quote) });
  });

  const quoteOf = async (req: Request) => {
    const q = await Quote.findOne({ _id: oid(req.params.id), userId: uid(req) });
    if (!q) throw new HttpError(404, "Quotation not found");
    return q;
  };

  r.get("/:id", async (req, res) => {
    const q = await quoteOf(req);
    res.json({ quote: publicQuote(q), settings: publicSettings(await settingsFor(uid(req))) });
  });

  r.patch("/:id", async (req, res) => {
    const q = await quoteOf(req);
    const b = parseBody(quoteBody, req.body);
    const { customer, vehicle, delivery, payment, ...rest } = b;
    q.set(rest);
    for (const [k, v] of Object.entries(customer ?? {})) q.set(`customer.${k}`, v);
    for (const [k, v] of Object.entries(vehicle ?? {})) q.set(`vehicle.${k}`, v);
    for (const [k, v] of Object.entries(delivery ?? {})) q.set(`delivery.${k}`, v);
    for (const [k, v] of Object.entries(payment ?? {})) q.set(`payment.${k}`, v);
    if (b.status === "sent" && !q.sentAt) q.sentAt = new Date();
    q.total = withTotals(q).total;
    await q.save();
    res.json({ quote: publicQuote(q) });
  });

  /** the customer bought: the quotation becomes a tax invoice with its own number */
  r.post("/:id/invoice", async (req, res) => {
    const q = await quoteOf(req);
    if (!q.items.length) throw new HttpError(400, "Add at least one part first");
    if (!q.invoiceNumber) {
      const st = await settingsFor(uid(req));
      q.invoiceNumber = await nextNumber(uid(req), "INV", st.numberCode);
      q.invoicedAt = new Date();
    }
    if (q.status !== "paid") q.status = "invoiced";
    await q.save();
    res.json({ quote: publicQuote(q) });
  });

  /** paid: online / at the warehouse / cash on delivery / bank transfer; "" = not paid any more */
  r.post("/:id/paid", async (req, res) => {
    const q = await quoteOf(req);
    const { how } = parseBody(z.object({ how: z.enum(["online", "warehouse", "cod", "transfer", ""]) }), req.body);
    if (how && !q.invoiceNumber) {
      const st = await settingsFor(uid(req));
      q.invoiceNumber = await nextNumber(uid(req), "INV", st.numberCode);
      q.invoicedAt = new Date();
    }
    q.paidHow = how;
    q.paidAt = how ? new Date() : null;
    q.status = how ? "paid" : q.invoiceNumber ? "invoiced" : "accepted";
    await q.save();
    if (how) await advanceStage(uid(req), { customerId: q.customerId, phone: q.customer?.phone }, "customer");
    res.json({ quote: publicQuote(q) });
  });

  /** same customer and parts, new number (a new quote for a returning buyer) */
  r.post("/:id/duplicate", async (req, res) => {
    const q: any = (await quoteOf(req)).toObject();
    const st = await settingsFor(uid(req));
    const copy = new Quote({
      ...q,
      _id: undefined,
      number: await nextNumber(uid(req), "QT", st.numberCode),
      invoiceNumber: "",
      status: "draft",
      sentAt: null,
      invoicedAt: null,
      paidAt: null,
      paidHow: "",
      createdAt: undefined,
      updatedAt: undefined,
    });
    await copy.save();
    res.status(201).json({ quote: publicQuote(copy) });
  });

  r.delete("/:id", async (req, res) => {
    const q = await quoteOf(req);
    if (q.invoiceNumber) throw new HttpError(400, "An invoiced quotation can't be deleted: cancel it instead");
    await q.deleteOne();
    res.json({ ok: true });
  });

  return r;
}
