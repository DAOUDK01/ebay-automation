/**
 * Vendor sheets: read CSV / Excel, find the header row, map columns to inventory fields and turn rows into
 * vendor items. Pure functions except readTable (Excel parsing) - all unit-testable.
 */
import readXlsxFile from "read-excel-file/node";
import { dedupe, isLetterCode, normPn, splitPartNumbers } from "./partNumbers";

export type Cell = string;
export type Table = Cell[][];

export const FIELDS = [
  "partNumber",
  "altPartNumbers",
  "title",
  "brand",
  "condition",
  "quantity",
  "cost",
  "price",
  "location",
  "fitment",
  "vendorSku",
  "notes",
] as const;
export type Field = (typeof FIELDS)[number];
/** fields that may take several columns */
export const MULTI_FIELDS: Field[] = ["altPartNumbers", "fitment", "notes"];

/** field -> column index (or several for MULTI_FIELDS) */
export type Mapping = Partial<Record<Field, number | number[]>>;
/** the same by header name, saved on the vendor so the next file maps itself */
export type SavedMapping = Partial<Record<Field, string | string[]>>;

export const MAX_ROWS = 200_000;
const MAX_COLS = 200;

// ---------------------------------------------------------------- reading

/** RFC-4180-ish CSV: quoted fields may hold separators, quotes ("") and line breaks. Separator is detected. */
export function parseCsv(text: string): Table {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const sep = [",", ";", "\t", "|"].sort((a, b) => count(b) - count(a))[0];
  const rows: Table = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= MAX_ROWS + 50) break;
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.slice(0, MAX_COLS).map((v) => v.trim()));
}

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  return String(v).trim();
};

export const isExcel = (name: string, buf: Buffer) =>
  /\.xlsx$/i.test(name) || (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04);

/** All sheets of a file (a CSV is one sheet). Old .xls files are refused with a clear message. */
export async function readTables(name: string, buf: Buffer): Promise<{ name: string; rows: Table }[]> {
  if (/\.xls$/i.test(name) || (buf[0] === 0xd0 && buf[1] === 0xcf)) {
    throw Object.assign(new Error("Old .xls files can't be read - save it as .xlsx or .csv and upload again"), { status: 400 });
  }
  if (isExcel(name, buf)) {
    let sheets;
    try {
      sheets = await readXlsxFile(buf);
    } catch (e: any) {
      throw Object.assign(new Error(`Couldn't read this Excel file: ${e?.message ?? e}`), { status: 400 });
    }
    return sheets.map((s) => ({
      name: s.sheet,
      rows: s.data.slice(0, MAX_ROWS + 50).map((r) => (r ?? []).slice(0, MAX_COLS).map(cellText)),
    }));
  }
  if (buf.includes(0)) throw Object.assign(new Error("This doesn't look like a CSV or Excel (.xlsx) file"), { status: 400 });
  return [{ name: name.replace(/\.[^.]+$/, "") || "Sheet1", rows: parseCsv(buf.toString("utf8")) }];
}

// ---------------------------------------------------------------- header + mapping

/** Header words for each field (lower case, compared after removing punctuation). */
const SYNONYMS: Record<Field, string[]> = {
  partNumber: ["part number", "part no", "part num", "part #", "partnumber", "pn", "p n", "mpn", "oem number", "oem part number", "oe number", "oem", "oem #", "part", "item number", "number", "manufacturer part number"],
  altPartNumbers: ["alt", "alt numbers", "alternate numbers", "interchange", "interchange number", "interchange part number", "alt part number", "alternate", "alternate part number", "superseded", "supersedes", "cross reference", "xref", "other part numbers", "other numbers", "replaces", "oem numbers"],
  title: ["description", "title", "name", "item description", "product", "product name", "item", "part name", "part description"],
  brand: ["brand", "manufacturer", "mfg", "mfr", "make of part", "brand name"],
  condition: ["condition", "cond", "grade", "new used", "state"],
  quantity: ["qty", "quantity", "stock", "on hand", "qoh", "available", "avail", "in stock", "inventory", "qty available", "stock qty", "available qty"],
  cost: ["cost", "our cost", "dealer", "dealer price", "wholesale", "net", "net price", "your price", "unit cost", "buy price"],
  price: ["price", "retail", "retail price", "list", "list price", "msrp", "sell price", "sale price"],
  location: ["location", "warehouse", "bin", "shelf", "loc", "branch"],
  fitment: ["fitment", "compatibility", "application", "applications", "fits", "vehicle", "vehicles", "year make model", "ymm", "models", "car"],
  vendorSku: ["item #", "item no", "sku", "vendor sku", "item code", "stock number", "stock #", "stock no", "code", "id", "item id"],
  notes: ["notes", "note", "comment", "comments", "remarks"],
};

export const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9#]+/g, " ").trim();

function fieldScore(header: string, field: Field): number {
  const h = headerKey(header);
  if (!h) return 0;
  let best = 0;
  for (const s of SYNONYMS[field]) {
    if (h === s) best = Math.max(best, 3);
    else if (s.length >= 3 && (` ${h} `.includes(` ${s} `))) best = Math.max(best, 2);
  }
  return best;
}

/** The header row in the first 25 rows: the one with most cells that read like column names. */
export function detectHeaderRow(rows: Table): number {
  let best = 0;
  let bestScore = -1;
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const cells = rows[i].filter(Boolean);
    if (cells.length < 2) continue;
    const texty = cells.filter((c) => /[a-z]/i.test(c) && c.length <= 40 && !/^\d[\d.,$ -]*$/.test(c)).length;
    const known = rows[i].filter((c) => FIELDS.some((f) => fieldScore(c, f) > 0)).length;
    const score = texty + known * 3 - (cells.length - texty) * 2;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/** Best guess by header names. Each column is used once; part number must look like part numbers in the data. */
export function guessMapping(headers: string[], sample: Table = []): Mapping {
  const m: Mapping = {};
  const used = new Set<number>();
  const pnShare = (col: number) => {
    const vals = sample.map((r) => r[col] ?? "").filter(Boolean);
    return vals.length ? vals.filter((v) => splitPartNumbers(v).length).length / vals.length : 0;
  };
  for (const field of FIELDS) {
    const scored = headers
      .map((h, i) => ({ i, s: fieldScore(h, field) }))
      .filter((x) => x.s > 0 && !used.has(x.i))
      .sort((a, b) => b.s - a.s || (field === "partNumber" ? pnShare(b.i) - pnShare(a.i) : 0));
    if (!scored.length) continue;
    if (MULTI_FIELDS.includes(field)) {
      const top = scored.filter((x) => x.s === scored[0].s).map((x) => x.i);
      top.forEach((i) => used.add(i));
      m[field] = top;
    } else {
      used.add(scored[0].i);
      m[field] = scored[0].i;
    }
  }
  // no part number column by name: the column whose values look most like part numbers
  if (m.partNumber === undefined && sample.length) {
    const best = headers.map((_, i) => ({ i, share: used.has(i) ? 0 : pnShare(i) })).sort((a, b) => b.share - a.share)[0];
    if (best && best.share >= 0.6) m.partNumber = best.i;
  }
  return m;
}

const cols = (v: number | number[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** Column indexes -> header names (saved on the vendor). */
export function toSaved(m: Mapping, headers: string[]): SavedMapping {
  const out: SavedMapping = {};
  for (const f of FIELDS) {
    const names = cols(m[f]).map((i) => headers[i]).filter((h): h is string => !!h);
    if (names.length) out[f] = MULTI_FIELDS.includes(f) ? names : names[0];
  }
  return out;
}

/** Saved header names -> column indexes in this file; null when a mapped column is missing. */
export function fromSaved(s: SavedMapping | null | undefined, headers: string[]): Mapping | null {
  if (!s?.partNumber) return null;
  const idx = new Map(headers.map((h, i) => [headerKey(h), i]));
  const m: Mapping = {};
  for (const f of FIELDS) {
    const names = s[f] === undefined ? [] : Array.isArray(s[f]) ? (s[f] as string[]) : [s[f] as string];
    const found = names.map((n) => idx.get(headerKey(n))).filter((i): i is number => i !== undefined);
    if (names.length && found.length < names.length) return null;
    if (found.length) m[f] = MULTI_FIELDS.includes(f) ? found : found[0];
  }
  return m;
}

/** Column headers for a header row (blank -> "Column N", duplicates numbered). */
export function headersOf(rows: Table, headerRow: number): string[] {
  const raw = rows[headerRow] ?? [];
  const width = Math.max(raw.length, ...rows.slice(headerRow, headerRow + 50).map((r) => r.length));
  const seen = new Map<string, number>();
  return Array.from({ length: width }, (_, i) => {
    let h = (raw[i] ?? "").trim() || `Column ${i + 1}`;
    const n = (seen.get(h.toLowerCase()) ?? 0) + 1;
    seen.set(h.toLowerCase(), n);
    if (n > 1) h = `${h} (${n})`;
    return h;
  });
}

// ---------------------------------------------------------------- values

/** "$1,234.50" -> 1234.5; "12,5" (comma decimals) -> 12.5; nothing usable -> null */
export function parseMoney(v: string): number | null {
  let s = String(v ?? "").replace(/[^\d.,-]/g, "");
  if (!s || !/\d/.test(s)) return null;
  if (/,\d{1,2}$/.test(s) && !s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** "12", "10+", ">5" -> numbers; "yes"/"in stock" -> in stock with no count; "no"/"out" -> 0. */
export function parseQuantity(v: string): { quantity: number | null; inStock: boolean | null } {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return { quantity: null, inStock: null };
  const n = s.match(/-?\d[\d,]*(\.\d+)?/);
  if (n) {
    const q = Math.max(0, Math.floor(Number(n[0].replace(/,/g, ""))));
    return { quantity: q, inStock: q > 0 };
  }
  if (/^(y|yes|true|in stock|available|avail|instock|ok|x)$/.test(s)) return { quantity: null, inStock: true };
  if (/^(n|no|false|out|out of stock|oos|sold out|none|unavailable)$/.test(s)) return { quantity: 0, inStock: false };
  return { quantity: null, inStock: null };
}

export interface MappedRow {
  partNumber: string;
  partNumbers: string[];
  altPartNumbers: string[];
  title: string;
  brand: string;
  condition: string;
  quantity: number | null;
  inStock: boolean | null;
  cost: number | null;
  price: number | null;
  location: string;
  fitment: string;
  vendorSku: string;
  notes: string;
  extra: Record<string, string>;
}

/** One sheet row -> vendor item fields, or null when it has no part number. */
export function mapRow(row: Cell[], m: Mapping, headers: string[]): MappedRow | null {
  const one = (f: Field) => cols(m[f]).map((i) => (row[i] ?? "").trim()).filter(Boolean).join(" ");
  const many = (f: Field) => cols(m[f]).map((i) => (row[i] ?? "").trim()).filter(Boolean);
  const pnCell = one("partNumber");
  // a code without digits counts here: the user chose this column as the part number
  const primary = splitPartNumbers(pnCell).length ? splitPartNumbers(pnCell) : isLetterCode(pnCell) ? [pnCell.trim()] : [];
  if (!primary.length) return null;
  const alts = dedupe([...primary.slice(1), ...many("altPartNumbers").flatMap(splitPartNumbers)]).filter((p) => normPn(p) !== normPn(primary[0]));
  const q = m.quantity === undefined ? { quantity: null, inStock: null } : parseQuantity(one("quantity"));
  const mapped = new Set(FIELDS.flatMap((f) => cols(m[f])));
  const extra: Record<string, string> = {};
  headers.forEach((h, i) => {
    const v = (row[i] ?? "").trim();
    if (v && !mapped.has(i) && Object.keys(extra).length < 30) extra[h.replace(/[.$]/g, "_").slice(0, 60)] = v.slice(0, 300);
  });
  return {
    partNumber: primary[0],
    partNumbers: dedupe([primary[0], ...alts]).map(normPn),
    altPartNumbers: alts,
    title: one("title").slice(0, 300),
    brand: one("brand").slice(0, 80),
    condition: one("condition").slice(0, 60),
    quantity: q.quantity,
    inStock: q.inStock,
    cost: m.cost === undefined ? null : parseMoney(one("cost")),
    price: m.price === undefined ? null : parseMoney(one("price")),
    location: one("location").slice(0, 120),
    fitment: many("fitment").join("; ").slice(0, 4000),
    vendorSku: one("vendorSku").slice(0, 80),
    notes: many("notes").join("; ").slice(0, 1000),
    extra,
  };
}

/** Rows below the header that are not blank. */
export const dataRows = (rows: Table, headerRow: number) => rows.slice(headerRow + 1).filter((r) => r.some((c) => c));

/** Clean a mapping sent by the browser: known fields, valid column numbers, single fields single. */
export function cleanMapping(input: unknown, width: number): Mapping {
  const m: Mapping = {};
  const ok = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < width;
  for (const f of FIELDS) {
    const v = (input as any)?.[f];
    const list = (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]).map(Number).filter(ok);
    if (!list.length) continue;
    m[f] = MULTI_FIELDS.includes(f) ? [...new Set(list)] : list[0];
  }
  return m;
}
