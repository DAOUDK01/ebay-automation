/**
 * Does our inventory have what the customer asked for? Part numbers are looked up exactly (Master Inventory
 * search). Described parts ("2015 Nissan Sunny gearbox") are matched in two steps: find listings and vendor rows
 * for that car whose title has the part's words, then let Claude judge which of them really are the part.
 */
import type { Types } from "mongoose";
import { ListingPart, VendorItem, Vendor } from "../master/models";
import { addMasterUsage } from "../master/models";
import { yearSpans } from "../master/fitmentCheck";
import { positionConflict, positionLabel, positionsOf } from "../master/position";
import { carNames, rowName, type CarName } from "../master/vehicles";
import { claudeConfig, researchDeps } from "../master/research";
import { searchParts, vendorRowInStock } from "../master/search";
import { suppliersFor, supplierLabel } from "../master/suppliers";
import { modelWord, partRegex } from "../master/synonyms";
import { Store } from "../models/Store";
import type { Availability } from "./models";
import { budgetLeft } from "./extract";

export { modelWord };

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
  /** where the part goes ("front left") */
  position: string;
  /** the customer asked for another side / position: not the part */
  positionConflict: string;
}

export interface Request {
  make: string;
  model: string;
  year: string;
  partNumbers: string[];
  partDescription: string;
  searchTerms: string[];
}

/** the rows of a listing's eBay table for the car (own name first, then its other names) and how they read */
const carRows = (compat: any[], names: CarName[]) => {
  const all = (compat ?? []).map((r) => ({ r, n: rowName(names, r) })).filter((x) => x.n) as { r: any; n: CarName }[];
  const own = all.filter((x) => !x.n.ref);
  const rows = own.length ? own : all;
  if (!rows.length) return { rows: [] as any[], text: "", note: "" };
  const years = [...new Set(rows.map((x) => Number(x.r.Year)).filter(Boolean))].sort();
  const first = rows[0];
  const text = `${first.r.Make} ${first.r.Model} ${years.length ? `${years[0]}${years.length > 1 ? `-${years[years.length - 1]}` : ""}` : ""}`.trim();
  return { rows: rows.map((x) => x.r), text, note: own.length ? "" : first.n.ref?.note ?? "" };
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
  // the side / position the customer asked for ("left headlight", "صدام امامي")
  const want = positionsOf([req.partDescription, ...req.searchTerms].join(" "));
  const pos = (text: string) => {
    const have = positionsOf(text);
    return { position: positionLabel(have), positionConflict: want.size ? positionConflict(want, have) : "" };
  };

  // 1. part numbers: exact (and interchange) matches
  for (const pn of req.partNumbers.slice(0, 5)) {
    const r = await searchParts(userId, pn, [req.year, req.make, req.model].filter(Boolean).join(" "));
    for (const l of r.listings.filter((x) => x.match === "exact" || x.match === "related")) {
      add({
        id: `L:${l.storeId}:${l.itemId}`, source: "ebay", title: l.title, quantity: l.quantity, inStock: (l.quantity ?? 0) > 0 && l.status === "active",
        price: l.price, currency: l.currency, condition: l.condition, url: l.url, where: l.storeName, cost: null, leadTimeDays: null,
        partNumbers: l.partNumbers,
        fitment: l.fits === true ? (l.fitNote ? `probably fits: ${l.fitNote}` : "fits this car (eBay fitment)") : l.fits === false ? "not listed for this car" : "",
        yearOk: l.fits ?? null, position: l.position, positionConflict: l.positionConflict,
      });
    }
    for (const v of r.vendorItems.filter((x) => x.match === "exact" || x.match === "related")) {
      add({
        id: `V:${v.id}`, source: "vendor", title: v.title || v.partNumber, quantity: v.quantity, inStock: v.inStock === true,
        price: v.price, currency: "USD", condition: v.condition, url: "", where: supplierLabel(v.vendorName, v.supplier), cost: v.cost, leadTimeDays: v.leadTimeDays,
        partNumbers: [v.partNumber, ...v.altPartNumbers], fitment: v.fitment.slice(0, 160), yearOk: null, position: v.position, positionConflict: v.positionConflict,
      });
    }
  }

  // 2. described parts: this car (under any of its names: GCC "Sunny" = US "Versa") + the part's words in the title
  const terms = req.searchTerms.filter((t) => t.length >= 3).slice(0, 8);
  const names = carNames(req.make, req.model, year);
  const partRx = partRegex(terms);
  if (partRx && names.length && (req.make || req.model)) {
    const stores = await Store.find({ userId }).select("_id name ebayUserId").lean();
    const storeName = new Map(stores.map((s) => [String(s._id), s.name || s.ebayUserId]));
    const inTable = names.map((n) => ({ compat: { $elemMatch: { Make: n.makeRx, ...(n.modelField ? { Model: n.modelField } : {}) } } }));
    const inTitle = names.map((n) => ({ $and: [...(req.make || n.ref ? [{ title: n.makeRx }] : []), ...(n.modelText ? [{ title: n.modelText }] : [])] }));
    const listings = await ListingPart.find({
      storeId: { $in: stores.map((s) => s._id) },
      status: "active",
      $and: [{ $or: [...inTable, ...inTitle] }, { title: partRx }],
    })
      .sort({ quantity: -1 })
      .limit(25)
      .lean();
    for (const l of listings as any[]) {
      const cr = carRows(l.compat, names);
      let yearOk: boolean | null = null;
      if (year) {
        if (cr.rows.length) yearOk = cr.rows.some((r: any) => Number(r.Year) === year);
        else {
          const spans = yearSpans(l.title);
          if (spans.length) yearOk = spans.some(([a, b]) => year >= a && year <= b);
        }
      }
      add({
        id: `L:${l.storeId}:${l.itemId}`, source: "ebay", title: l.title, quantity: l.quantity, inStock: (l.quantity ?? 0) > 0,
        price: l.price, currency: l.currency, condition: l.condition, url: l.url, where: storeName.get(String(l.storeId)) ?? "", cost: null, leadTimeDays: null,
        partNumbers: l.partNumbersRaw?.length ? l.partNumbersRaw : l.partNumbers,
        fitment: cr.note ? `${cr.text} (${cr.note})` : cr.text, yearOk, ...pos(`${l.title} ${l.placement ?? ""}`),
      });
    }
    const carText = (field: "title" | "fitment") =>
      names.map((n) => ({ $and: [...(req.make || n.ref ? [{ [field]: n.makeRx }] : []), ...(n.modelText ? [{ [field]: n.modelText }] : [])] }));
    const items = await VendorItem.find({ userId, $and: [{ $or: [...carText("title"), ...carText("fitment")] }, { title: partRx }] })
      .limit(15)
      .lean();
    const vendors = new Map((await Vendor.find({ userId }).select("_id name leadTimeDays noQuantityMeans").lean()).map((v) => [String(v._id), v]));
    const sups = await suppliersFor(items as any[]);
    for (const v of items as any[]) {
      const vendor = vendors.get(String(v.vendorId));
      const sup = v.sheetId ? sups.get(String(v.sheetId)) : undefined;
      const text = `${v.title} ${v.fitment ?? ""}`;
      let yearOk: boolean | null = null;
      if (year) {
        const spans = yearSpans(text);
        if (spans.length) yearOk = spans.some(([a, b]) => year >= a && year <= b);
      }
      const own = names.some((n) => !n.ref && n.makeRx.test(text) && (!n.modelText || n.modelText.test(text)));
      const other = own ? undefined : names.find((n) => n.ref && n.makeRx.test(text) && (!n.modelText || n.modelText.test(text)));
      const fit = String(v.fitment ?? "").slice(0, 160);
      add({
        id: `V:${v._id}`, source: "vendor", title: v.title || v.partNumber, quantity: v.quantity, inStock: vendorRowInStock(v, vendor?.noQuantityMeans),
        price: v.price, currency: "USD", condition: v.condition, url: "", where: supplierLabel(vendor?.name ?? "", sup?.supplier ?? ""),
        cost: v.cost, leadTimeDays: sup?.leadTimeDays ?? vendor?.leadTimeDays ?? null,
        partNumbers: [v.partNumber, ...(v.altPartNumbers ?? [])], fitment: other?.ref ? `${fit} (${other.ref.note})` : fit, yearOk, ...pos(v.title ?? ""),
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
A candidate's fitment may name the car under another name (a GCC car listed under its US name, e.g. Sunny = Versa): that can
still be the part, but never higher than medium. A candidate with position_conflict (customer asked for the left, it is the right)
is not the part: leave it out, or at most low.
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
  // "low" = the AI thinks it's likely not the part: not enough for a blue lead
  if (matches.some((m) => m.inStock && m.confidence !== "low")) return "possible";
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
    const matches = candidates.map((c) => ({
      ...c,
      confidence: (req.partNumbers.length && c.partNumbers.length && !c.positionConflict ? "high" : "low") as "high" | "low",
      reason: c.positionConflict ? `Wrong side: ${c.positionConflict}` : "",
    }));
    return { availability: availabilityOf(matches), summary: "", matches, costUsd: 0, error: "" };
  };
  if (!useClaude) return plain();
  if (!(await budgetLeft(userId))) return { ...plain(), error: "Claude budget used up this month: showing unchecked candidates" };
  const ai = await claudeConfig(userId);
  try {
    const r = await researchDeps.ask<{ summary: string; matches: { id: string; confidence: "high" | "medium" | "low"; reason: string }[] }>({
      system: MATCH_PROMPT,
      payload: {
        request: { car: { make: req.make, model: req.model, year: req.year }, parts: req.partDescription, part_numbers: req.partNumbers, customer_messages: messages.slice(-1500) },
        candidates: candidates.map((c) => ({
          id: c.id, source: c.source === "ebay" ? "our eBay listing" : `vendor ${c.where}`, title: c.title, condition: c.condition,
          quantity: c.quantity, in_stock: c.inStock, price: c.price, part_numbers: c.partNumbers.slice(0, 6), fitment: c.fitment, fits_year: c.yearOk,
          position: c.position, position_conflict: c.positionConflict,
        })),
      },
      schema: MATCH_SCHEMA as any,
      ...ai,
      maxTokens: 3000,
    });
    await addMasterUsage(userId, r.costUsd, r.model ?? ai.model);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const order = { high: 0, medium: 1, low: 2 };
    const matches = (r.data.matches ?? [])
      .filter((m) => byId.has(m.id))
      .map((m) => {
        const c = byId.get(m.id)!;
        // a wrong side is never the part, whatever the model says
        if (c.positionConflict) return { ...c, confidence: "low" as const, reason: `Wrong side: ${c.positionConflict}. ${m.reason}` };
        return { ...c, confidence: m.confidence, reason: m.reason };
      })
      .sort((a, b) => order[a.confidence] - order[b.confidence] || Number(b.inStock) - Number(a.inStock));
    return { availability: availabilityOf(matches), summary: r.data.summary ?? "", matches, costUsd: r.costUsd, error: "" };
  } catch (e: any) {
    if (e?.costUsd) await addMasterUsage(userId, e.costUsd, e.model ?? ai.model);
    return { ...plain(), error: `Claude couldn't check the matches: ${String(e?.message ?? e).slice(0, 150)}` };
  }
}
