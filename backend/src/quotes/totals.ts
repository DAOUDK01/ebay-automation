/** Quotation maths: VAT modes, discount, shipping, totals, and the total in words. Pure functions (tested). */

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
