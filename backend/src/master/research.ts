/**
 * "Research this part" for numbers our own data can't answer: other eBay listings of the same part number
 * (their compatibility tables and specifics, via the existing fitment research) + Claude, which names the part,
 * lists interchange numbers and summarises fitment - always saying where each fact comes from.
 * Cached per user and part number; interchange numbers found here widen later searches.
 */
import type { Types } from "mongoose";
import { env } from "../config/env";
import { askJson } from "../lib/claude";
import { WatiSettings } from "../leads/models";
import { workModel } from "../lib/models";
import { RestClient } from "../lib/ebay/rest";
import { clientsFor } from "../lib/ebay/sell";
import type { EbayItem } from "../lib/ebay/types";
import { gatherFitmentEvidence, type FitmentDeps } from "../lib/fitment";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../models/Store";
import { addMasterUsage, ListingPart, masterSpend, PartResearch, VendorItem } from "./models";
import { normPn } from "./partNumbers";

export const RESEARCH_MAX_AGE_DAYS = 30;

export interface ResearchAnswer {
  part_name: string;
  part_type: string;
  brand: string;
  origin: "oem" | "aftermarket" | "unknown";
  interchange_numbers: { number: string; brand: string; source: "ebay_listings" | "our_data" | "knowledge"; confidence: "low" | "medium" | "high" }[];
  fitment: { years: string; make: string; model: string; notes: string; source: "ebay_listings" | "our_data" | "knowledge"; confidence: "low" | "medium" | "high" }[];
  customer_answer: string;
  caution: string;
  confidence: "low" | "medium" | "high";
}

const CONF = { type: "string", enum: ["low", "medium", "high"] } as const;
const SOURCE = { type: "string", enum: ["ebay_listings", "our_data", "knowledge"] } as const;
export const RESEARCH_SCHEMA = {
  type: "object",
  properties: {
    part_name: { type: "string" },
    part_type: { type: "string" },
    brand: { type: "string" },
    origin: { type: "string", enum: ["oem", "aftermarket", "unknown"] },
    interchange_numbers: {
      type: "array",
      items: {
        type: "object",
        properties: { number: { type: "string" }, brand: { type: "string" }, source: SOURCE, confidence: CONF },
        required: ["number", "brand", "source", "confidence"],
        additionalProperties: false,
      },
    },
    fitment: {
      type: "array",
      items: {
        type: "object",
        properties: { years: { type: "string" }, make: { type: "string" }, model: { type: "string" }, notes: { type: "string" }, source: SOURCE, confidence: CONF },
        required: ["years", "make", "model", "notes", "source", "confidence"],
        additionalProperties: false,
      },
    },
    customer_answer: { type: "string" },
    caution: { type: "string" },
    confidence: CONF,
  },
  required: ["part_name", "part_type", "brand", "origin", "interchange_numbers", "fitment", "customer_answer", "caution", "confidence"],
  additionalProperties: false,
} as const;

export const RESEARCH_PROMPT = `You help the staff of an eBay auto parts seller answer customers who ask about a part number:
what the part is, which other numbers it interchanges with, and which vehicles it fits.

You get the part number plus evidence: the seller's own listings and vendor rows for it, and other eBay sellers'
listings of the same number with the vehicles their eBay compatibility tables list (with how many listings agree).

Rules:
- Evidence first. Fitment from the other listings' compatibility tables has source "ebay_listings"; from the
  seller's own listings or vendor rows "our_data". Anything else you add from your own knowledge of the part number
  is source "knowledge" - add it only when you are confident, and never with confidence "high".
- Group fitment into year ranges per make/model (e.g. years "2016-2018"); put trims/engines/positions in notes.
- When the reference listings disagree, or there are only one or two, say so in caution and lower the confidence.
- Interchange numbers: only real part numbers for the same part (superseded, OEM <-> aftermarket cross references).
  Never invent numbers.
- customer_answer: 2-4 plain sentences the staff can send to a customer, without promising stock or prices and
  telling them to confirm with their VIN when fitment depends on trim or production date.
- Unknown part number and no evidence: say so plainly, leave lists empty, confidence "low".`;

/** Swappable in tests. */
export const researchDeps = {
  ask: askJson as typeof askJson,
  /** a connected account whose eBay token can read other sellers' listings (null = none: Claude only) */
  ebayFor: async (userId: Types.ObjectId | string): Promise<{ store: StoreDocument; fit: FitmentDeps } | null> => {
    const store = (await Store.findOne({ userId, "auth.rejectedAt": { $in: [null, undefined] } }).sort({ createdAt: 1 })) as StoreDocument | null;
    if (!store) return null;
    const rest = new RestClient(store.marketplaceId);
    const trading = clientsFor(store).trading;
    return {
      store,
      fit: { searchByPartNumber: rest.searchByPartNumber.bind(rest), getItemCompatibility: trading.getItemCompatibility.bind(trading) },
    };
  },
};

/** Leads, imports, part research, column mapping and the team summary: the model chosen under Leads > Settings. */
export async function claudeConfig(userId: Types.ObjectId | string) {
  const st = await WatiSettings.findOne({ userId }).select("aiModel").lean();
  return { ...workModel(st?.aiModel), effort: "low" as const };
}

export async function assertBudget(userId: Types.ObjectId | string) {
  const spent = await masterSpend(userId);
  if (spent >= env.masterClaudeBudgetUsd) {
    throw Object.assign(new Error(`This month's Claude budget for Master Inventory ($${env.masterClaudeBudgetUsd}) is used up`), { status: 402 });
  }
}

/**
 * Which interchange numbers search may treat as the same part: ones seen on eBay listings or in our own data,
 * not low confidence. Numbers only from Claude's knowledge (or low confidence) stay "unverified" - shown, never
 * counted as the part. Works on old cached research too (it reads the answer, not the stored list).
 */
export function splitInterchange(result: Pick<ResearchAnswer, "interchange_numbers"> | null | undefined, norm: string, legacy: string[] = []) {
  const trusted = new Set<string>();
  const unverified = new Set<string>();
  const list = result?.interchange_numbers;
  if (!Array.isArray(list)) {
    for (const n of legacy) if (n.length >= 5 && n !== norm) unverified.add(n);
  } else {
    for (const i of list) {
      const n = normPn(i?.number ?? "");
      if (n.length < 5 || n === norm) continue;
      if (i.source !== "knowledge" && i.confidence !== "low") trusted.add(n);
      else unverified.add(n);
    }
  }
  for (const n of trusted) unverified.delete(n);
  return { trusted: [...trusted], unverified: [...unverified] };
}

export async function researchPart(userId: Types.ObjectId | string, partNumber: string, force = false) {
  const norm = normPn(partNumber);
  if (norm.length < 4) throw Object.assign(new Error("Enter a part number (at least 4 letters/digits)"), { status: 400 });
  const cached = await PartResearch.findOne({ userId, norm }).lean();
  if (cached && !force && !cached.error && Date.now() - new Date(cached.updatedAt as any).getTime() < RESEARCH_MAX_AGE_DAYS * 86400_000) return cached;
  await assertBudget(userId);

  // other eBay listings of this number: their compatibility tables and specifics
  const ebay = await researchDeps.ebayFor(userId);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.modules.compatibility.maxReferenceListings = 8;
  const probe = { itemId: "", title: partNumber, itemSpecifics: { "Manufacturer Part Number": [partNumber] } } as unknown as EbayItem;
  const notes: string[] = [];
  const evidence = ebay
    ? await gatherFitmentEvidence(probe, ebay.fit, settings, (m) => notes.push(m))
    : { partNumbers: [partNumber], references: [], rows: [], summary: [], specifics: [] };

  const stores = (await Store.find({ userId }).select("_id").lean()).map((s) => s._id);
  const [ours, vendorRows] = await Promise.all([
    ListingPart.find({ storeId: { $in: stores }, $or: [{ partNumbers: norm }, { skuNorm: norm }] }).select("title condition brand partNumbersRaw compat").limit(8).lean(),
    VendorItem.find({ userId, partNumbers: norm }).select("partNumber altPartNumbers title brand condition fitment").limit(8).lean(),
  ]);
  const payload = {
    part_number: partNumber,
    our_listings: ours.map((l: any) => ({
      title: l.title, condition: l.condition, brand: l.brand, part_numbers: l.partNumbersRaw,
      vehicles: Array.from(new Set((l.compat ?? []).map((r: any) => `${r.Year} ${r.Make} ${r.Model}`))).slice(0, 80),
    })),
    vendor_rows: vendorRows.map((v: any) => ({ part_number: v.partNumber, other_numbers: v.altPartNumbers, title: v.title, brand: v.brand, condition: v.condition, fitment_text: v.fitment })),
    other_ebay_listings: evidence.references.map((r) => ({ title: r.title, vehicles_in_table: r.rowCount })),
    vehicles_from_other_listings: evidence.summary,
    specifics_from_other_listings: evidence.specifics.slice(0, 25),
    ...(ebay ? {} : { note: "No eBay account is connected, so no other listings could be read." }),
  };

  let costUsd = 0;
  const ai = await claudeConfig(userId);
  try {
    const r = await researchDeps.ask<ResearchAnswer>({ system: RESEARCH_PROMPT, payload, schema: RESEARCH_SCHEMA as any, ...ai, maxTokens: 6000 });
    costUsd = r.costUsd;
    await addMasterUsage(userId, costUsd, r.model ?? ai.model);
    const { trusted: interchange, unverified: interchangeUnverified } = splitInterchange(r.data, norm);
    return await PartResearch.findOneAndUpdate(
      { userId, norm },
      {
        $set: {
          partNumber, result: r.data, interchange, interchangeUnverified, costUsd, error: "",
          references: evidence.references.map((x) => ({ itemId: x.itemId, title: x.title, url: x.url, rowCount: x.rowCount })),
          vehicles: evidence.rows.slice(0, 1500).map((x) => ({ row: x.row, support: x.support })),
        },
      },
      { upsert: true, returnDocument: "after" },
    ).lean();
  } catch (e: any) {
    if (e?.costUsd) await addMasterUsage(userId, e.costUsd, e.model ?? ai.model);
    throw e;
  }
}

// ---------------------------------------------------------------- column mapping help

export const MAPPING_PROMPT = `You map the columns of an auto parts vendor's stock sheet to inventory fields.
Fields: partNumber (the main part number - required), altPartNumbers (interchange / OEM / superseded / cross-reference
numbers, may be several columns), title (part description), brand (part manufacturer, not the vehicle make),
condition, quantity (stock on hand / availability), cost (what we pay), price (retail / list), location (warehouse/bin),
fitment (vehicle application text - may be several columns, e.g. Year, Make, Model), vendorSku (the vendor's own item
code), notes. Answer with the exact header names given, "" (or []) when no column fits. Use each column once.
Look at the sample values, not just the headers: the part number column holds part-number-like codes.`;

const one = { type: "string" } as const;
const many = { type: "array", items: { type: "string" } } as const;
export const MAPPING_SCHEMA = {
  type: "object",
  properties: {
    partNumber: one, altPartNumbers: many, title: one, brand: one, condition: one, quantity: one, cost: one, price: one,
    location: one, fitment: many, vendorSku: one, notes: many, explanation: { type: "string" },
  },
  required: ["partNumber", "altPartNumbers", "title", "brand", "condition", "quantity", "cost", "price", "location", "fitment", "vendorSku", "notes", "explanation"],
  additionalProperties: false,
} as const;

/** Claude's column mapping (header names -> indexes). */
export async function suggestMappingWithClaude(userId: Types.ObjectId | string, headers: string[], sample: string[][]) {
  await assertBudget(userId);
  const payload = { headers, sample_rows: sample.slice(0, 15).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").slice(0, 80)]))) };
  const ai = await claudeConfig(userId);
  try {
    const r = await researchDeps.ask<Record<string, string | string[]>>({ system: MAPPING_PROMPT, payload, schema: MAPPING_SCHEMA as any, ...ai, maxTokens: 3000 });
    await addMasterUsage(userId, r.costUsd, r.model ?? ai.model);
    const idx = (h: string) => headers.indexOf(h);
    const mapping: Record<string, number | number[]> = {};
    for (const [field, v] of Object.entries(r.data)) {
      if (field === "explanation") continue;
      const list = (Array.isArray(v) ? v : v ? [v] : []).map(idx).filter((i) => i >= 0);
      if (list.length) mapping[field] = Array.isArray(v) ? list : list[0];
    }
    return { mapping, explanation: String(r.data.explanation ?? ""), costUsd: r.costUsd };
  } catch (e: any) {
    if (e?.costUsd) await addMasterUsage(userId, e.costUsd, e.model ?? ai.model);
    throw e;
  }
}
