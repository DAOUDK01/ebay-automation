/** /api/master - Master Inventory (signed-in user, across all their eBay accounts). */
import express, { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { env } from "../config/env";
import { clientsFor } from "../lib/ebay/sell";
import { HttpError, parseBody } from "../middleware/error";
import { Store, type StoreDocument } from "../models/Store";
import { enqueue } from "../services/jobs";
import { loadDetails } from "./catalog";
import { downloadFile, MAX_FILE_BYTES } from "./fetchFile";
import { applyImport, legacySheet, loadFile, preview, recount, refreshFeed, saveFile, sheetsOf } from "./imports";
import { ImportChunk, ImportFile, ListingPart, masterSpend, Vendor, VendorItem, VendorSheet } from "./models";
import { normPn } from "./partNumbers";
import { researchPart, suggestMappingWithClaude } from "./research";
import { searchParts } from "./search";
import { BULK_MAX, bulkLookup, margins, partsForVehicle, vehicleOptions } from "./tools";
import { cleanMapping, dataRows, headersOf } from "./sheets";

const uid = (req: Request) => new Types.ObjectId(req.userId!);
const oid = (v: unknown, what: string) => {
  const s = String(v ?? "");
  if (!Types.ObjectId.isValid(s) || !/^[0-9a-f]{24}$/i.test(s)) throw new HttpError(404, `${what} not found`);
  return new Types.ObjectId(s);
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const page = (req: Request) => Math.max(1, Math.min(10_000, Number(req.query.page) || 1));

async function vendorOf(req: Request, id = req.params.vendorId) {
  const v = await Vendor.findOne({ _id: oid(id, "Vendor"), userId: uid(req) });
  if (!v) throw new HttpError(404, "Vendor not found");
  return v;
}

async function sheetOf(req: Request, id = req.params.sheetId) {
  const s = await VendorSheet.findOne({ _id: oid(id, "Sheet"), userId: uid(req) });
  if (!s) throw new HttpError(404, "Sheet not found");
  return s;
}

const httpsUrl = z.string().trim().max(2000).refine((u) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}, "must be an https:// link");

const vendorSchema = z.object({
  name: z.string().trim().min(1).max(100),
  contact: z.string().max(300).optional(),
  notes: z.string().max(2000).optional(),
  leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
  defaultCondition: z.string().max(60).optional(),
  noQuantityMeans: z.enum(["in_stock", "unknown"]).optional(),
});

const sheetSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  feed: z.object({ url: z.union([httpsUrl, z.literal("")]), refreshHours: z.number().int().min(0).max(24 * 30) }).optional(),
  /** the supplier's own lead time / contact (null / "" = use the vendor's) */
  leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
  contact: z.string().max(300).optional(),
});

const publicSheet = (s: any, unmappedQuantity = "") => ({
  id: String(s._id),
  name: s.name,
  leadTimeDays: s.leadTimeDays ?? null,
  contact: s.contact ?? "",
  /** a column that looks like stock / quantity but isn't mapped (so every row's stock is unknown) */
  unmappedQuantity,
  feed: { url: s.feed?.url ?? "", refreshHours: s.feed?.refreshHours ?? 0, nextAt: s.feed?.nextAt ?? null, lastError: s.feed?.lastError ?? "" },
  hasMapping: !!s.mapping?.partNumber,
  lastImport: s.lastImport,
  itemCount: s.itemCount ?? 0,
  createdAt: s.createdAt,
});

/** sheets: pass them for the vendor page; the list page leaves them out */
const publicVendor = (v: any, sheets?: any[]) => ({
  id: String(v._id),
  name: v.name,
  contact: v.contact,
  notes: v.notes,
  leadTimeDays: v.leadTimeDays,
  defaultCondition: v.defaultCondition,
  noQuantityMeans: v.noQuantityMeans ?? "in_stock",
  itemCount: v.itemCount ?? 0,
  createdAt: v.createdAt,
  ...(sheets ? { sheets } : {}),
});

/**
 * sheets without a quantity column: does a column they kept unmapped look like one ("Stock Qty")? Imports record
 * it on the sheet; sheets imported before that are checked once from a sample row and the answer is saved.
 * Only a few per request, so a vendor with hundreds of sheets still opens at once.
 */
async function unmappedQuantityOf(sheet: any, budget: { left: number }): Promise<string> {
  if (sheet.mapping?.quantity) return "";
  if (typeof sheet.unmappedQuantity === "string") return sheet.unmappedQuantity;
  if (budget.left-- <= 0) return "";
  const row: any = await VendorItem.findOne({ sheetId: sheet._id }).select("extra").lean();
  const found = Object.keys(row?.extra ?? {}).find((k) => /qty|quantity|stock|available|on ?hand/i.test(k)) ?? "";
  await VendorSheet.updateOne({ _id: sheet._id }, { $set: { unmappedQuantity: found } });
  return found;
}

const fullVendor = async (v: any) => {
  const sheets = await sheetsOf(v);
  const budget = { left: 5 };
  const pub = [];
  for (const s of sheets) pub.push(publicSheet(s, await unmappedQuantityOf(s, budget)));
  return publicVendor(await Vendor.findById(v._id).lean(), pub);
};

export function masterRouter() {
  const r = Router();

  // ------------------------------------------------------------ overview + search
  r.get("/summary", async (req, res) => {
    const stores = await Store.find({ userId: uid(req) }).select("_id name ebayUserId").lean();
    const ids = stores.map((s) => s._id);
    const per = await ListingPart.aggregate([
      { $match: { storeId: { $in: ids } } },
      {
        $group: {
          _id: "$storeId",
          listings: { $sum: 1 },
          active: { $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] } },
          withDetails: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "active"] }, { $ne: ["$detailsAt", null] }, { $eq: ["$detailsError", ""] }] }, 1, 0] } },
          withFitment: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "active"] }, { $gt: ["$compatCount", 0] }] }, 1, 0] } },
          withPartNumber: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "active"] }, { $gt: [{ $size: "$partNumbers" }, 0] }] }, 1, 0] } },
          units: { $sum: { $cond: [{ $eq: ["$status", "active"] }, { $ifNull: ["$quantity", 0] }, 0] } },
          updatedAt: { $max: "$updatedAt" },
        },
      },
    ]);
    const vendors = await Vendor.find({ userId: uid(req) }).select("itemCount").lean();
    res.json({
      stores: stores.map((s) => ({ id: String(s._id), name: s.name || s.ebayUserId, ...(per.find((p) => String(p._id) === String(s._id)) ?? { listings: 0, active: 0, withDetails: 0, withFitment: 0, withPartNumber: 0, units: 0, updatedAt: null }), _id: undefined })),
      vendors: vendors.length,
      vendorItems: vendors.reduce((a, v) => a + (v.itemCount ?? 0), 0),
      claude: { spentUsd: await masterSpend(uid(req)), budgetUsd: env.masterClaudeBudgetUsd },
    });
  });

  r.get("/search", async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    if (!q) throw new HttpError(400, "Enter a part number or keywords");
    res.json(await searchParts(uid(req), q, String(req.query.vehicle ?? "")));
  });

  r.post("/research", async (req, res) => {
    const body = parseBody(z.object({ partNumber: z.string().trim().min(1).max(60), force: z.boolean().optional() }), req.body);
    res.json({ research: await researchPart(uid(req), body.partNumber, body.force) });
  });

  // ------------------------------------------------------------ eBay listings index
  r.get("/listings", async (req, res) => {
    const stores = await Store.find({ userId: uid(req) }).select("_id name ebayUserId").lean();
    const name = new Map(stores.map((s) => [String(s._id), s.name || s.ebayUserId]));
    const filter: Record<string, any> = { storeId: { $in: stores.map((s) => s._id) } };
    if (req.query.store) filter.storeId = oid(req.query.store, "Store");
    if (!stores.some((s) => String(s._id) === String(filter.storeId)) && req.query.store) throw new HttpError(404, "Store not found");
    const show = String(req.query.show ?? "active");
    if (show !== "all") filter.status = "active";
    if (show === "no_part_number") filter.partNumbers = { $size: 0 };
    if (show === "no_fitment") filter.compatCount = 0;
    if (show === "not_read") filter.detailsAt = null;
    if (show === "in_stock") filter.quantity = { $gt: 0 };
    const q = String(req.query.q ?? "").trim();
    if (q) {
      const n = normPn(q);
      filter.$or = [{ title: { $regex: esc(q), $options: "i" } }, ...(n.length >= 3 ? [{ partNumbers: { $regex: `^${esc(n)}` } }, { skuNorm: n }] : []), { itemId: q }];
    }
    const p = page(req);
    const [items, total] = await Promise.all([
      ListingPart.find(filter).sort({ status: 1, title: 1 }).skip((p - 1) * 50).limit(50).select("-compat").lean(),
      ListingPart.countDocuments(filter),
    ]);
    res.json({
      total,
      page: p,
      pageSize: 50,
      items: items.map((d: any) => ({
        storeId: String(d.storeId), storeName: name.get(String(d.storeId)) ?? "", itemId: d.itemId, title: d.title, sku: d.sku, url: d.url,
        imageUrl: d.imageUrl, price: d.price, currency: d.currency, quantity: d.quantity, status: d.status, condition: d.condition,
        partNumbers: d.partNumbersRaw, compatCount: d.compatCount, detailsAt: d.detailsAt, detailsError: d.detailsError,
      })),
    });
  });

  /** read one listing in full from eBay now (part numbers + fitment) */
  r.post("/listings/:storeId/:itemId/details", async (req, res) => {
    const store = (await Store.findOne({ _id: oid(req.params.storeId, "Store"), userId: uid(req) })) as StoreDocument | null;
    if (!store) throw new HttpError(404, "Store not found");
    const itemId = String(req.params.itemId);
    if (!(await ListingPart.exists({ storeId: store._id, itemId }))) throw new HttpError(404, "Listing not found");
    await loadDetails(store, clientsFor(store).trading, itemId);
    const d: any = await ListingPart.findOne({ storeId: store._id, itemId }).select("-compat").lean();
    if (d.detailsError) throw new HttpError(502, d.detailsError);
    res.json({ ok: true, compatCount: d.compatCount, partNumbers: d.partNumbersRaw });
  });

  /** refresh stock + the index for every account now (runs in the worker) */
  r.post("/sync", async (req, res) => {
    const stores = await Store.find({ userId: uid(req) }).select("_id").lean();
    for (const s of stores) await enqueue(s._id, "account_sync", { modules: ["inventory", "catalog"], trigger: "manual" });
    res.status(202).json({ queued: stores.length });
  });

  // ------------------------------------------------------------ tools: by vehicle, bulk lookup, margins
  r.get("/vehicle", async (req, res) => {
    const s = (k: string) => String(req.query[k] ?? "").trim().slice(0, 60);
    if (!s("make")) throw new HttpError(400, "Choose a make");
    if (!s("model") && !s("part")) throw new HttpError(400, "Add a model or a part type, so the list isn't every part of the make");
    res.json(await partsForVehicle(uid(req), { year: s("year"), make: s("make"), model: s("model"), part: s("part") }));
  });

  r.get("/vehicle/options", async (req, res) => {
    res.json(await vehicleOptions(uid(req), req.query.make ? String(req.query.make).slice(0, 60) : undefined));
  });

  r.post("/bulk", async (req, res) => {
    const { text } = parseBody(z.object({ text: z.string().max(200_000) }), req.body);
    const out = await bulkLookup(uid(req), text);
    if (!out.rows.length) throw new HttpError(400, "No part numbers found in the text");
    res.json({ ...out, max: BULK_MAX });
  });

  r.get("/margins", async (req, res) => {
    res.json(
      await margins(uid(req), {
        filter: String(req.query.filter ?? "all"),
        sort: String(req.query.sort ?? "margin_pct"),
        page: Number(req.query.page) || 1,
        lowPct: req.query.lowPct ? Math.max(0, Math.min(90, Number(req.query.lowPct))) : undefined,
        q: req.query.q ? String(req.query.q).slice(0, 100) : undefined,
      }),
    );
  });

  // ------------------------------------------------------------ vendors
  r.get("/vendors", async (req, res) => {
    const vendors = await Vendor.find({ userId: uid(req) }).sort({ name: 1 }).lean();
    for (const v of vendors) await legacySheet(v);
    const sheets = await VendorSheet.find({ vendorId: { $in: vendors.map((v) => v._id) } }).sort({ "lastImport.at": -1 }).lean();
    res.json({
      vendors: vendors.map((v) => {
        const mine = sheets.filter((s) => s.vendorId.equals(v._id));
        const linked = mine.filter((s) => s.feed?.url);
        return {
          ...publicVendor(v),
          sheetCount: mine.length,
          lastImport: mine.find((s) => s.lastImport?.at)?.lastImport ?? null,
          links: { total: linked.length, scheduled: linked.filter((s) => s.feed!.refreshHours > 0).length, failing: linked.filter((s) => s.feed!.lastError).length },
        };
      }),
    });
  });

  r.post("/vendors", async (req, res) => {
    const body = parseBody(vendorSchema, req.body);
    const v = await Vendor.create({ ...body, userId: uid(req) });
    res.status(201).json({ vendor: publicVendor(v, []) });
  });

  r.get("/vendors/:vendorId", async (req, res) => {
    res.json({ vendor: await fullVendor(await vendorOf(req)) });
  });

  r.patch("/vendors/:vendorId", async (req, res) => {
    const v = await vendorOf(req);
    Object.assign(v, parseBody(vendorSchema.partial(), req.body));
    await v.save();
    res.json({ vendor: await fullVendor(v) });
  });

  r.delete("/vendors/:vendorId", async (req, res) => {
    const v = await vendorOf(req);
    const files = await ImportFile.find({ vendorId: v._id }).select("_id").lean();
    await Promise.all([
      VendorItem.deleteMany({ vendorId: v._id }),
      VendorSheet.deleteMany({ vendorId: v._id }),
      ImportChunk.deleteMany({ fileId: { $in: files.map((f) => f._id) } }),
      ImportFile.deleteMany({ vendorId: v._id }),
    ]);
    await v.deleteOne();
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ a vendor's sheets
  r.patch("/sheets/:sheetId", async (req, res) => {
    const s = await sheetOf(req);
    const { name, feed, leadTimeDays, contact } = parseBody(sheetSchema, req.body);
    if (name) s.name = name;
    if (leadTimeDays !== undefined) s.leadTimeDays = leadTimeDays;
    if (contact !== undefined) s.contact = contact;
    if (feed) {
      const changed = feed.url !== s.feed?.url || feed.refreshHours !== s.feed?.refreshHours;
      s.set("feed.url", feed.url);
      s.set("feed.refreshHours", feed.refreshHours);
      if (changed) s.set("feed.nextAt", feed.refreshHours ? new Date(Date.now() + feed.refreshHours * 3600_000) : null);
    }
    await s.save();
    res.json({ sheet: publicSheet(s) });
  });

  /** remove one sheet and its parts; the vendor's other sheets stay */
  r.delete("/sheets/:sheetId", async (req, res) => {
    const s = await sheetOf(req);
    const removed = (await VendorItem.deleteMany({ sheetId: s._id })).deletedCount ?? 0;
    await s.deleteOne();
    await recount(s.vendorId);
    res.json({ ok: true, removed });
  });

  r.post("/sheets/:sheetId/refresh", async (req, res) => {
    const s = await sheetOf(req);
    try {
      const result = await refreshFeed(s);
      await VendorSheet.updateOne({ _id: s._id }, { $set: { "feed.lastError": "" } });
      res.json({ result, vendor: await fullVendor(await vendorOf(req, String(s.vendorId))) });
    } catch (e: any) {
      await VendorSheet.updateOne({ _id: s._id }, { $set: { "feed.lastError": String(e?.message ?? e).slice(0, 400) } });
      throw new HttpError(e?.status ?? 400, e?.message ?? String(e));
    }
  });

  r.get("/vendors/:vendorId/items", async (req, res) => {
    const v = await vendorOf(req);
    await sheetsOf(v); // older parts get their sheet first, so the sheet filter finds them
    const filter: Record<string, any> = { vendorId: v._id };
    if (req.query.sheetId) filter.sheetId = oid(req.query.sheetId, "Sheet");
    const q = String(req.query.q ?? "").trim();
    if (q) {
      const n = normPn(q);
      filter.$or = [{ title: { $regex: esc(q), $options: "i" } }, { fitment: { $regex: esc(q), $options: "i" } }, ...(n.length >= 3 ? [{ partNumbers: { $regex: `^${esc(n)}` } }] : [])];
    }
    const and: Record<string, any>[] = [];
    // stock: "in stock" also counts rows without stock info at a vendor whose sheets list what it has
    const noInfo = { quantity: null, inStock: null };
    const show = String(req.query.show ?? "");
    if (show === "in_stock") and.push({ $or: [{ quantity: { $gt: 0 } }, { quantity: null, inStock: true }, ...(v.noQuantityMeans !== "unknown" ? [noInfo] : [])] });
    else if (show === "out_of_stock") and.push({ $or: [{ quantity: { $lte: 0 } }, { quantity: null, inStock: false }] });
    else if (show === "unknown") and.push(noInfo);
    const condition = String(req.query.condition ?? "").trim();
    if (condition) and.push({ condition: condition === "-" ? "" : { $regex: `^${esc(condition)}$`, $options: "i" } });
    if (req.query.cost === "yes") and.push({ cost: { $ne: null } });
    else if (req.query.cost === "no") and.push({ cost: null });
    const minCost = Number(req.query.minCost);
    const maxCost = Number(req.query.maxCost);
    if (req.query.minCost !== undefined && req.query.minCost !== "" && Number.isFinite(minCost)) and.push({ cost: { $gte: minCost } });
    if (req.query.maxCost !== undefined && req.query.maxCost !== "" && Number.isFinite(maxCost)) and.push({ cost: { $lte: maxCost } });
    if (and.length) filter.$and = and;

    const SIZES = [10, 25, 50, 100, 250, 500];
    const pageSize = SIZES.includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 50;
    const SORTS: Record<string, Record<string, 1 | -1>> = {
      part: { partNumber: 1 },
      cost_asc: { cost: 1, _id: 1 },
      cost_desc: { cost: -1, _id: 1 },
      qty_desc: { quantity: -1, _id: 1 },
      updated: { updatedAt: -1, _id: -1 },
      sheet: { _id: 1 },
    };
    const sort = SORTS[String(req.query.sort ?? "")] ?? SORTS.part;
    // big vendors (hundreds of thousands of rows at 10 a page) need more than the usual page limit
    const p = Math.max(1, Math.min(200_000, Number(req.query.page) || 1));
    const [items, total] = await Promise.all([
      VendorItem.find(filter).select("-userId -vendorId -importId -key -partNumbers").sort(sort).skip((p - 1) * pageSize).limit(pageSize).allowDiskUse(true).lean(),
      VendorItem.countDocuments(filter),
    ]);
    res.json({
      total,
      page: p,
      pageSize,
      items: items.map((i: any) => ({ ...i, id: String(i._id), sheetId: i.sheetId ? String(i.sheetId) : null, _id: undefined, userId: undefined, vendorId: undefined })),
    });
  });

  /** the vendor's condition values, for the filter (big vendors: a sample is enough) */
  r.get("/vendors/:vendorId/facets", async (req, res) => {
    const v = await vendorOf(req);
    // big vendors: the values come from the first rows only, so counts would be wrong - they're left out
    const SAMPLE = 200_000;
    const sampled = (v.itemCount ?? 0) > SAMPLE;
    const rows = await VendorItem.aggregate([
      { $match: { vendorId: v._id } },
      { $limit: SAMPLE },
      { $group: { _id: { $toLower: { $trim: { input: { $ifNull: ["$condition", ""] } } } }, n: { $sum: 1 }, label: { $first: "$condition" } } },
      { $sort: { n: -1 } },
      { $limit: 30 },
    ]).option({ maxTimeMS: 15_000, allowDiskUse: true });
    res.json({
      sampled,
      conditions: rows.map((r) => ({ value: r._id ? String(r.label).trim() : "-", label: r._id ? String(r.label).trim() : "(no condition)", count: sampled ? null : r.n })),
    });
  });

  // ------------------------------------------------------------ sheet imports
  /** the sheet a new file updates (?sheetId / body.sheetId), or null = the file becomes a new sheet */
  const targetSheet = async (req: Request, v: { _id: Types.ObjectId }, id: unknown) => {
    if (!id) return null;
    const s = await sheetOf(req, String(id));
    if (!s.vendorId.equals(v._id)) throw new HttpError(404, "Sheet not found");
    return s._id;
  };

  r.post("/vendors/:vendorId/upload", express.raw({ type: () => true, limit: MAX_FILE_BYTES }), async (req, res) => {
    const v = await vendorOf(req);
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const name = String(req.query.name ?? "upload.csv").slice(0, 200);
    const sheetId = await targetSheet(req, v, req.query.sheetId);
    const file = await saveFile(req.userId!, v._id, name, buf, { sheetId });
    res.status(201).json(await preview(req.userId!, v, String(file._id)));
  });

  /** load a sheet link (the sheet remembers it when the file is imported) */
  r.post("/vendors/:vendorId/link", async (req, res) => {
    const v = await vendorOf(req);
    const { url, sheetId: sid } = parseBody(z.object({ url: httpsUrl, sheetId: z.string().optional() }), req.body);
    const sheetId = await targetSheet(req, v, sid);
    let got;
    try {
      got = await downloadFile(url);
    } catch (e: any) {
      throw new HttpError(400, e?.message ?? String(e));
    }
    const file = await saveFile(req.userId!, v._id, got.name, got.buf, { source: "link", sheetId, url });
    res.status(201).json(await preview(req.userId!, v, String(file._id)));
  });

  const fileVendor = async (req: Request) => {
    const file = await ImportFile.findOne({ _id: oid(req.params.fileId, "Upload"), userId: uid(req) }).lean();
    if (!file) throw new HttpError(404, "This upload expired - upload the file again");
    return vendorOf(req, String(file.vendorId));
  };
  const sheetOpts = (src: any) => ({
    sheet: src.sheet ? String(src.sheet) : undefined,
    headerRow: src.headerRow === undefined || src.headerRow === "" ? undefined : Math.max(0, Number(src.headerRow) || 0),
  });

  r.get("/imports/:fileId", async (req, res) => {
    const v = await fileVendor(req);
    res.json(await preview(req.userId!, v, req.params.fileId, sheetOpts(req.query)));
  });

  r.post("/imports/:fileId/suggest", async (req, res) => {
    const v = await fileVendor(req);
    const p = await preview(req.userId!, v, req.params.fileId, sheetOpts(req.body ?? {}));
    const { tables } = await loadFile(req.userId!, req.params.fileId);
    const rows = (tables.find((t) => t.name === p.sheet) ?? tables[0]).rows;
    res.json(await suggestMappingWithClaude(uid(req), p.headers, dataRows(rows, p.headerRow).slice(0, 15)));
  });

  r.post("/imports/:fileId/apply", async (req, res) => {
    const v = await fileVendor(req);
    const body = parseBody(
      z.object({
        sheet: z.string().optional(),
        headerRow: z.number().int().min(0),
        mapping: z.record(z.string(), z.any()),
        mode: z.enum(["replace", "merge"]),
        /** name for the new vendor sheet (when the file doesn't update an existing one) */
        name: z.string().trim().max(120).optional(),
      }),
      req.body,
    );
    const { file, tables } = await loadFile(req.userId!, req.params.fileId);
    const table = tables.find((t) => t.name === body.sheet) ?? tables[0];
    const width = headersOf(table.rows, body.headerRow).length;
    const mapping = cleanMapping(body.mapping, width);
    if (mapping.partNumber === undefined) throw new HttpError(400, "Choose the part number column");

    let sheet = file.sheetId ? await VendorSheet.findOne({ _id: file.sheetId, vendorId: v._id }) : null;
    if (file.sheetId && !sheet) throw new HttpError(404, "That sheet was deleted - upload the file again");
    const created = !sheet;
    if (!sheet) {
      await sheetsOf(v); // a vendor from before sheets keeps its old list as its first sheet
      sheet = await VendorSheet.create({ userId: v.userId, vendorId: v._id, name: body.name || file.fileName.replace(/\.[a-z0-9]+$/i, "") || "Stock sheet" });
    }
    if (file.url && sheet.feed?.url !== file.url) sheet.set("feed.url", file.url);
    if (sheet.isModified()) await sheet.save();
    try {
      const result = await applyImport(v, sheet, table.rows, { headerRow: body.headerRow, mapping, mode: body.mode, fileName: file.fileName, sheet: table.name });
      res.json({ result, sheet: publicSheet(await VendorSheet.findById(sheet._id).lean()), vendor: await fullVendor(v) });
    } catch (e) {
      if (created) await VendorSheet.deleteOne({ _id: sheet._id }); // nothing imported: no empty sheet left behind
      throw e;
    }
  });

  return r;
}
