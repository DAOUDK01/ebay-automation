/** Part numbers: one normalized form for matching ("90919-02240" = "90919 02240" = "9091902240"). */
import { extractPartNumbers } from "../lib/fitment";
import type { Specifics } from "../lib/ebay/types";

export const normPn = (s: string) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

const JUNK = /^(does not apply|n\/?a|none|unknown|na|-+|0+)$/i;

/** Does this text look like a part number (not a word or a year range)? */
export function isPartNumberLike(raw: string): boolean {
  const v = String(raw ?? "").trim();
  if (!v || JUNK.test(v)) return false;
  if (/^(19|20)\d\d\s*-\s*(19|20)?\d\d$/.test(v)) return false;
  const n = normPn(v);
  return n.length >= 4 && n.length <= 40 && /\d/.test(n);
}

/**
 * A maker's own code with no digits, e.g. FEBEST "KSB-PICF", "HB-FK": capital letters joined by hyphens.
 * Only trusted where the column or the search already says it is a part number (plain words never match).
 */
export function isLetterCode(raw: string): boolean {
  const v = String(raw ?? "").trim();
  return /^[A-Z]{1,12}(?:-[A-Z]{1,12})+$/.test(v) && normPn(v).length >= 4;
}

/**
 * Part numbers listed in one sheet cell: "12345-ABC, 67890; 555/666" or one per line.
 * Spaces split only when every piece is a full-length part number on its own ("90919-02240 90919-02239"),
 * so a number written with spaces ("90919 02240") stays one number.
 */
export function splitPartNumbers(cell: unknown): string[] {
  const text = String(cell ?? "").trim();
  if (!text) return [];
  const out: string[] = [];
  for (const piece of text.split(/[,;|\n\r]+|\s+\/\s+|\s{2,}/)) {
    const p = piece.trim();
    if (!p) continue;
    const words = p.split(/\s+/);
    if (words.length > 1 && words.every((w) => isPartNumberLike(w) && normPn(w).length >= 7)) out.push(...words);
    else if (/^[A-Z0-9-]+\/[A-Z0-9-]+$/i.test(p) && p.split("/").every((w) => normPn(w).length >= 5)) out.push(...p.split("/"));
    else out.push(p);
  }
  return dedupe(out.filter(isPartNumberLike));
}

/** Keep the first spelling of each normalized number. */
export function dedupe(list: string[]): string[] {
  const seen = new Set<string>();
  return list.filter((p) => {
    const n = normPn(p);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

/** Specifics that carry part numbers on eBay auto parts listings. */
const PN_SPECIFICS = /^(manufacturer part number|mpn|oe\/oem part number|oem part number|oe number|interchange part number|other part number|superseded part number|part number)$/i;

/** Every part number a listing shows: its part-number specifics, then title tokens (up to 25). */
export function listingPartNumbers(title: string, specifics: Specifics = {}): string[] {
  const out: string[] = [];
  for (const [name, values] of Object.entries(specifics)) {
    if (PN_SPECIFICS.test(name.trim())) for (const v of values) out.push(...splitPartNumbers(v));
  }
  out.push(...extractPartNumbers({ title, itemSpecifics: {} }));
  return dedupe(out).slice(0, 25);
}
