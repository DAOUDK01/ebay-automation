/** Read what a customer wants from their WhatsApp messages: car, VIN, parts, part numbers. */
import type { Types } from "mongoose";
import { env } from "../config/env";
import { categoryOf } from "../customers/fill";
import { addMasterUsage, masterSpend } from "../master/models";
import { dedupe, isPartNumberLike, normPn } from "../master/partNumbers";
import { claudeConfig, researchDeps } from "../master/research";

const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/;

/**
 * Part numbers written in a message: dashed ("33100-TBA-A01"), mixed letters+digits ("8K0941029AA"),
 * long plain numbers ("9091902240"). Years, prices, dates, VINs and ordinary words are left out.
 */
export function findPartNumbers(text: string): string[] {
  const t = String(text ?? "");
  const vins = new Set(findVins(t).map(normPn));
  const out: string[] = [];
  for (const m of t.matchAll(/\b[A-Z0-9]{2,}(?:[-.][A-Z0-9]{1,}){1,4}\b/gi)) out.push(m[0]);
  for (const m of t.matchAll(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,20}\b/gi)) out.push(m[0]);
  for (const m of t.matchAll(/(?<![+\d])\b\d{6,13}\b/g)) out.push(m[0]);
  return dedupe(
    out.filter((p) => {
      if (!isPartNumberLike(p) || vins.has(normPn(p))) return false;
      if (/[A-Z]{5,}/i.test(p)) return false; // a word with a number ("PartsBazar360", "Model2015"), not a part number
      if (/^(19|20)\d\d[-.](19|20)?\d\d$/.test(p)) return false; // year range
      if (/^\d+[.,]\d{1,2}$/.test(p)) return false; // a price
      if (/^\d{1,2}[-.]\d{1,2}[-.]\d{2,4}$/.test(p)) return false; // a date
      return normPn(p).length >= 5;
    }),
  ).slice(0, 10);
}

/** 17-character VINs (no I, O or Q), e.g. JHMFC1F37HX000000. */
export function findVins(text: string): string[] {
  return dedupe([...String(text ?? "").toUpperCase().matchAll(/\b[A-HJ-NPR-Z0-9]{17}\b/g)].map((m) => m[0]).filter((v) => /\d/.test(v) && /[A-Z]/.test(v)));
}

/** "2017 honda civic" from "need headlight for my 2017 honda civic ex please" (year + up to 3 words). */
export function findVehicle(text: string): string {
  const t = String(text ?? "");
  const m = YEAR.exec(t);
  if (!m) return "";
  const after = t.slice(m.index + m[0].length).split(/[^A-Za-z0-9-]+/).filter(Boolean);
  const stop = /^(and|for|with|the|a|an|please|pls|need|is|it|do|you|have|front|rear|left|right|driver|passenger|side|part|parts|engine|motor)$/i;
  const words: string[] = [];
  for (const w of after) {
    if (stop.test(w) || /^\d+$/.test(w) || words.length >= 3) break;
    words.push(w);
  }
  return words.length ? `${m[1]} ${words.join(" ")}` : "";
}

export const EXTRACT_PROMPT = `You read the WhatsApp messages a customer sent to a used / new auto parts seller (English, Arabic or mixed).
Work out what they want:
- car: make, model, year and VIN if they gave them (translate Arabic names to the usual English name, e.g. "بيجاس" -> Kia Pegas; leave a value empty if it isn't said or clearly implied)
- partDescription: the parts they ask for, short, in English, with side/position ("front right headlight, right side mirror")
- searchTerms: 2-8 short English words or phrases a seller would use in an eBay listing title for these parts ("headlight", "head lamp", "side mirror", "door mirror", "gearbox", "transmission")
- city: the city or emirate they say they are in or want delivery to, in English ("Sharjah"); empty if not said
- condition: "new" or "used" if they said which they want, else empty
- partNumbers: OEM / aftermarket / interchange numbers exactly as written in the messages (none if there are none; never invent one)
Many chats open with an ad's ready-made text that lists several parts ("I need a Headlight, Tail Light or Side Mirror for my car"): it is not a request. Use it only to understand what they write next; if they never say which part, leave partDescription and searchTerms empty.
Ignore greetings, prices and the seller's own messages.`;

export const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    make: { type: "string" },
    model: { type: "string" },
    year: { type: "string" },
    vin: { type: "string" },
    partDescription: { type: "string" },
    searchTerms: { type: "array", items: { type: "string" } },
    partNumbers: { type: "array", items: { type: "string" } },
    city: { type: "string" },
    condition: { type: "string", enum: ["", "new", "used"] },
  },
  required: ["city", "condition", "make", "model", "year", "vin", "partDescription", "searchTerms", "partNumbers"],
} as const;

export interface Extracted {
  partNumbers: string[];
  make: string;
  model: string;
  year: string;
  vin: string;
  partDescription: string;
  searchTerms: string[];
  city: string;
  condition: string;
  /** "" when fine; otherwise why Claude wasn't used or failed (the regex results are still returned) */
  note: string;
  costUsd: number;
}

export async function budgetLeft(userId: Types.ObjectId | string) {
  return (await masterSpend(userId)) < env.masterClaudeBudgetUsd;
}

/** Regex for part numbers / VIN / year always; Claude for the rest when allowed and the budget isn't used up. */
export async function extractRequest(userId: Types.ObjectId | string, text: string, useClaude = true): Promise<Extracted> {
  // "٢٠١٢" is 2012
  const t = String(text ?? "").slice(-4000).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));
  const vehicle = findVehicle(t);
  const base: Extracted = {
    partNumbers: findPartNumbers(t),
    make: "",
    model: "",
    year: YEAR.exec(t)?.[1] ?? "",
    vin: findVins(t)[0] ?? "",
    partDescription: "",
    searchTerms: [],
    city: "",
    condition: "",
    note: "",
    costUsd: 0,
  };
  if (vehicle) {
    const [, make = "", ...model] = vehicle.split(" ");
    Object.assign(base, { make, model: model.join(" ") });
  }
  const words = t.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  // one word is usually a greeting, unless it names a part ("gearbox")
  if (!useClaude || !words.length || (words.length < 2 && categoryOf(t) === "other")) return base;
  if (!(await budgetLeft(userId))) return { ...base, note: "Claude budget used up this month" };
  const ai = await claudeConfig(userId);
  try {
    const r = await researchDeps.ask<Omit<Extracted, "note" | "costUsd">>({
      system: EXTRACT_PROMPT,
      payload: { customer_messages: t },
      schema: EXTRACT_SCHEMA as any,
      ...ai,
      maxTokens: 2000,
    });
    await addMasterUsage(userId, r.costUsd, r.model ?? ai.model);
    const d = r.data;
    // keep only numbers that really are in the messages (no invented ones)
    const inText = normPn(t);
    const pns = (d.partNumbers ?? []).filter((p) => isPartNumberLike(p) && inText.includes(normPn(p)));
    const vin = (d.vin ?? "").toUpperCase().replace(/\s/g, "");
    return {
      partNumbers: dedupe([...base.partNumbers, ...pns]).slice(0, 10),
      make: d.make?.trim() || base.make,
      model: d.model?.trim() || base.model,
      year: /^(19|20)\d\d$/.test(d.year?.trim() ?? "") ? d.year.trim() : base.year,
      vin: base.vin || (inText.includes(normPn(vin)) && vin.length === 17 ? vin : ""),
      partDescription: d.partDescription?.trim() ?? "",
      searchTerms: dedupe((d.searchTerms ?? []).map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 3)).slice(0, 8),
      city: d.city?.trim().slice(0, 80) ?? "",
      condition: d.condition === "new" || d.condition === "used" ? d.condition : "",
      note: "",
      costUsd: r.costUsd,
    };
  } catch (e: any) {
    if (e?.costUsd) await addMasterUsage(userId, e.costUsd, e.model ?? ai.model);
    return { ...base, note: `Claude couldn't read the messages: ${String(e?.message ?? e).slice(0, 150)}` };
  }
}
