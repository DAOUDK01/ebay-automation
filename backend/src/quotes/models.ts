/**
 * Quotations and tax invoices (PartsBazar360 / Black Line). A quote can become an invoice (same document, its
 * own INV number) and be marked paid. Company details for the documents live in QuoteSettings, per user.
 */
import { Schema, model, type Types } from "mongoose";

export const QUOTE_STATUSES = ["draft", "sent", "accepted", "invoiced", "paid", "cancelled"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const CURRENCIES = ["AED", "SAR", "QAR", "OMR", "KWD", "BHD", "USD", "EUR", "GBP"] as const;

// ---------------------------------------------------------------- company details for the documents

const quoteSettingsSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    brand: { type: String, default: "PartsBazar360" },
    tagline: { type: String, default: "Genuine parts, precisely matched." },
    legalName: { type: String, default: "BLACK LINE USED AUTO SPARE PARTS TR. L.L.C" },
    address: {
      type: String,
      default: "Plot No. 6532-2, Sajaa Scrap Market, Sajaa Industrial Area,\nOpp. Sajaa Police Station, Sharjah, United Arab Emirates",
    },
    phone: { type: String, default: "+971 56 497 4989" },
    email: { type: String, default: "info@blacklineautoparts.com" },
    website: { type: String, default: "partsbazar360.com" },
    trn: { type: String, default: "104067750000003" },
    /** a map link for "our warehouse" on pickup quotes */
    mapLink: { type: String, default: "" },
    bank: {
      bankName: { type: String, default: "" },
      accountName: { type: String, default: "BLACK LINE USED AUTO SPARE PARTS TR. L.L.C" },
      accountNumber: { type: String, default: "" },
      iban: { type: String, default: "" },
      swift: { type: String, default: "" },
      branch: { type: String, default: "" },
    },
    currency: { type: String, default: "AED" },
    vatRate: { type: Number, default: 5 },
    validityDays: { type: Number, default: 5 },
    /** short code in the numbers: QT-<code>-261216-01 ("" = none) */
    numberCode: { type: String, default: "" },
    terms: {
      type: String,
      default:
        "Prices are subject to stock availability at the time of order.\nPlease confirm your vehicle's make, model, year and VIN (chassis number) before payment.\nThe order is confirmed once payment is received (cash on delivery: on delivery; self pickup: at our warehouse).",
    },
    invoiceTerms: { type: String, default: "Please keep this invoice for any return or exchange." },
    guaranteeTitle: { type: String, default: "14-DAY FIT GUARANTEE" },
    guarantee: { type: String, default: "If it fits, it's yours. If it doesn't, return it within 14 days in the same condition for a refund or exchange." },
  },
  { timestamps: true },
);
export const QuoteSettings = model("QuoteSettings", quoteSettingsSchema);

// ---------------------------------------------------------------- numbering

const counterSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  key: { type: String, required: true },
  n: { type: Number, default: 0 },
});
counterSchema.index({ userId: 1, key: 1 }, { unique: true });
export const QuoteCounter = model("QuoteCounter", counterSchema);

/** QT-261216-01 / INV-ABC-261216-03: per user, per day, counting up */
export async function nextNumber(userId: Types.ObjectId | string, prefix: "QT" | "INV", code = "", at = new Date()) {
  const day = `${String(at.getFullYear()).slice(2)}${String(at.getMonth() + 1).padStart(2, "0")}${String(at.getDate()).padStart(2, "0")}`;
  const c = await QuoteCounter.findOneAndUpdate({ userId, key: `${prefix}-${day}` }, { $inc: { n: 1 } }, { upsert: true, returnDocument: "after" });
  const mid = code.trim() ? `${code.trim().toUpperCase()}-` : "";
  return `${prefix}-${mid}${day}-${String(c!.n).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- quotes

const itemSchema = new Schema(
  {
    description: { type: String, default: "" },
    partNumber: { type: String, default: "" },
    brand: { type: String, default: "" },
    /** New / Used */
    condition: { type: String, default: "" },
    /** Used Original, Used Aftermarket, New OEM, New Genuine, New Aftermarket */
    conditionType: { type: String, default: "" },
    warranty: { type: String, default: "" },
    qty: { type: Number, default: 1 },
    unitPrice: { type: Number, default: 0 },
    /** where it came from in Master Inventory (for reference only) */
    source: { type: String, default: "" },
  },
  { _id: false },
);

const quoteSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    number: { type: String, required: true },
    invoiceNumber: { type: String, default: "" },
    status: { type: String, enum: QUOTE_STATUSES, default: "draft" },
    customer: {
      name: { type: String, default: "" },
      phone: { type: String, default: "" },
      email: { type: String, default: "" },
      company: { type: String, default: "" },
      address: { type: String, default: "" },
      trn: { type: String, default: "" },
    },
    vehicle: {
      make: { type: String, default: "" },
      model: { type: String, default: "" },
      year: { type: String, default: "" },
      vin: { type: String, default: "" },
    },
    items: { type: [itemSchema], default: [] },
    currency: { type: String, default: "AED" },
    vatMode: { type: String, enum: ["add", "included", "none"], default: "add" },
    vatRate: { type: Number, default: 5 },
    discount: { type: Number, default: 0 },
    delivery: {
      /** ship to the buyer, or self pickup at our warehouse */
      method: { type: String, enum: ["ship", "pickup"], default: "ship" },
      /** null = ask the buyer for their location */
      cost: { type: Number, default: null },
      address: { type: String, default: "" },
    },
    payment: {
      /** link | cod (cash on delivery) | pickup (pay at our warehouse) | transfer */
      method: { type: String, enum: ["link", "cod", "pickup", "transfer"], default: "link" },
      link: { type: String, default: "" },
    },
    validityDays: { type: Number, default: 5 },
    notes: { type: String, default: "" },
    /** WhatsApp lead it was made from */
    leadId: { type: Schema.Types.ObjectId, ref: "Lead", default: null },
    /** saved customer it was made for (customers/models.ts) */
    customerId: { type: Schema.Types.ObjectId, ref: "Customer", default: null },
    createdBy: { type: String, default: "" },
    sentAt: { type: Date, default: null },
    invoicedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    /** online | warehouse | cod | transfer */
    paidHow: { type: String, default: "" },
    /** the total when last saved, for the list and search */
    total: { type: Number, default: 0 },
  },
  { timestamps: true },
);
quoteSchema.index({ userId: 1, createdAt: -1 });
quoteSchema.index({ userId: 1, number: 1 }, { unique: true });
export const Quote = model("Quote", quoteSchema);
