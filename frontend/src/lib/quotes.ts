/** Quotations: types, live totals (same maths as backend/src/quotes/totals.ts), and the WhatsApp texts. */

export type QuoteStatus = "draft" | "sent" | "accepted" | "invoiced" | "paid" | "cancelled";
export const QUOTE_STATUSES: { key: QuoteStatus; label: string; color: "gray" | "blue" | "indigo" | "yellow" | "green" | "red" }[] = [
  { key: "draft", label: "Draft", color: "gray" },
  { key: "sent", label: "Sent", color: "blue" },
  { key: "accepted", label: "Accepted", color: "indigo" },
  { key: "invoiced", label: "Invoiced", color: "yellow" },
  { key: "paid", label: "Paid", color: "green" },
  { key: "cancelled", label: "Cancelled", color: "red" },
];
export const statusOf = (s: string) => QUOTE_STATUSES.find((x) => x.key === s) ?? QUOTE_STATUSES[0];

export const CONDITIONS = ["New", "Used", "Refurbished"];
export const CONDITION_TYPES: Record<string, string[]> = {
  New: ["New Genuine", "New OEM", "New Aftermarket"],
  Used: ["Used Original", "Used Aftermarket"],
  Refurbished: ["Refurbished Original", "Refurbished Aftermarket"],
};
export const WARRANTIES = ["", "No warranty", "14-day fit guarantee", "1 month", "3 months", "6 months", "1 year"];
export const PAID_HOW: Record<string, string> = { online: "Paid online", warehouse: "Paid at our warehouse", cod: "Cash on delivery", transfer: "Bank transfer" };

export interface QuoteItem {
  description: string;
  partNumber: string;
  brand: string;
  condition: string;
  conditionType: string;
  warranty: string;
  qty: number;
  unitPrice: number;
  source: string;
}

export interface Quote {
  id: string;
  number: string;
  invoiceNumber: string;
  status: QuoteStatus;
  customer: { name: string; phone: string; email: string; company: string; address: string; trn: string };
  vehicle: { make: string; model: string; year: string; vin: string };
  items: QuoteItem[];
  currency: string;
  vatMode: VatMode;
  vatRate: number;
  discount: number;
  delivery: { method: "ship" | "pickup"; cost: number | null; address: string };
  payment: { method: "link" | "cod" | "pickup" | "transfer"; link: string };
  validityDays: number;
  notes: string;
  leadId: string | null;
  createdBy: string;
  sentAt: string | null;
  invoicedAt: string | null;
  paidAt: string | null;
  paidHow: string;
  createdAt: string;
  updatedAt: string;
  totals: Totals & { inWords: string };
}

export interface QuoteRow {
  id: string;
  number: string;
  invoiceNumber: string;
  status: QuoteStatus;
  customer: Quote["customer"];
  vehicle: Quote["vehicle"];
  itemCount: number;
  firstItem: string;
  currency: string;
  total: number;
  createdAt: string;
  createdBy: string;
}

export interface QuoteSettings {
  brand: string;
  tagline: string;
  legalName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  trn: string;
  mapLink: string;
  bank: { bankName: string; accountName: string; accountNumber: string; iban: string; swift: string; branch: string };
  currency: string;
  vatRate: number;
  validityDays: number;
  numberCode: string;
  terms: string;
  invoiceTerms: string;
  guaranteeTitle: string;
  guarantee: string;
}

export const emptyItem = (): QuoteItem => ({ description: "", partNumber: "", brand: "", condition: "", conditionType: "", warranty: "", qty: 1, unitPrice: 0, source: "" });

export const fmt = (n: number, cur: string) => {
  const dp = ["OMR", "KWD", "BHD"].includes(cur) ? 3 : 2;
  return `${cur} ${n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
};

export const vehicleText = (v: Quote["vehicle"]) => [v.year, v.make, v.model].filter(Boolean).join(" ");

/** valid until: N working days (Mon–Fri) after the date */
export function validUntil(from: string | Date, days: number) {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d;
}
export const docDate = (d: string | Date | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "";

/** the totals for a draft that isn't saved yet */
export function liveTotals(q: Pick<Quote, "items" | "vatMode" | "vatRate" | "discount" | "delivery" | "currency">) {
  const t = computeTotals(q.items, { vatMode: q.vatMode, vatRate: q.vatRate, discount: q.discount, shipping: q.delivery.method === "ship" ? q.delivery.cost : 0 });
  return { ...t, inWords: amountInWords(t.total, q.currency) };
}

// ---------------------------------------------------------------- WhatsApp texts

export function quoteMessage(q: Quote, s: QuoteSettings) {
  const t = liveTotals(q);
  const lines = q.items.map((it, i) => {
    const bits = [it.partNumber && `Part no. ${it.partNumber}`, it.brand, it.conditionType || it.condition, it.warranty && it.warranty !== "No warranty" && `Warranty: ${it.warranty}`].filter(Boolean);
    return `${i + 1}. *${it.description || "Part"}*${it.qty > 1 ? ` x${it.qty}` : ""}\n   ${bits.join(" · ")}${bits.length ? "\n   " : ""}${fmt(t.lines[i]?.gross ?? 0, q.currency)}`;
  });
  const veh = vehicleText(q.vehicle);
  const vat = q.vatMode === "none" ? "" : ` (incl. ${q.vatRate}% VAT)`;
  const delivery =
    q.delivery.method === "pickup"
      ? `Self pickup from our warehouse${s.mapLink ? `: ${s.mapLink}` : ""}`
      : q.delivery.cost === null
        ? "Delivery: please share your location for the delivery charge"
        : `Delivery: ${q.delivery.cost ? fmt(q.delivery.cost, q.currency) : "free"}`;
  const pay =
    q.payment.method === "link"
      ? q.payment.link
        ? `Pay online: ${q.payment.link}`
        : "We will send you a payment link"
      : q.payment.method === "cod"
        ? "Payment: cash on delivery"
        : q.payment.method === "pickup"
          ? "Payment: at pickup"
          : "Payment: bank transfer (details on the quotation)";
  return [
    `Hello${q.customer.name ? ` ${q.customer.name}` : ""}, thank you for contacting ${s.brand}.`,
    "",
    `*Quotation ${q.number}*${veh ? ` for your ${veh}` : ""}:`,
    "",
    ...lines,
    "",
    delivery,
    `*Total: ${fmt(t.total, q.currency)}*${vat}`,
    pay,
    "",
    `This price is valid for ${q.validityDays} working days. Please confirm your VIN (chassis number) so we can double-check the fit.`,
    `${s.brand} · ${s.phone}`,
  ].join("\n");
}

export const thankYouMessage = (q: Quote, s: QuoteSettings) =>
  `Thank you for your order${q.customer.name ? `, ${q.customer.name}` : ""}! Your payment for ${q.invoiceNumber || q.number} (${fmt(liveTotals(q).total, q.currency)}) is received. ${q.delivery.method === "pickup" ? "Your part is ready for pickup at our warehouse." : "We will let you know when your part is on the way."}\n\n${s.brand} · ${s.phone}`;

export const followUpMessage = (q: Quote, s: QuoteSettings) =>
  `Hello${q.customer.name ? ` ${q.customer.name}` : ""}, just checking in on quotation ${q.number}${q.items[0]?.description ? ` for the ${q.items[0].description}` : ""}. The part is still available and the price is held for you. Shall we go ahead?\n\n${s.brand} · ${s.phone}`;

/** wa.me link for a phone number (digits only); "" when there's no number */
export const waLink = (phone: string, text: string) => {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.length >= 8 ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : "";
};


export type VatMode = "add" | "included" | "none";

export interface LineIn {
  qty: number;
  unitPrice: number;
}

export interface Totals {
  lines: { net: number; vat: number; gross: number }[];
  itemsNet: number;
  discountNet: number;
  shippingNet: number;
  taxable: number;
  vat: number;
  total: number;
  vatRate: number;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Amounts are typed the way the VAT mode says: "add" = without VAT (5% goes on top), "included" = already with
 * VAT, "none" = no VAT (export). Discount and shipping follow the same mode; shipping is taxed like the parts.
 */
export function computeTotals(lines: LineIn[], o: { vatMode: VatMode; vatRate: number; discount?: number; shipping?: number | null }): Totals {
  const rate = o.vatMode === "none" ? 0 : Math.max(0, o.vatRate) / 100;
  const net = (entered: number) => (o.vatMode === "included" ? entered / (1 + rate) : entered);
  const outLines = lines.map((l) => {
    const entered = Math.max(0, l.qty) * Math.max(0, l.unitPrice);
    const n = net(entered);
    return { net: r2(n), vat: r2(n * rate), gross: r2(n * (1 + rate)) };
  });
  const itemsNet = lines.reduce((a, l) => a + net(Math.max(0, l.qty) * Math.max(0, l.unitPrice)), 0);
  const discountNet = Math.min(itemsNet, net(Math.max(0, o.discount ?? 0)));
  const shippingNet = net(Math.max(0, o.shipping ?? 0));
  const taxable = itemsNet - discountNet + shippingNet;
  const vat = taxable * rate;
  return {
    lines: outLines,
    itemsNet: r2(itemsNet),
    discountNet: r2(discountNet),
    shippingNet: r2(shippingNet),
    taxable: r2(taxable),
    vat: r2(vat),
    total: r2(taxable + vat),
    vatRate: rate * 100,
  };
}

// ---------------------------------------------------------------- total in words

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function under1000(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} hundred`);
  if (rest) {
    if (rest < 20) parts.push(ONES[rest]);
    else parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : ""));
  }
  return parts.join(" ");
}

export function numberToWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return "zero";
  const scales = ["", "thousand", "million", "billion"];
  const out: string[] = [];
  for (let i = 0; n > 0 && i < scales.length; i++) {
    const chunk = n % 1000;
    if (chunk) out.unshift(`${under1000(chunk)}${scales[i] ? ` ${scales[i]}` : ""}`);
    n = Math.floor(n / 1000);
  }
  return out.join(" ");
}

/** main unit / sub unit per currency (plural forms) */
const CURRENCY_WORDS: Record<string, [string, string]> = {
  AED: ["UAE Dirhams", "Fils"],
  SAR: ["Saudi Riyals", "Halalas"],
  QAR: ["Qatari Riyals", "Dirhams"],
  OMR: ["Omani Rials", "Baisa"],
  KWD: ["Kuwaiti Dinars", "Fils"],
  BHD: ["Bahraini Dinars", "Fils"],
  USD: ["US Dollars", "Cents"],
  EUR: ["Euros", "Cents"],
  GBP: ["Pounds Sterling", "Pence"],
};
/** OMR, KWD, BHD have 1000 sub units; the rest 100 */
const SUB_UNITS: Record<string, number> = { OMR: 1000, KWD: 1000, BHD: 1000 };

/** "One Thousand Fifty UAE Dirhams Only", "Twelve UAE Dirhams and Fifty Fils Only" */
export function amountInWords(amount: number, currency: string): string {
  const cur = String(currency || "").toUpperCase();
  const [main, sub] = CURRENCY_WORDS[cur] ?? [cur, "Cents"];
  const subUnits = SUB_UNITS[cur] ?? 100;
  const whole = Math.floor(amount + 1e-9);
  const frac = Math.round((amount - whole) * subUnits);
  const cap = (s: string) => s.replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  let s = `${cap(numberToWords(whole))} ${main}`;
  if (frac > 0) s += ` and ${cap(numberToWords(frac))} ${sub}`;
  return `${s} Only`;
}
