/** Read part numbers and the vehicle out of a customer's WhatsApp message. */
import type { Types } from "mongoose";
import { dedupe, isPartNumberLike, normPn } from "../master/partNumbers";
import { addMasterUsage, masterSpend } from "../master/models";
import { claudeConfig, researchDeps } from "../master/research";
import { env } from "../config/env";

const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/;

/**
 * Part numbers written in a message: dashed ("33100-TBA-A01"), mixed letters+digits ("8K0941029AA"),
 * long plain numbers ("9091902240"). Years, prices, phone-length numbers and ordinary words are left out.
 */
export function findPartNumbers(text: string): string[] {
  const t = String(text ?? "");
  const out: string[] = [];
  // dashed or dotted groups: 33100-TBA-A01, 90919-02240, 4L0.941.003
  for (const m of t.matchAll(/\b[A-Z0-9]{2,}(?:[-.][A-Z0-9]{1,}){1,4}\b/gi)) out.push(m[0]);
  // one token with letters and digits, 6+ long: 8K0941029AA, 68232421AA, HO2502165
  for (const m of t.matchAll(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,20}\b/gi)) out.push(m[0]);
  // plain numbers 6-13 digits (not 10+ digit phone numbers with a leading +)
  for (const m of t.matchAll(/(?<![+\d])\b\d{6,13}\b/g)) out.push(m[0]);
  return dedupe(
    out.filter((p) => {
      if (!isPartNumberLike(p)) return false;
      if (/^(19|20)\d\d[-.](19|20)?\d\d$/.test(p)) return false; // year range
      if (/^\d+[.,]\d{1,2}$/.test(p)) return false; // a price
      if (/^\d{1,2}[-.]\d{1,2}[-.]\d{2,4}$/.test(p)) return false; // a date
      return normPn(p).length >= 5;
    }),
  ).slice(0, 10);
}

/** "2017 Honda Civic" from "need headlight for my 2017 honda civic ex please" (year + up to 3 words). */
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

export const EXTRACT_PROMPT = `You read WhatsApp messages that customers send to an auto parts seller.
Return the part numbers the customer asks about (OEM, aftermarket or interchange numbers, exactly as written),
the vehicle if they name one (year make model trim, as written), and a short description of the part they want.
Only return part numbers that appear in the message. If there are none, return an empty list.`;

export const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    partNumbers: { type: "array", items: { type: "string" } },
    vehicle: { type: "string" },
    partDescription: { type: "string" },
  },
  required: ["partNumbers", "vehicle", "partDescription"],
} as const;

export interface Extracted {
  partNumbers: string[];
  vehicle: string;
  partDescription: string;
  /** "" = found without Claude; otherwise why Claude wasn't used or failed */
  note: string;
  costUsd: number;
}

/** Regex first; Claude only when the message has words but no recognizable number (and budget is left). */
export async function extractRequest(userId: Types.ObjectId | string, text: string, useClaude = true): Promise<Extracted> {
  const partNumbers = findPartNumbers(text);
  const vehicle = findVehicle(text);
  if (partNumbers.length) return { partNumbers, vehicle, partDescription: "", note: "", costUsd: 0 };
  const words = String(text ?? "").trim().split(/\s+/).filter((w) => /[a-z]/i.test(w));
  if (!useClaude || words.length < 3) return { partNumbers, vehicle, partDescription: "", note: "", costUsd: 0 };
  if ((await masterSpend(userId)) >= env.masterClaudeBudgetUsd) return { partNumbers, vehicle, partDescription: "", note: "Claude budget used up this month", costUsd: 0 };
  try {
    const r = await researchDeps.ask<{ partNumbers: string[]; vehicle: string; partDescription: string }>({
      system: EXTRACT_PROMPT,
      payload: { message: String(text).slice(0, 2000) },
      schema: EXTRACT_SCHEMA as any,
      ...claudeConfig(),
      maxTokens: 1500,
    });
    await addMasterUsage(userId, r.costUsd);
    // keep only numbers that really are in the message (no invented ones)
    const inText = normPn(text);
    const found = dedupe((r.data.partNumbers ?? []).filter((p) => isPartNumberLike(p) && inText.includes(normPn(p)))).slice(0, 10);
    return { partNumbers: found, vehicle: r.data.vehicle?.trim() || vehicle, partDescription: r.data.partDescription?.trim() ?? "", note: "", costUsd: r.costUsd };
  } catch (e: any) {
    if (e?.costUsd) await addMasterUsage(userId, e.costUsd);
    return { partNumbers, vehicle, partDescription: "", note: `Claude couldn't read it: ${String(e?.message ?? e).slice(0, 150)}`, costUsd: 0 };
  }
}
