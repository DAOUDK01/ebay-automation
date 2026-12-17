/** Master Inventory tools: parts for a vehicle, bulk part-number lookup, price & margin. */
import type { Types } from "mongoose";
import { Store } from "../models/Store";
import { yearSpans } from "./fitmentCheck";
import { ListingPart, Vendor, VendorItem } from "./models";
import { dedupe, normPn, splitPartNumbers } from "./partNumbers";
import { vendorRowInStock } from "./search";
import { positionLabel, positionsOf } from "./position";
import { canonicalMake, makeRegex, PART_SYNONYMS, partRegex } from "./synonyms";
import { carNames, rowName } from "./vehicles";
import { suppliersFor, supplierLabel } from "./suppliers";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function storesOf(userId: Types.ObjectId | string) {
  const stores = await Store.find({ userId }).select("_id name ebayUserId").lean();
  return { ids: stores.map((s) => s._id), name: new Map(stores.map((s) => [String(s._id), s.name || s.ebayUserId])) };
}
async function vendorsOf(userId: Types.ObjectId | string) {
  return new Map((await Vendor.find({ userId }).select("_id name leadTimeDays noQuantityMeans").lean()).map((v) => [String(v._id), v]));
}

/** which part family a title is ("Lamp, head LH" -> "headlight"), for grouping vehicle results */
const FAMILIES = Object.entries(PART_SYNONYMS).map(([canon, list]) => ({ canon, rx: partRegex([canon, ...list])! }));
export const partFamily = (title: string) => FAMILIES.find((f) => f.rx.test(title))?.canon ?? "other";

// ---------------------------------------------------------------- parts for a vehicle

export interface VehicleQuery {
  year?: string;
  make: string;
  model?: string;
  part?: string;
}

/**
 * Everything we have for a car: our eBay listings whose fitment table or title names the car, and vendor rows
 * whose fitment text or title does. A year is checked against the table / year ranges; rows that clearly
 * exclude it are left out, rows with no year info are kept as "check".
 */
export async function partsForVehicle(userId: Types.ObjectId | string, q: VehicleQuery) {
  const make = canonicalMake(q.make);
  const year = Number(q.year) || null;
  // the car under its own name, then under the names eBay lists it by (GCC "Sunny" -> US "Versa")
  const names = make ? carNames(make, q.model ?? "", year) : [];
  if (!names.length) throw Object.assign(new Error("Choose a make"), { status: 400 });
  const model = names[0].model;
  const partRx = q.part?.trim() ? partRegex([q.part.trim()]) : null;
  const { ids, name } = await storesOf(userId);

  const inTable = names.map((n) => ({ compat: { $elemMatch: { Make: n.makeRx, ...(n.modelField ? { Model: n.modelField } : {}) } } }));
  const inTitle = names.map((n) => ({ $and: [{ title: n.makeRx }, ...(n.modelText ? [{ title: n.modelText }] : [])] }));
  const listings = await ListingPart.find({
    storeId: { $in: ids },
    status: "active",
    $and: [{ $or: [...inTable, ...inTitle] }, ...(partRx ? [{ title: partRx }] : [])],
  })
    .select("storeId itemId title price currency quantity condition url imageUrl partNumbersRaw compat compatCount placement")
    .sort({ quantity: -1 })
    .limit(300)
    .lean();

  const ebay = [];
  for (const l of listings as any[]) {
    const rows = (l.compat ?? []).map((r: any) => ({ r, n: rowName(names, r) })).filter((x: any) => x.n);
    const ownRows = rows.filter((x: any) => !x.n.ref);
    let fits: "yes" | "likely" | "check" = "check";
    let note = "";
    if (year) {
      if (rows.length) {
        const yr = rows.filter((x: any) => Number(x.r.Year) === year);
        if (!yr.length) continue; // eBay's table says: not this year
        const own = yr.find((x: any) => !x.n.ref);
        fits = own ? "yes" : "likely";
        if (!own) note = yr[0].n.ref.note;
      } else {
        const spans = yearSpans(l.title);
        if (spans.length && !spans.some(([a, b]) => year >= a && year <= b)) continue;
        fits = spans.length ? "likely" : "check";
      }
    } else {
      fits = ownRows.length ? "yes" : "likely";
      if (!ownRows.length && rows.length) note = rows[0].n.ref.note;
    }
    ebay.push({
      storeId: String(l.storeId), storeName: name.get(String(l.storeId)) ?? "", itemId: l.itemId, title: l.title, price: l.price, currency: l.currency,
      quantity: l.quantity, condition: l.condition, url: l.url, imageUrl: l.imageUrl, partNumbers: l.partNumbersRaw ?? [], fits, note,
      position: positionLabel(positionsOf(`${l.title} ${l.placement ?? ""}`)), family: partFamily(l.title),
    });
  }

  const vendors = await vendorsOf(userId);
  const carText = (field: "fitment" | "title") => names.map((n) => ({ $and: [{ [field]: n.makeRx }, ...(n.modelText ? [{ [field]: n.modelText }] : [])] }));
  const items = await VendorItem.find({ userId, $and: [{ $or: [...carText("fitment"), ...carText("title")] }, ...(partRx ? [{ title: partRx }] : [])] })
    .select("vendorId sheetId partNumber altPartNumbers title condition quantity inStock cost price fitment")
    .limit(300)
    .lean();
  const sups = await suppliersFor(items as any[]);
  const vendor = [];
  for (const v of items as any[]) {
    let fits: "likely" | "check" = "check";
    const text = `${v.fitment ?? ""} ${v.title ?? ""}`;
    const viaOther = names.find((n) => n.ref && n.makeRx.test(text) && (!n.modelText || n.modelText.test(text)));
    const viaOwn = names.find((n) => !n.ref && n.makeRx.test(text) && (!n.modelText || n.modelText.test(text)));
    if (year) {
      const spans = yearSpans(text);
      if (spans.length && !spans.some(([a, b]) => year >= a && year <= b)) continue;
      if (spans.length) fits = "likely";
    } else fits = "likely";
    const vd = vendors.get(String(v.vendorId));
    const sup = v.sheetId ? sups.get(String(v.sheetId)) : undefined;
    vendor.push({
      id: String(v._id), vendorId: String(v.vendorId), vendorName: vd?.name ?? "", supplier: sup?.supplier ?? "",
      leadTimeDays: sup?.leadTimeDays ?? vd?.leadTimeDays ?? null, partNumber: v.partNumber,
      title: v.title, condition: v.condition, quantity: v.quantity, inStock: vendorRowInStock(v, vd?.noQuantityMeans), cost: v.cost, price: v.price,
      fitment: String(v.fitment ?? "").slice(0, 200), fits, note: !viaOwn && viaOther?.ref ? viaOther.ref.note : "",
      position: positionLabel(positionsOf(v.title ?? "")), family: partFamily(`${v.title}`),
    });
  }
  const families: Record<string, number> = {};
  for (const x of [...ebay, ...vendor]) families[x.family] = (families[x.family] ?? 0) + 1;
  return {
    vehicle: { year: year ? String(year) : "", make, model },
    ebay,
    vendor,
    families: Object.entries(families).sort((a, b) => b[1] - a[1]).map(([family, count]) => ({ family, count })),
    truncated: listings.length >= 300 || items.length >= 300,
  };
}

/** makes (and a make's models) from our listings' eBay fitment tables, for the vehicle pickers */
export async function vehicleOptions(userId: Types.ObjectId | string, make?: string) {
  const { ids } = await storesOf(userId);
  if (!make) {
    const rows = await ListingPart.aggregate([
      { $match: { storeId: { $in: ids }, compatCount: { $gt: 0 } } },
      { $unwind: "$compat" },
      { $group: { _id: "$compat.Make", n: { $addToSet: "$itemId" } } },
      { $project: { n: { $size: "$n" } } },
      { $sort: { n: -1 } },
      { $limit: 150 },
    ]);
    return { makes: rows.filter((r) => r._id).map((r) => r._id as string) };
  }
  const rows = await ListingPart.aggregate([
    { $match: { storeId: { $in: ids }, compatCount: { $gt: 0 } } },
    { $unwind: "$compat" },
    { $match: { "compat.Make": makeRegex(make) } },
    { $group: { _id: "$compat.Model", n: { $addToSet: "$itemId" } } },
    { $project: { n: { $size: "$n" } } },
    { $sort: { n: -1 } },
    { $limit: 200 },
  ]);
  return { models: rows.filter((r) => r._id).map((r) => r._id as string) };
}

// ---------------------------------------------------------------- bulk lookup

export interface BulkRow {
  input: string;
  normalized: string;
  status: "in_stock" | "vendor" | "not_found";
  ebayListings: number;
  ebayQuantity: number;
  ebayPrice: number | null;
  ebayUrl: string;
  ebayTitle: string;
  storeName: string;
  vendorRows: number;
  vendorQuantity: number;
  bestVendor: string;
  bestVendorCost: number | null;
  bestVendorLeadTime: number | null;
  /** the best vendor has it (a cost from a vendor without stock still shows the margin) */
  bestVendorInStock: boolean;
  margin: number | null;
}

export const BULK_MAX = 500;

/** One row per part number pasted: our eBay stock, the cheapest vendor that has it, the margin. Exact numbers only. */
export async function bulkLookup(userId: Types.ObjectId | string, text: string): Promise<{ rows: BulkRow[]; skipped: number }> {
  const inputs = dedupe(
    String(text ?? "")
      .split(/[\r\n]+/)
      .flatMap((line) => splitPartNumbers(line)),
  );
  const list = inputs.slice(0, BULK_MAX);
  const norms = [...new Set(list.map(normPn))];
  const { ids, name } = await storesOf(userId);
  const vendors = await vendorsOf(userId);
  const [listings, items] = await Promise.all([
    ListingPart.find({ storeId: { $in: ids }, $or: [{ partNumbers: { $in: norms } }, { skuNorm: { $in: norms } }] })
      .select("storeId itemId title price quantity status url partNumbers skuNorm")
      .lean(),
    VendorItem.find({ userId, partNumbers: { $in: norms } }).select("vendorId sheetId partNumbers quantity inStock cost").limit(20000).lean(),
  ]);
  const sups = await suppliersFor(items as any[]);
  const rows = list.map((input): BulkRow => {
    const n = normPn(input);
    const ls = (listings as any[]).filter((l) => l.status === "active" && ((l.partNumbers ?? []).includes(n) || l.skuNorm === n));
    const live = ls.filter((l) => (l.quantity ?? 0) > 0);
    const best = live.sort((a, b) => a.price - b.price)[0] ?? ls[0];
    const vs = (items as any[]).filter((v) => (v.partNumbers ?? []).includes(n));
    const inStock = vs.filter((v) => vendorRowInStock(v, vendors.get(String(v.vendorId))?.noQuantityMeans));
    const byCost = (list: any[]) => list.filter((v) => v.cost != null).sort((a, b) => a.cost - b.cost)[0];
    const cheapest = byCost(inStock) ?? inStock[0] ?? byCost(vs);
    const vd = cheapest ? vendors.get(String(cheapest.vendorId)) : undefined;
    const sup = cheapest?.sheetId ? sups.get(String(cheapest.sheetId)) : undefined;
    const ebayQuantity = live.reduce((a, l) => a + (l.quantity ?? 0), 0);
    return {
      input,
      normalized: n,
      status: ebayQuantity > 0 ? "in_stock" : inStock.length ? "vendor" : "not_found",
      ebayListings: ls.length,
      ebayQuantity,
      ebayPrice: best?.price ?? null,
      ebayUrl: best?.url ?? "",
      ebayTitle: best?.title ?? "",
      storeName: best ? (name.get(String(best.storeId)) ?? "") : "",
      vendorRows: inStock.length,
      vendorQuantity: inStock.reduce((a, v) => a + Math.max(0, v.quantity ?? 0), 0),
      bestVendor: vd ? supplierLabel(vd.name, sup?.supplier ?? "") : "",
      bestVendorCost: cheapest?.cost ?? null,
      bestVendorLeadTime: sup?.leadTimeDays ?? vd?.leadTimeDays ?? null,
      bestVendorInStock: !!cheapest && inStock.includes(cheapest),
      margin: best?.price != null && cheapest?.cost != null ? Math.round((best.price - cheapest.cost) * 100) / 100 : null,
    };
  });
  return { rows, skipped: Math.max(0, inputs.length - list.length) };
}

// ---------------------------------------------------------------- price & margin

export interface MarginRow {
  storeName: string;
  itemId: string;
  title: string;
  url: string;
  price: number;
  quantity: number | null;
  partNumber: string;
  vendorName: string;
  vendorCost: number;
  vendorInStock: boolean;
  margin: number;
  marginPct: number;
}

/**
 * Our active listings next to the cheapest vendor cost for the same part number (vendors with stock first).
 * filter: all | negative (selling below cost) | low (under `lowPct`%) ; sort: margin_pct | margin | price
 */
export async function margins(userId: Types.ObjectId | string, opts: { filter?: string; sort?: string; page?: number; lowPct?: number; q?: string } = {}) {
  const { ids, name } = await storesOf(userId);
  const listingFilter: Record<string, unknown> = { storeId: { $in: ids }, status: "active", "partNumbers.0": { $exists: true } };
  if (opts.q?.trim()) listingFilter.title = { $regex: esc(opts.q.trim()), $options: "i" };
  const listings = await ListingPart.find(listingFilter).select("storeId itemId title url price quantity partNumbers partNumbersRaw").limit(10000).lean();
  const pns = [...new Set((listings as any[]).flatMap((l) => l.partNumbers as string[]))];
  const vendors = await vendorsOf(userId);
  const items = pns.length
    ? await VendorItem.find({ userId, partNumbers: { $in: pns }, cost: { $ne: null } }).select("vendorId sheetId partNumber partNumbers cost quantity inStock").limit(50000).lean()
    : [];
  const sups = await suppliersFor(items as any[]);
  const byPn = new Map<string, any[]>();
  for (const v of items as any[]) for (const p of v.partNumbers as string[]) (byPn.get(p) ?? byPn.set(p, []).get(p)!).push(v);

  const rows: MarginRow[] = [];
  for (const l of listings as any[]) {
    let best: any = null;
    let bestStock = false;
    let bestPn = "";
    for (const p of l.partNumbers as string[]) {
      for (const v of byPn.get(p) ?? []) {
        const stock = vendorRowInStock(v, vendors.get(String(v.vendorId))?.noQuantityMeans);
        // a vendor that has it beats a cheaper one that doesn't
        if (!best || (stock && !bestStock) || (stock === bestStock && v.cost < best.cost)) {
          best = v;
          bestStock = stock;
          bestPn = v.partNumber || p;
        }
      }
    }
    if (!best || !l.price) continue;
    const margin = Math.round((l.price - best.cost) * 100) / 100;
    rows.push({
      storeName: name.get(String(l.storeId)) ?? "", itemId: l.itemId, title: l.title, url: l.url, price: l.price, quantity: l.quantity,
      partNumber: bestPn,
      vendorName: supplierLabel(vendors.get(String(best.vendorId))?.name ?? "", best.sheetId ? (sups.get(String(best.sheetId))?.supplier ?? "") : ""),
      vendorCost: best.cost,
      vendorInStock: bestStock,
      margin, marginPct: Math.round((margin / l.price) * 1000) / 10,
    });
  }
  const lowPct = opts.lowPct ?? 15;
  const summary = {
    listingsChecked: listings.length,
    withVendorCost: rows.length,
    negative: rows.filter((r) => r.margin < 0).length,
    low: rows.filter((r) => r.margin >= 0 && r.marginPct < lowPct).length,
    avgMarginPct: rows.length ? Math.round((rows.reduce((a, r) => a + r.marginPct, 0) / rows.length) * 10) / 10 : null,
    lowPct,
  };
  let out = rows;
  if (opts.filter === "negative") out = rows.filter((r) => r.margin < 0);
  else if (opts.filter === "low") out = rows.filter((r) => r.marginPct < lowPct);
  const key = opts.sort === "margin" ? "margin" : opts.sort === "price" ? "price" : "marginPct";
  out.sort((a, b) => (key === "price" ? b.price - a.price : a[key] - b[key]));
  const page = Math.max(1, opts.page ?? 1);
  return { summary, total: out.length, page, pageSize: 100, rows: out.slice((page - 1) * 100, page * 100) };
}
