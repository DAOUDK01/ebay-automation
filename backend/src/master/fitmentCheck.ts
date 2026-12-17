/** Does a part fit the customer's vehicle? Matches "2016 Honda Civic EX" against eBay rows and free-text fitment. */
import type { CompatRow } from "../lib/ebay/types";
import { MAKE_ALIASES } from "./synonyms";
import { COMPOUND_MODELS, compactModel, makesNamed, modelIn, otherNamesInText, refMatchesRow, type ModelRef } from "./vehicles";

const compact = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export interface VehicleQuery {
  text: string;
  year: number | null;
  /** words other than the year, compacted ("f-150" -> "f150"); make aliases spelled out ("chevy" -> "chevrolet") */
  words: string[];
  /** engine size if given ("2.4L" -> "2.4") */
  liters: string;
  /** the other names this car is listed under on eBay ("Sunny" -> Nissan Versa) */
  refs: ModelRef[];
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
    .filter((w) => w.length > 0);
  const words = rest.map(aliasWord);
  return { text: t, year, words, liters, refs: otherNamesInText(rest, year) };
}

const engineOk = (row: CompatRow, v: VehicleQuery) => {
  const rowLiters = litersOf(row.Engine ?? "");
  return !(v.liters && rowLiters && rowLiters !== v.liters);
};

/** "yes": listed for this car; "likely": listed for the same car under another name or without detail the customer gave */
export interface RowFit {
  how: "yes" | "likely";
  note: string;
}

/**
 * How an eBay compatibility row matches the customer's car:
 *  - its year is the car's, its engine (if both name one) the same,
 *  - its model is named as a whole model ("Corolla" doesn't match "Corolla Cross"),
 *  - its make, when the customer named a make, is that make;
 * or the row is for another name of the same car (GCC "Sunny" = US "Versa"): likely.
 */
export function rowFitsHow(row: CompatRow, v: VehicleQuery): RowFit | null {
  if (v.year && Number(row.Year) !== v.year) return null;
  if (!engineOk(row, v)) return null;
  const how = modelIn(v.words, row.Model ?? "");
  if (how) {
    const make = compact(row.Make ?? "");
    const named = makesNamed(v.words);
    // the make may be left out ("2016 Civic"), but a different make named in the text doesn't match
    if (!make || !named.length || named.some((m) => make.includes(m) || m.includes(make))) {
      return how === "same" ? { how: "yes", note: "" } : { how: "likely", note: `listed for the ${row.Make} ${row.Model} - confirm which version the customer has` };
    }
  }
  for (const ref of v.refs) {
    if (!v.year || (v.year >= ref.from && v.year <= ref.to)) {
      if (refMatchesRow(ref, row)) return ref.kind === "same" ? { how: "yes", note: "" } : { how: "likely", note: ref.note };
    }
  }
  return null;
}

/** An eBay compatibility row is listed for the customer's car (by its own name). */
export function rowFits(row: CompatRow, v: VehicleQuery): boolean {
  return rowFitsHow(row, v)?.how === "yes";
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

/** one free-text segment names the car: two of its words (or the only one), the model as a whole model, the year in range */
function segFits(seg: string, words: string[], year: number | null, model?: string): boolean {
  // a longer model the customer didn't name doesn't count as theirs ("Corolla Cross" in the text, customer has a Corolla)
  const joined = words.join("");
  let c = compact(seg);
  for (const cm of COMPOUND_MODELS) if (!joined.includes(cm)) c = c.split(cm).join("|");
  const hits = words.filter((w) => w.length >= 2 && c.includes(w)).length;
  if (hits < Math.min(2, words.length)) return false;
  if (model && !modelIn(seg.split(/[\s,/()]+/).map(compactModel).filter(Boolean), model)) return false;
  const spans = yearSpans(seg);
  return !year || !spans.length || spans.some(([a, b]) => year >= a && year <= b);
}

/**
 * Free-text fitment ("2016-2018 Honda Civic; 2017 Acura ILX"): a part of it matches when it names at least two
 * of the vehicle's words (or the only one) and the year falls in one of its spans (or it names no years).
 * "likely" when it names the car under its other name (a vendor's "Nissan Versa 2016" for a GCC Sunny).
 */
export function textFitsHow(text: string, v: VehicleQuery): RowFit | null {
  if (!String(text ?? "").trim() || !v.words.length) return null;
  const segs = text.split(/[;\n|]+/);
  if (segs.some((seg) => segFits(seg, v.words, v.year))) return { how: "yes", note: "" };
  for (const ref of v.refs) {
    if (ref.pattern || (v.year && (v.year < ref.from || v.year > ref.to))) continue;
    const words = [compact(ref.make), ...ref.model.split(/\s+/).map(compact).filter(Boolean)];
    if (segs.some((seg) => segFits(seg, words, v.year, ref.model))) return ref.kind === "same" ? { how: "yes", note: "" } : { how: "likely", note: ref.note };
  }
  return null;
}

export function textFits(text: string, v: VehicleQuery): boolean {
  return textFitsHow(text, v)?.how === "yes";
}
