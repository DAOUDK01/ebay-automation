/**
 * Does our inventory have what the customer asked for? Part numbers are looked up exactly (Master Inventory
 * search). Described parts ("2015 Nissan Sunny gearbox") are matched in two steps: find listings and vendor rows
 * for that car whose title has the part's words, then let Claude judge which of them really are the part.
 */
import type { Types } from "mongoose";
import { ListingPart, VendorItem, Vendor } from "../master/models";
import { addMasterUsage } from "../master/models";
import { yearSpans } from "../master/fitmentCheck";
import { claudeConfig, researchDeps } from "../master/research";
import { searchParts } from "../master/search";
import { Store } from "../models/Store";
import type { Availability } from "./models";
import { budgetLeft } from "./extract";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "head lamp" also finds "headlamp" / "head-lamp" / "head lamps" */
const termRx = (t: string) => new RegExp(t.trim().split(/\s+/).map(esc).join("[\\s-]?") + "s?", "i");
const wordRx = (w: string) => new RegExp(`\\b${esc(w.trim())}`, "i");
/**
 * The model's main word: "Golf 7" -> "Golf", "Civic EX" -> "Civic", "F-150" -> "F-150", "Land Cruiser" -> "Land Cruiser".
 * Customers add generations and trims that listing titles don't have.
 */
export function modelWord(model: string): string {
  const words = String(model ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  // two-word model names stay whole
  if (words.length >= 2 && /^(land|range|grand|santa|town|model|mini|rav|cr|hr|x|e|c|s|g)$/i.test(words[0]) && !/^\d+$/.test(words[1])) return `${words[0]} ${words[1]}`;
  return words[0];
}

export interface Candidate {
  id: string;
  source: "ebay" | "vendor";
  title: string;
  /** our listing: quantity available; vendor row: quantity (null = "in stock" without a number) */
  quantity: number | null;
  inStock: boolean;
  price: number | null;
  currency: string;
  condition: string;
  url: string;
  where: string;
  /** vendor cost / lead time */
  cost: number | null;
  leadTimeDays: number | null;
  partNumbers: string[];
  /** how the fitment looks for the customer's car */
  fitment: string;
  yearOk: boolean | null;
}

export interface Request {
  make: string;
  model: string;
  year: string;
  partNumbers: string[];
  partDescription: string;
  searchTerms: string[];
}

const fitText = (compat: any[], make: string, model: string) => {
  const rows = (compat ?? []).filter((r) => (!make || wordRx(make).test(r.Make ?? "")) && (!model || wordRx(model).test(r.Model ?? "")));
  if (!rows.length) return "";
  const years = [...new Set(rows.map((r) => Number(r.Year)).filter(Boolean))].sort();
  return `${rows[0].Make} ${rows[0].Model} ${years.length ? `${years[0]}${years.length > 1 ? `-${years[years.length - 1]}` : ""}` : ""}`.trim();
};

/** Listings and vendor rows that may be the part. */
export async function findCandidates(userId: Types.ObjectId | string, req: Request): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (c: Candidate) => {
    if (seen.has(c.id) || out.length >= 30) return;
    seen.add(c.id);
    out.push(c);
  };
  const year = Number(req.year) || null;

  // 1. part numbers: exact (and interchange) matches
  for (const pn of req.partNumbers.slice(0, 5)) {
    const r = await searchParts(userId, pn, [req.year, req.make, req.model].filter(Boolean).join(" "));
    for (const l of r.listings.filter((x) => x.match === "exact" || x.match === "related")) {
      add({
        id: `L:${l.storeId}:${l.itemId}`, source: "ebay", title: l.title, quantity: l.quantity, inStock: (l.quantity ?? 0) > 0 && l.status === "active",
        price: l.price, currency: l.currency, condition: l.condition, url: l.url, where: l.storeName, cost: null, leadTimeDays: null,
        partNumbers: l.partNumbers, fitment: l.fits === true ? "fits this car (eBay fitment)" : l.fits === false ? "not listed for this car" : "", yearOk: l.fits ?? null,
      });
    }
    for (const v of r.vendorItems.filter((x) => x.match === "exact" || x.match === "related")) {
      add({
        id: `V:${v.id}`, source: "vendor", title: v.title || v.partNumber, quantity: v.quantity, inStock: (v.quantity ?? 0) > 0 || v.inStock === true,
        price: v.price, currency: "USD", condition: v.condition, url: "", where: v.vendorName, cost: v.cost, leadTimeDays: v.leadTimeDays,
        partNumbers: [v.partNumber, ...v.altPartNumbers], fitment: v.fitment.slice(0, 160), yearOk: null,
      });
    }
  }

  // 2. described parts: this car + the part's words in the title
  const terms = req.searchTerms.filter((t) => t.length >= 3).slice(0, 8);
  const model = modelWord(req.model);
  if (terms.length && (req.make || model)) {
    const stores = await Store.find({ userId }).select("_id name ebayUserId").lean();
    const storeName = new Map(stores.map((s) => [String(s._id), s.name || s.ebayUserId]));
    const car: Record<string, unknown>[] = [];
    const compat: Record<string, unknown> = {};
    if (req.make) compat.Make = { $regex: esc(req.make), $options: "i" };
    if (model) compat.Model = { $regex: esc(model), $options: "i" };
    car.push({ compat: { $elemMatch: compat } });
    car.push({ $and: [req.make, model].filter(Boolean).map((w) => ({ title: wordRx(w) })) });
    const listings = await ListingPart.find({
      storeId: { $in: stores.map((s) => s._id) },
      status: "active",
      $and: [{ $or: car }, { $or: terms.map((t) => ({ title: termRx(t) })) }],
    })
      .sort({ quantity: -1 })
      .limit(25)
      .lean();
    for (const l of listings as any[]) {
      const ft = fitText(l.compat, req.make, model);
      let yearOk: boolean | null = null;
      if (year) {
        const rows = (l.compat ?? []).filter((r: any) => (!req.make || wordRx(req.make).test(r.Make ?? "")) && (!model || wordRx(model).test(r.Model ?? "")));
        if (rows.length) yearOk = rows.some((r: any) => Number(r.Year) === year);
        else {
          const spans = yearSpans(l.title);
          if (spans.length) yearOk = spans.some(([a, b]) => year >= a && year <= b);
        }
      }
      add({
        id: `L:${l.storeId}:${l.itemId}`, source: "ebay", title: l.title, quantity: l.quantity, inStock: (l.quantity ?? 0) > 0,
        price: l.price, currency: l.currency, condition: l.condition, url: l.url, where: storeName.get(String(l.storeId)) ?? "", cost: null, leadTimeDays: null,
        partNumbers: l.partNumbersRaw?.length ? l.partNumbersRaw : l.partNumbers, fitment: ft, yearOk,
      });
    }
    const carText = [req.make, model].filter(Boolean);
    const items = await VendorItem.find({
      userId,
      $and: [
        { $or: [{ $and: carText.map((w) => ({ title: wordRx(w) })) }, { $and: carText.map((w) => ({ fitment: wordRx(w) })) }] },
        { $or: terms.map((t) => ({ title: termRx(t) })) },
      ],
    })
      .limit(15)
      .lean();
    const vendors = new Map((await Vendor.find({ userId }).select("_id name leadTimeDays").lean()).map((v) => [String(v._id), v]));
    for (const v of items as any[]) {
      const vendor = vendors.get(String(v.vendorId));
      let yearOk: boolean | null = null;
      if (year) {
        const spans = yearSpans(`${v.title} ${v.fitment}`);
        if (spans.length) yearOk = spans.some(([a, b]) => year >= a && year <= b);
      }
      add({
        id: `V:${v._id}`, source: "vendor", title: v.title || v.partNumber, quantity: v.quantity, inStock: (v.quantity ?? 0) > 0 || v.inStock === true,
        price: v.price, currency: "USD", condition: v.condition, url: "", where: vendor?.name ?? "", cost: v.cost, leadTimeDays: vendor?.leadTimeDays ?? null,
        partNumbers: [v.partNumber, ...(v.altPartNumbers ?? [])], fitment: String(v.fitment ?? "").slice(0, 160), yearOk,
      });
    }
  }
  return out;
}

export const MATCH_PROMPT = `You help an auto parts seller answer a WhatsApp customer. You get what the customer asked for (car + parts, maybe part numbers)
and candidate items from the seller's inventory (their eBay listings and their vendors' stock sheets).
For each candidate that really is a requested part for this car, return it with a confidence:
- high: same part (same part number, or clearly the same part + position/side) and it fits the car/year
- medium: probably right, but something is unclear (side, year range, trim, engine)
- low: related, but likely not exactly it
Leave out candidates that are a different part or for another car. Then write a 1-2 sentence summary for the seller's team:
what we have (where, quantity, price), what is missing, and what to ask the customer if something is unclear (side, year, VIN).`;

export const MATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    matches: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: { id: { type: "string" }, confidence: { type: "string", enum: ["high", "medium", "low"] }, reason: { type: "string" } },
        required: ["id", "confidence", "reason"],
      },
    },
  },
  required: ["summary", "matches"],
} as const;

export interface MatchResult {
  availability: Availability;
  summary: string;
  matches: (Candidate & { confidence: "high" | "medium" | "low"; reason: string })[];
  costUsd: number;
  error: string;
}

/** Green / yellow / blue / red from what matched (decided here, not by the model). */
export function availabilityOf(matches: MatchResult["matches"]): Availability {
  const sure = matches.filter((m) => m.confidence === "high");
  if (sure.some((m) => m.source === "ebay" && m.inStock)) return "in_stock";
  if (sure.some((m) => m.source === "vendor" && m.inStock)) return "vendor";
  if (matches.some((m) => m.inStock)) return "possible";
  return "not_found";
}

export async function matchInventory(userId: Types.ObjectId | string, req: Request, messages: string, useClaude = true): Promise<MatchResult> {
  // a described part can only be looked up for a known car
  const describedOnly = !req.partNumbers.length;
  if (describedOnly && !req.partDescription) return { availability: "unknown", summary: "", matches: [], costUsd: 0, error: "" };
  if (describedOnly && !req.make && !req.model) {
    return { availability: "unknown", summary: `Asked for ${req.partDescription}, but not for which car: ask the make, model and year (or the VIN).`, matches: [], costUsd: 0, error: "" };
  }
  const candidates = await findCandidates(userId, req);
  if (!candidates.length) {
    const what = req.partNumbers.length ? req.partNumbers.join(", ") : req.partDescription;
    const car = [req.year, req.make, req.model].filter(Boolean).join(" ");
    return { availability: "not_found", summary: `Nothing in our eBay listings or vendor sheets matches ${what}${car ? ` for a ${car}` : ""}.`, matches: [], costUsd: 0, error: "" };
  }
  // without Claude: exact part-number hits count as sure, the rest as possible
  const plain = (): MatchResult => {
    const matches = candidates.map((c) => ({ ...c, confidence: (req.partNumbers.length && c.partNumbers.length ? "high" : "low") as "high" | "low", reason: "" }));
    return { availability: availabilityOf(matches), summary: "", matches, costUsd: 0, error: "" };
  };
  if (!useClaude) return plain();
  if (!(await budgetLeft(userId))) return { ...plain(), error: "Claude budget used up this month: showing unchecked candidates" };
  try {
    const r = await researchDeps.ask<{ summary: string; matches: { id: string; confidence: "high" | "medium" | "low"; reason: string }[] }>({
      system: MATCH_PROMPT,
      payload: {
        request: { car: { make: req.make, model: req.model, year: req.year }, parts: req.partDescription, part_numbers: req.partNumbers, customer_messages: messages.slice(-1500) },
        candidates: candidates.map((c) => ({
          id: c.id, source: c.source === "ebay" ? "our eBay listing" : `vendor ${c.where}`, title: c.title, condition: c.condition,
          quantity: c.quantity, in_stock: c.inStock, price: c.price, part_numbers: c.partNumbers.slice(0, 6), fitment: c.fitment, fits_year: c.yearOk,
        })),
      },
      schema: MATCH_SCHEMA as any,
      ...claudeConfig(),
      maxTokens: 3000,
    });
    await addMasterUsage(userId, r.costUsd);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const order = { high: 0, medium: 1, low: 2 };
    const matches = (r.data.matches ?? [])
      .filter((m) => byId.has(m.id))
      .map((m) => ({ ...byId.get(m.id)!, confidence: m.confidence, reason: m.reason }))
      .sort((a, b) => order[a.confidence] - order[b.confidence] || Number(b.inStock) - Number(a.inStock));
    return { availability: availabilityOf(matches), summary: r.data.summary ?? "", matches, costUsd: r.costUsd, error: "" };
  } catch (e: any) {
    if (e?.costUsd) await addMasterUsage(userId, e.costUsd);
    return { ...plain(), error: `Claude couldn't check the matches: ${String(e?.message ?? e).slice(0, 150)}` };
  }
}
