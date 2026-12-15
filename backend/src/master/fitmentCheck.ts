/** Does a part fit the customer's vehicle? Matches "2016 Honda Civic EX" against eBay rows and free-text fitment. */
import type { CompatRow } from "../lib/ebay/types";
import { MAKE_ALIASES } from "./synonyms";

const compact = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export interface VehicleQuery {
  text: string;
  year: number | null;
  /** words other than the year, compacted ("f-150" -> "f150"); make aliases spelled out ("chevy" -> "chevrolet") */
  words: string[];
  /** engine size if given ("2.4L" -> "2.4") */
  liters: string;
}

const aliasWord = (w: string) => {
  const to = MAKE_ALIASES[w];
  return to ? compact(to) : w;
};
const litersOf = (s: string) => /(?:^|[^\d.])(\d\.\d)\s*l?(?![\d.])/i.exec(String(s ?? ""))?.[1] ?? "";

export function parseVehicle(text: string): VehicleQuery | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  let year: number | null = null;
  const y4 = /\b(19[5-9]\d|20[0-4]\d)\b/.exec(t);
  const y2 = /^'?(\d{2})\b/.exec(t);
  if (y4) year = Number(y4[1]);
  else if (y2) year = Number(y2[1]) + (Number(y2[1]) > 50 ? 1900 : 2000);
  const liters = litersOf(t);
  const rest = (y4 ? t.replace(y4[0], " ") : y2 ? t.replace(y2[0], " ") : t)
    .replace(/(\d\.\d)\s*l\b/gi, " ")
    .split(/\s+/)
    .map(compact)
    .filter((w) => w.length > 0)
    .map(aliasWord);
  return { text: t, year, words: rest, liters };
}

/** An eBay compatibility row matches when its year is the vehicle's and its model (and make, if named) are in the text. */
export function rowFits(row: CompatRow, v: VehicleQuery): boolean {
  if (v.year && Number(row.Year) !== v.year) return false;
  // an engine size given by the customer must match the row's engine when the row names one
  const rowLiters = litersOf(row.Engine ?? "");
  if (v.liters && rowLiters && rowLiters !== v.liters) return false;
  const all = v.words.join("");
  const model = compact(row.Model ?? "");
  if (!model || !all.includes(model)) return false;
  const make = compact(row.Make ?? "");
  // the make may be left out ("2016 Civic"), but a different make named in the text doesn't match
  const otherWords = v.words.filter((w) => !model.includes(w) && !w.includes(model));
  return !make || !otherWords.length || otherWords.some((w) => make.includes(w) || w.includes(make)) || otherWords.every((w) => w.length <= 3);
}

/** Year spans in free text: "2016-2018", "16-18", "2016 - 18", "2016+", "2016-on", single years. */
export function yearSpans(text: string): [number, number][] {
  const out: [number, number][] = [];
  const now = new Date().getFullYear() + 1;
  // open-ended: "2016+", "2016-on", "2016 onwards", "2016-present" (taken out so the plain year isn't counted twice)
  text = String(text ?? "").replace(/\b((?:19|20)\d{2})\s*(?:\+|-?\s*(?:on|onward|onwards|up|present|now)\b)/gi, (_m, y) => {
    out.push([Number(y), now]);
    return " ";
  });
  const re = /\b((?:19|20)?\d{2})\s*(?:-|–|to|thru|through)\s*((?:19|20)?\d{2})\b|\b((?:19|20)\d{2})\b/gi;
  const full = (s: string) => (s.length === 4 ? Number(s) : Number(s) + (Number(s) > 50 ? 1900 : 2000));
  for (const m of text.matchAll(re)) {
    if (m[3]) out.push([Number(m[3]), Number(m[3])]);
    else {
      const a = full(m[1]);
      const b = full(m[2]);
      if (a >= 1950 && b >= a && b - a <= 40) out.push([a, b]);
    }
  }
  return out;
}

/**
 * Free-text fitment ("2016-2018 Honda Civic; 2017 Acura ILX"): a part of it matches when it names at least two
 * of the vehicle's words (or the only one) and the year falls in one of its spans (or it names no years).
 */
export function textFits(text: string, v: VehicleQuery): boolean {
  if (!text.trim() || !v.words.length) return false;
  for (const seg of text.split(/[;\n|]+/)) {
    const c = compact(seg);
    const hits = v.words.filter((w) => w.length >= 2 && c.includes(w)).length;
    if (hits < Math.min(2, v.words.length)) continue;
    const spans = yearSpans(seg);
    if (!v.year || !spans.length || spans.some(([a, b]) => v.year! >= a && v.year! <= b)) return true;
  }
  return false;
}
