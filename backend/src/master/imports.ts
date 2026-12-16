/**
 * Vendor sheet imports: keep the uploaded file for the mapping step, preview it, apply a mapping.
 *
 * A vendor can have several sheets (VendorSheet): one per file or link, e.g. one per warehouse. Each sheet
 * keeps its own column mapping, link and schedule, and "replace" only replaces that sheet's parts.
 */
import { Types } from "mongoose";
import { downloadFile, MAX_FILE_BYTES } from "./fetchFile";
import { ImportChunk, ImportFile, Vendor, VendorItem, VendorSheet } from "./models";
import { normPn } from "./partNumbers";
import {
  dataRows, detectHeaderRow, fromSaved, guessMapping, headersOf, mapRow, MAX_ROWS, readTables, toSaved,
  type Mapping, type Table,
} from "./sheets";

const CHUNK = 8 * 1024 * 1024;

export type VendorDoc = InstanceType<typeof Vendor>;
export type SheetDoc = InstanceType<typeof VendorSheet>;

/**
 * Vendors created before sheets existed: turn their single list (mapping, link, parts) into their first
 * sheet. Runs whenever a vendor's sheets are read; does nothing once the vendor has a sheet.
 */
export async function legacySheet(vendor: VendorDoc | any): Promise<void> {
  if (await VendorSheet.exists({ vendorId: vendor._id })) return;
  const hasItems = await VendorItem.exists({ vendorId: vendor._id, sheetId: null });
  if (!vendor.mapping && !vendor.feed?.url && !hasItems) return;
  const sheet = await VendorSheet.create({
    userId: vendor.userId,
    vendorId: vendor._id,
    name: vendor.lastImport?.fileName || "Stock sheet",
    mapping: vendor.mapping ?? null,
    headerRow: vendor.headerRow ?? 0,
    sheetName: vendor.sheetName ?? "",
    feed: { url: vendor.feed?.url ?? "", refreshHours: vendor.feed?.refreshHours ?? 0, nextAt: vendor.feed?.nextAt ?? null, lastError: vendor.feed?.lastError ?? "" },
    lastImport: vendor.lastImport ?? undefined,
    itemCount: vendor.itemCount ?? 0,
  });
  await VendorItem.updateMany({ vendorId: vendor._id, sheetId: null }, { $set: { sheetId: sheet._id } });
  await recount(vendor._id, sheet._id); // the vendor's stored count may be out of date
}

export async function sheetsOf(vendor: VendorDoc | any) {
  await legacySheet(vendor);
  return VendorSheet.find({ vendorId: vendor._id }).sort({ createdAt: 1 });
}

/** Recount a vendor's parts after a sheet changed (vendor.itemCount = all its sheets). */
export async function recount(vendorId: Types.ObjectId, sheetId?: Types.ObjectId) {
  if (sheetId) await VendorSheet.updateOne({ _id: sheetId }, { $set: { itemCount: await VendorItem.countDocuments({ sheetId }) } });
  await Vendor.updateOne({ _id: vendorId }, { $set: { itemCount: await VendorItem.countDocuments({ vendorId }) } });
}

export async function saveFile(
  userId: string,
  vendorId: Types.ObjectId,
  name: string,
  buf: Buffer,
  opts: { source?: string; sheetId?: Types.ObjectId | null; url?: string } = {},
) {
  if (!buf.length) throw Object.assign(new Error("The file is empty"), { status: 400 });
  if (buf.length > MAX_FILE_BYTES) throw Object.assign(new Error("The file is larger than 40 MB"), { status: 413 });
  await readTables(name, buf); // refuse unreadable files now, not at the mapping step
  const file = await ImportFile.create({
    userId,
    vendorId,
    sheetId: opts.sheetId ?? null,
    url: opts.url ?? "",
    fileName: name.slice(0, 200),
    size: buf.length,
    chunks: Math.ceil(buf.length / CHUNK),
    source: opts.source ?? "upload",
  });
  for (let n = 0; n * CHUNK < buf.length; n++) {
    await ImportChunk.create({ fileId: file._id, n, data: buf.subarray(n * CHUNK, (n + 1) * CHUNK) });
  }
  return file;
}

export async function loadFile(userId: string, fileId: string) {
  if (!Types.ObjectId.isValid(fileId)) throw Object.assign(new Error("Upload not found"), { status: 404 });
  const file = await ImportFile.findOne({ _id: fileId, userId }).lean();
  if (!file) throw Object.assign(new Error("This upload expired - upload the file again"), { status: 404 });
  const chunks = await ImportChunk.find({ fileId: file._id }).sort({ n: 1 }).lean();
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c.data.buffer ?? c.data)));
  return { file, tables: await readTables(file.fileName, buf) };
}

function pickTable(tables: { name: string; rows: Table }[], sheet?: string) {
  return tables.find((t) => t.name === sheet) ?? tables.find((t) => t.rows.some((r) => r.some(Boolean))) ?? tables[0];
}

export interface Preview {
  fileId: string;
  fileName: string;
  /** the vendor sheet this file updates, or null when it will become a new sheet */
  target: { id: string; name: string } | null;
  sheets: string[];
  sheet: string;
  headerRow: number;
  headers: string[];
  /** first rows of the sheet as-is (to pick the header row) */
  rows: Table;
  dataRowCount: number;
  mapping: Mapping;
  mappingFrom: "saved" | "guess" | "given";
  /** name of the vendor sheet whose saved mapping fits this file (when mappingFrom = "saved") */
  mappingSheet: string;
}

/**
 * What the mapping step shows. Uses a saved mapping when this file has the same columns: the target sheet's
 * first, else any of the vendor's other sheets (vendors often send several files in one layout).
 */
export async function preview(userId: string, vendor: VendorDoc, fileId: string, opts: { sheet?: string; headerRow?: number } = {}): Promise<Preview> {
  const { file, tables } = await loadFile(userId, fileId);
  const all = await sheetsOf(vendor);
  const target = file.sheetId ? (all.find((s) => s._id.equals(file.sheetId!)) ?? null) : null;
  const candidates = target ? [target, ...all.filter((s) => s !== target)] : all;
  const table = pickTable(tables, opts.sheet ?? (target?.sheetName || undefined));
  const rows = table.rows;

  let headerRow = opts.headerRow ?? -1;
  if (headerRow < 0 || headerRow >= rows.length) {
    const fits = candidates.find((s) => (s.headerRow ?? 0) < rows.length && fromSaved(s.mapping as any, headersOf(rows, s.headerRow ?? 0)));
    headerRow = fits ? (fits.headerRow ?? 0) : detectHeaderRow(rows);
  }
  const headers = headersOf(rows, headerRow);
  const data = dataRows(rows, headerRow);
  let saved: Mapping | null = null;
  let mappingSheet = "";
  for (const s of candidates) {
    saved = fromSaved(s.mapping as any, headers);
    if (saved) {
      mappingSheet = s.name;
      break;
    }
  }
  return {
    fileId: String(file._id),
    fileName: file.fileName,
    target: target ? { id: String(target._id), name: target.name } : null,
    sheets: tables.map((t) => t.name),
    sheet: table.name,
    headerRow,
    headers,
    rows: rows.slice(0, 40),
    dataRowCount: data.length,
    mapping: saved ?? guessMapping(headers, data.slice(0, 50)),
    mappingFrom: saved ? "saved" : "guess",
    mappingSheet,
  };
}

export interface ImportResult {
  rows: number;
  items: number;
  skipped: number;
  removed: number;
  /** a few rows that had no part number, for the user to check the mapping */
  skippedSamples: number[];
}

const itemKey = (sku: string, pn: string, condition: string) =>
  sku ? `sku:${sku.trim().toLowerCase()}` : `pn:${normPn(pn)}|${condition.trim().toLowerCase()}`;

/**
 * Merge one batch into a sheet: one lookup for the whole batch, then new rows inserted and known rows updated
 * by _id. (One upsert per row searched the parts collection row by row: ~20 rows/s on the live database.)
 * A key repeated in the batch keeps its last row, as the upserts did.
 */
export async function mergeBatch(sheetId: Types.ObjectId, docs: Record<string, any>[]) {
  const byKey = new Map(docs.map((d) => [d.key as string, d]));
  const found = await VendorItem.find({ sheetId, key: { $in: [...byKey.keys()] } }).select("_id key").lean();
  const idOf = new Map(found.map((f) => [f.key, f._id]));
  const fresh = [...byKey.values()].filter((d) => !idOf.has(d.key));
  const known = [...byKey.values()].filter((d) => idOf.has(d.key));
  if (fresh.length) await VendorItem.insertMany(fresh, { ordered: false });
  if (known.length) await VendorItem.bulkWrite(known.map((d) => ({ updateOne: { filter: { _id: idOf.get(d.key) }, update: { $set: d } } })));
}

/**
 * Write one sheet's items. "replace" = the file is this sheet's whole list (its rows not in the file are
 * removed; the vendor's other sheets are untouched); "merge" = update/add these rows and keep the rest.
 */
export async function applyImport(
  vendor: VendorDoc,
  sheet: SheetDoc,
  rows: Table,
  opts: { headerRow: number; mapping: Mapping; mode: "replace" | "merge"; fileName: string; sheet: string },
): Promise<ImportResult> {
  if (opts.mapping.partNumber === undefined) throw Object.assign(new Error("Choose the part number column"), { status: 400 });
  const headers = headersOf(rows, opts.headerRow);
  // keep each row's line number in the sheet (1-based) for the "rows skipped" message
  const data = rows.map((r, i) => ({ r, line: i + 1 })).slice(opts.headerRow + 1).filter((x) => x.r.some((c) => c));
  if (data.length > MAX_ROWS) throw Object.assign(new Error(`The sheet has more than ${MAX_ROWS.toLocaleString()} rows`), { status: 400 });
  const importId = new Types.ObjectId().toString();
  const base = { userId: vendor.userId, vendorId: vendor._id, sheetId: sheet._id, importId };
  let items = 0;
  let skipped = 0;
  const skippedSamples: number[] = [];
  try {
    for (let i = 0; i < data.length; i += 1000) {
      const docs = [];
      for (let j = i; j < Math.min(i + 1000, data.length); j++) {
        const m = mapRow(data[j].r, opts.mapping, headers);
        if (!m) {
          skipped++;
          if (skippedSamples.length < 5) skippedSamples.push(data[j].line);
          continue;
        }
        const condition = m.condition || vendor.defaultCondition || "";
        docs.push({ ...base, ...m, condition, key: itemKey(m.vendorSku, m.partNumber, condition) });
      }
      if (!docs.length) continue;
      if (opts.mode === "replace") {
        await VendorItem.insertMany(docs, { ordered: false });
      } else {
        await mergeBatch(sheet._id, docs);
      }
      items += docs.length;
    }
  } catch (e) {
    // never leave half a new list next to the old one
    if (opts.mode === "replace") await VendorItem.deleteMany({ sheetId: sheet._id, importId });
    throw e;
  }
  let removed = 0;
  if (opts.mode === "replace") {
    if (!items) throw Object.assign(new Error("No row has a part number in the chosen column - nothing was changed"), { status: 400 });
    removed = (await VendorItem.deleteMany({ sheetId: sheet._id, importId: { $ne: importId } })).deletedCount ?? 0;
  }
  const lastImport = { at: new Date(), fileName: opts.fileName, mode: opts.mode, rows: data.length, items, skipped, removed };
  // a stock-looking column left unmapped means every row's stock is unknown: remembered for the vendor page
  const used = new Set(Object.values(opts.mapping).flatMap((c) => (Array.isArray(c) ? c : [c])));
  const unmappedQuantity =
    opts.mapping.quantity === undefined ? (headers.find((h, i) => !used.has(i) && /qty|quantity|stock|available|on ?hand/i.test(h)) ?? "") : "";
  await VendorSheet.updateOne(
    { _id: sheet._id },
    { $set: { mapping: toSaved(opts.mapping, headers), headerRow: opts.headerRow, sheetName: opts.sheet, lastImport, unmappedQuantity } },
  );
  await recount(vendor._id, sheet._id);
  return { rows: data.length, items, skipped, removed, skippedSamples };
}

/** Download a sheet's link and import it with its saved mapping (worker + "Refresh now"). */
export async function refreshFeed(sheet: SheetDoc): Promise<ImportResult> {
  if (!sheet.feed?.url) throw new Error("This sheet has no link");
  const vendor = await Vendor.findById(sheet.vendorId);
  if (!vendor) throw new Error("Vendor not found");
  const { name, buf } = await downloadFile(sheet.feed.url);
  const tables = await readTables(name, buf);
  const table = pickTable(tables, sheet.sheetName || undefined);
  const headers = headersOf(table.rows, sheet.headerRow ?? 0);
  const mapping = fromSaved(sheet.mapping as any, headers);
  if (!mapping) throw new Error("The sheet's columns changed - open the vendor and map this sheet's columns again");
  return applyImport(vendor, sheet, table.rows, { headerRow: sheet.headerRow ?? 0, mapping, mode: "replace", fileName: name, sheet: table.name });
}

/** Worker: refresh linked sheets that are due (one at a time, locked so several workers don't collide). */
export async function refreshDueFeeds(log: (m: string) => void = () => {}) {
  // vendors from before sheets: give them their first sheet so their link keeps refreshing
  for (const v of await Vendor.find({ "feed.url": { $ne: "" }, "feed.refreshHours": { $gt: 0 } }).limit(50)) await legacySheet(v);
  for (let n = 0; n < 5; n++) {
    const now = new Date();
    const sheet = await VendorSheet.findOneAndUpdate(
      {
        "feed.url": { $ne: "" },
        "feed.refreshHours": { $gt: 0 },
        mapping: { $ne: null },
        $and: [
          { $or: [{ "feed.nextAt": null }, { "feed.nextAt": { $lte: now } }] },
          { $or: [{ "feed.lockedUntil": null }, { "feed.lockedUntil": { $lt: now } }] },
        ],
      },
      { $set: { "feed.lockedUntil": new Date(Date.now() + 15 * 60_000) } },
      { returnDocument: "after" },
    );
    if (!sheet) return;
    const next = new Date(Date.now() + sheet.feed!.refreshHours * 3600_000);
    try {
      const r = await refreshFeed(sheet);
      log(`vendor sheet ${sheet.name}: imported (${r.items} items, ${r.removed} removed)`);
      await VendorSheet.updateOne({ _id: sheet._id }, { $set: { "feed.nextAt": next, "feed.lockedUntil": null, "feed.lastError": "" } });
    } catch (e: any) {
      log(`vendor sheet ${sheet.name}: failed: ${e?.message ?? e}`);
      await VendorSheet.updateOne({ _id: sheet._id }, { $set: { "feed.nextAt": next, "feed.lockedUntil": null, "feed.lastError": String(e?.message ?? e).slice(0, 400) } });
    }
  }
}
