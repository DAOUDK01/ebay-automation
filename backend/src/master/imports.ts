/** Vendor sheet imports: keep the uploaded file for the mapping step, preview it, apply a mapping. */
import { Types } from "mongoose";
import { downloadFile, MAX_FILE_BYTES } from "./fetchFile";
import { ImportChunk, ImportFile, Vendor, VendorItem } from "./models";
import { normPn } from "./partNumbers";
import {
  dataRows, detectHeaderRow, fromSaved, guessMapping, headersOf, mapRow, MAX_ROWS, readTables, toSaved,
  type Mapping, type Table,
} from "./sheets";

const CHUNK = 8 * 1024 * 1024;

export type VendorDoc = InstanceType<typeof Vendor>;

export async function saveFile(userId: string, vendorId: Types.ObjectId, name: string, buf: Buffer, source = "upload") {
  if (!buf.length) throw Object.assign(new Error("The file is empty"), { status: 400 });
  if (buf.length > MAX_FILE_BYTES) throw Object.assign(new Error("The file is larger than 40 MB"), { status: 413 });
  await readTables(name, buf); // refuse unreadable files now, not at the mapping step
  const file = await ImportFile.create({ userId, vendorId, fileName: name.slice(0, 200), size: buf.length, chunks: Math.ceil(buf.length / CHUNK), source });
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
  sheets: string[];
  sheet: string;
  headerRow: number;
  headers: string[];
  /** first rows of the sheet as-is (to pick the header row) */
  rows: Table;
  dataRowCount: number;
  mapping: Mapping;
  mappingFrom: "saved" | "guess" | "given";
}

/** What the mapping step shows. Uses the vendor's saved mapping when this file has the same columns. */
export async function preview(userId: string, vendor: VendorDoc, fileId: string, opts: { sheet?: string; headerRow?: number } = {}): Promise<Preview> {
  const { file, tables } = await loadFile(userId, fileId);
  const table = pickTable(tables, opts.sheet ?? (vendor.sheetName || undefined));
  const rows = table.rows;
  let headerRow = opts.headerRow ?? -1;
  if (headerRow < 0 || headerRow >= rows.length) {
    const saved = vendor.headerRow ?? 0;
    headerRow = saved < rows.length && fromSaved(vendor.mapping as any, headersOf(rows, saved)) ? saved : detectHeaderRow(rows);
  }
  const headers = headersOf(rows, headerRow);
  const data = dataRows(rows, headerRow);
  const saved = fromSaved(vendor.mapping as any, headers);
  return {
    fileId: String(file._id),
    fileName: file.fileName,
    sheets: tables.map((t) => t.name),
    sheet: table.name,
    headerRow,
    headers,
    rows: rows.slice(0, 40),
    dataRowCount: data.length,
    mapping: saved ?? guessMapping(headers, data.slice(0, 50)),
    mappingFrom: saved ? "saved" : "guess",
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
 * Write the vendor's items. "replace" = the file is the vendor's whole stock list (rows not in it are removed);
 * "merge" = update/add these rows and keep the rest.
 */
export async function applyImport(
  vendor: VendorDoc,
  rows: Table,
  opts: { headerRow: number; mapping: Mapping; mode: "replace" | "merge"; fileName: string; sheet: string },
): Promise<ImportResult> {
  if (opts.mapping.partNumber === undefined) throw Object.assign(new Error("Choose the part number column"), { status: 400 });
  const headers = headersOf(rows, opts.headerRow);
  // keep each row's line number in the sheet (1-based) for the "rows skipped" message
  const data = rows.map((r, i) => ({ r, line: i + 1 })).slice(opts.headerRow + 1).filter((x) => x.r.some((c) => c));
  if (data.length > MAX_ROWS) throw Object.assign(new Error(`The sheet has more than ${MAX_ROWS.toLocaleString()} rows`), { status: 400 });
  const importId = new Types.ObjectId().toString();
  const base = { userId: vendor.userId, vendorId: vendor._id, importId };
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
        await VendorItem.bulkWrite(docs.map((d) => ({ updateOne: { filter: { vendorId: vendor._id, key: d.key }, update: { $set: d }, upsert: true } })));
      }
      items += docs.length;
    }
  } catch (e) {
    // never leave half a new list next to the old one
    if (opts.mode === "replace") await VendorItem.deleteMany({ vendorId: vendor._id, importId });
    throw e;
  }
  let removed = 0;
  if (opts.mode === "replace") {
    if (!items) throw Object.assign(new Error("No row has a part number in the chosen column - nothing was changed"), { status: 400 });
    removed = (await VendorItem.deleteMany({ vendorId: vendor._id, importId: { $ne: importId } })).deletedCount ?? 0;
  }
  const itemCount = await VendorItem.countDocuments({ vendorId: vendor._id });
  await Vendor.updateOne(
    { _id: vendor._id },
    {
      $set: {
        mapping: toSaved(opts.mapping, headers),
        headerRow: opts.headerRow,
        sheetName: opts.sheet,
        itemCount,
        lastImport: { at: new Date(), fileName: opts.fileName, mode: opts.mode, rows: data.length, items, skipped, removed },
      },
    },
  );
  return { rows: data.length, items, skipped, removed, skippedSamples };
}

/** Download a vendor's feed link and import it with the saved mapping (worker + "Refresh now"). */
export async function refreshFeed(vendor: VendorDoc): Promise<ImportResult> {
  if (!vendor.feed?.url) throw new Error("This vendor has no sheet link");
  const { name, buf } = await downloadFile(vendor.feed.url);
  const tables = await readTables(name, buf);
  const table = pickTable(tables, vendor.sheetName || undefined);
  const headers = headersOf(table.rows, vendor.headerRow ?? 0);
  const mapping = fromSaved(vendor.mapping as any, headers);
  if (!mapping) throw new Error("The sheet's columns changed - open the vendor and map the columns again");
  return applyImport(vendor, table.rows, { headerRow: vendor.headerRow ?? 0, mapping, mode: "replace", fileName: name, sheet: table.name });
}

/** Worker: refresh feeds that are due (one at a time, locked so several workers don't collide). */
export async function refreshDueFeeds(log: (m: string) => void = () => {}) {
  for (let n = 0; n < 5; n++) {
    const now = new Date();
    const vendor = await Vendor.findOneAndUpdate(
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
    if (!vendor) return;
    const next = new Date(Date.now() + vendor.feed!.refreshHours * 3600_000);
    try {
      const r = await refreshFeed(vendor);
      log(`vendor ${vendor.name}: feed imported (${r.items} items, ${r.removed} removed)`);
      await Vendor.updateOne({ _id: vendor._id }, { $set: { "feed.nextAt": next, "feed.lockedUntil": null, "feed.lastError": "" } });
    } catch (e: any) {
      log(`vendor ${vendor.name}: feed failed: ${e?.message ?? e}`);
      await Vendor.updateOne({ _id: vendor._id }, { $set: { "feed.nextAt": next, "feed.lockedUntil": null, "feed.lastError": String(e?.message ?? e).slice(0, 400) } });
    }
  }
}
