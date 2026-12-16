/** Master Inventory search: is a part available (our eBay listings + vendors) and what does it fit? */
import type { Types } from "mongoose";
import { groupFitment } from "../lib/description";
import type { CompatRow } from "../lib/ebay/types";
import { Store } from "../models/Store";
import { parseVehicle, rowFits, textFits } from "./fitmentCheck";
import { ListingPart, PartResearch, Vendor, VendorItem } from "./models";
import { isLetterCode, isPartNumberLike, normPn } from "./partNumbers";
import { makeRegex, MAKE_ALIASES, PART_SYNONYMS, partRegex } from "./synonyms";
import { suppliersFor, supplierLabel } from "./suppliers";

/** a vendor row counts as available: a quantity above 0, "in stock", or no stock info at a vendor whose sheet lists what it has */
export const vendorRowInStock = (d: { quantity?: number | null; inStock?: boolean | null }, noQuantityMeans = "in_stock") =>
  (d.quantity ?? 0) > 0 || d.inStock === true || (d.quantity == null && d.inStock == null && noQuantityMeans !== "unknown");

/**
 * Keyword search conditions: multi-word part names ("tail light") stay one unit and match every way of writing the
 * part ("lamp, tail", "taillamp"); makes match their aliases ("chevy"); years are left to the vehicle check.
 */
export function keywordConditions(query: string): RegExp[] {
  let rest = ` ${String(query ?? "").toLowerCase()} `;
  const out: RegExp[] = [];
  const forms = Object.entries(PART_SYNONYMS)
    .flatMap(([canon, list]) => [canon, ...list])
    .filter((f) => f.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const f of forms) {
    const rx = new RegExp(`(^|[^a-z\\u0600-\\u06ff])${esc(f).replace(/\\? /g, "[\\s-]?")}s?(?=[^a-z\\u0600-\\u06ff]|$)`, "i");
    if (rx.test(rest)) {
      out.push(partRegex([f])!);
      rest = rest.replace(rx, "$1 ");
    }
  }
  for (const w of rest.split(/[\s,]+/).filter((x) => x.length >= 2).slice(0, 6)) {
    if (/^(19|20)\d\d$/.test(w)) continue; // years: the vehicle check / fitment decides
    out.push(MAKE_ALIASES[w] ? makeRegex(w)! : new RegExp(`(?:^|[^a-z0-9])${esc(w)}`, "i"));
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LIMIT = 60;

export type MatchKind = "exact" | "related" | "partial" | "keyword";

export interface ListingHit {
  source: "ebay";
  match: MatchKind;
  /** the part number that matched ("related": the other number it shares with an exact match) */
  via: string;
  storeId: string;
  storeName: string;
  itemId: string;
  title: string;
  sku: string;
  url: string;
  imageUrl: string;
  price: number;
  currency: string;
  quantity: number | null;
  status: string;
  condition: string;
  brand: string;
  partNumbers: string[];
  compatCount: number;
  detailsLoaded: boolean;
  fits?: boolean | null;
}

export interface VendorHit {
  source: "vendor";
  match: MatchKind;
  via: string;
  vendorId: string;
  vendorName: string;
  /** the supplier (sheet) inside a group vendor, "" when the vendor has one sheet */
  supplier: string;
  sheetId: string;
  /** the supplier's lead time, else the vendor's */
  leadTimeDays: number | null;
  id: string;
  partNumber: string;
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
  updatedAt: Date;
  fits?: boolean | null;
}

export type Fits = "yes" | "likely" | "no" | "unknown";

export interface SearchResult {
  query: string;
  kind: "part_number" | "keywords";
  normalized: string;
  listings: ListingHit[];
  vendorItems: VendorHit[];
  availability: {
    ebayQuantity: number;
    ebayListings: number;
    vendorQuantity: number;
    /** vendor rows that say "in stock" without a number */
    vendorInStockNoCount: number;
    vendors: number;
  };
  compatibility: {
    vehicles: { vehicle: string; years: string; count: number }[];
    rowCount: number;
    /** listings whose eBay fitment table was used */
    fromListings: number;
    vendorText: { vendorName: string; partNumber: string; text: string }[];
  };
  vehicle: null | { text: string; fits: Fits; reason: string; matches: CompatRow[] };
  research: any;
  /** listings matched that haven't been read in full yet (no fitment table known) */
  missingDetails: number;
}

const isRelevant = (q: string) => (isPartNumberLike(q) || isLetterCode(q)) && normPn(q).length >= 4;

export async function searchParts(userId: Types.ObjectId | string, q: string, vehicleText = ""): Promise<SearchResult> {
  const query = String(q ?? "").trim().slice(0, 120);
  const norm = normPn(query);
  const stores = await Store.find({ userId }).select("_id name ebayUserId").lean();
  const storeName = new Map(stores.map((s) => [String(s._id), s.name || s.ebayUserId]));
  const storeIds = stores.map((s) => s._id);
  const vendors = await Vendor.find({ userId }).select("_id name leadTimeDays noQuantityMeans").lean();
  const vendorOf = new Map(vendors.map((v) => [String(v._id), v]));
  const L = (filter: Record<string, unknown>) => ListingPart.find({ storeId: { $in: storeIds }, ...filter }).sort({ status: 1, quantity: -1 }).limit(LIMIT).lean();
  const V = (filter: Record<string, unknown>) => VendorItem.find({ userId, ...filter }).limit(LIMIT).lean();

  const listings = new Map<string, { doc: any; match: MatchKind; via: string }>();
  const items = new Map<string, { doc: any; match: MatchKind; via: string }>();
  const addL = (docs: any[], match: MatchKind, via: (d: any) => string) => docs.forEach((d) => !listings.has(`${d.storeId}:${d.itemId}`) && listings.set(`${d.storeId}:${d.itemId}`, { doc: d, match, via: via(d) }));
  const addV = (docs: any[], match: MatchKind, via: (d: any) => string) => docs.forEach((d) => !items.has(String(d._id)) && items.set(String(d._id), { doc: d, match, via: via(d) }));

  let research: any = null;
  const kind = isRelevant(query) ? "part_number" : "keywords";
  if (kind === "part_number") {
    addL(await L({ $or: [{ partNumbers: norm }, { skuNorm: norm }] }), "exact", () => norm);
    addV(await V({ partNumbers: norm }), "exact", () => norm);
    research = await PartResearch.findOne({ userId, norm }).lean();
    // the same part under other numbers: interchange numbers on our listings / vendor rows / from research
    const related = new Set<string>([
      ...[...listings.values()].flatMap((l) => l.doc.partNumbers ?? []),
      ...[...items.values()].flatMap((i) => i.doc.partNumbers ?? []),
      ...((research?.interchange as string[]) ?? []),
    ]);
    related.delete(norm);
    const rel = [...related].filter((n) => n.length >= 5).slice(0, 40);
    if (rel.length) {
      const pick = (pns: string[]) => pns.find((p) => rel.includes(p)) ?? "";
      addL(await L({ partNumbers: { $in: rel } }), "related", (d) => pick(d.partNumbers));
      addV(await V({ partNumbers: { $in: rel } }), "related", (d) => pick(d.partNumbers));
      // second step: numbers those rows add (A = B on one listing, B = C on a vendor row -> A = C)
      const known = new Set([norm, ...rel]);
      const hop2 = [...new Set([...listings.values(), ...items.values()].flatMap((x) => (x.doc.partNumbers ?? []) as string[]))]
        .filter((n) => n.length >= 5 && !known.has(n))
        .slice(0, 40);
      if (hop2.length) {
        const pick2 = (pns: string[]) => pns.find((p) => hop2.includes(p)) ?? "";
        addL(await L({ partNumbers: { $in: hop2 } }), "related", (d) => pick2(d.partNumbers));
        addV(await V({ partNumbers: { $in: hop2 } }), "related", (d) => pick2(d.partNumbers));
      }
    }
    // nothing under this exact number: numbers that start with it ("12345" -> "12345A")
    if (!listings.size && !items.size && norm.length >= 5) {
      const prefix = new RegExp(`^${esc(norm)}`);
      addL(await L({ partNumbers: prefix }), "partial", (d) => d.partNumbers.find((p: string) => prefix.test(p)) ?? "");
      addV(await V({ partNumbers: prefix }), "partial", (d) => d.partNumbers.find((p: string) => prefix.test(p)) ?? "");
    }
  }
  if (kind === "keywords" || (!listings.size && !items.size)) {
    const conds = keywordConditions(query);
    if (conds.length) {
      // listings: in the title, or (makes / models) in the eBay fitment table; vendor rows: in the title or fitment text
      addL(await L({ $and: conds.map((rx) => ({ $or: [{ title: rx }, { "compat.Make": rx }, { "compat.Model": rx }] })) }), "keyword", () => "");
      addV(await V({ $and: conds.map((rx) => ({ $or: [{ title: rx }, { fitment: rx }] })) }), "keyword", () => "");
    }
  }

  const vehicle = parseVehicle(vehicleText);
  const listingHits: ListingHit[] = [...listings.values()].map(({ doc: d, match, via }) => ({
    source: "ebay",
    match,
    via,
    storeId: String(d.storeId),
    storeName: storeName.get(String(d.storeId)) ?? "",
    itemId: d.itemId,
    title: d.title,
    sku: d.sku,
    url: d.url,
    imageUrl: d.imageUrl,
    price: d.price,
    currency: d.currency,
    quantity: d.quantity ?? null,
    status: d.status,
    condition: d.condition,
    brand: d.brand,
    partNumbers: d.partNumbersRaw ?? [],
    compatCount: d.compatCount ?? 0,
    detailsLoaded: !!d.detailsAt && !d.detailsError,
    fits: vehicle && d.compatCount ? (d.compat as CompatRow[]).some((r) => rowFits(r, vehicle)) : null,
  }));
  const suppliers = await suppliersFor([...items.values()].map((x) => x.doc));
  const vendorHits: VendorHit[] = [...items.values()].map(({ doc: d, match, via }) => {
    const v = vendorOf.get(String(d.vendorId));
    const sup = d.sheetId ? suppliers.get(String(d.sheetId)) : undefined;
    return {
      source: "vendor",
      match,
      via,
      vendorId: String(d.vendorId),
      vendorName: v?.name ?? "",
      supplier: sup?.supplier ?? "",
      sheetId: d.sheetId ? String(d.sheetId) : "",
      leadTimeDays: sup?.leadTimeDays ?? v?.leadTimeDays ?? null,
      id: String(d._id),
      partNumber: d.partNumber,
      altPartNumbers: d.altPartNumbers ?? [],
      title: d.title,
      brand: d.brand,
      condition: d.condition,
      quantity: d.quantity,
      inStock: vendorRowInStock(d, v?.noQuantityMeans),
      cost: d.cost,
      price: d.price,
      location: d.location,
      fitment: d.fitment,
      vendorSku: d.vendorSku,
      updatedAt: d.updatedAt,
      fits: vehicle && d.fitment ? textFits(d.fitment, vehicle) : null,
    };
  });
  const order: Record<MatchKind, number> = { exact: 0, related: 1, partial: 2, keyword: 3 };
  const inStockFirst = (q: number | null, active = true) => (active && (q ?? 0) > 0 ? 0 : 1);
  listingHits.sort((a, b) => order[a.match] - order[b.match] || inStockFirst(a.quantity, a.status === "active") - inStockFirst(b.quantity, b.status === "active") || (b.quantity ?? 0) - (a.quantity ?? 0));
  vendorHits.sort((a, b) => order[a.match] - order[b.match] || inStockFirst(a.quantity ?? (a.inStock ? 1 : 0)) - inStockFirst(b.quantity ?? (b.inStock ? 1 : 0)));

  // availability and fitment count only the part asked for (exact + same-part numbers), not loose matches
  const hasSamePart = [...listingHits, ...vendorHits].some((h) => h.match === "exact" || h.match === "related");
  const strong = (m: MatchKind) => !hasSamePart || m === "exact" || m === "related";
  const liveL = listingHits.filter((h) => strong(h.match) && h.status === "active");
  const liveV = vendorHits.filter((h) => strong(h.match));
  const docsUsed = [...listings.values()].filter((l) => strong(l.match) && l.doc.compatCount);
  const rows: CompatRow[] = [];
  const seen = new Set<string>();
  for (const l of docsUsed) {
    for (const r of l.doc.compat as CompatRow[]) {
      const k = `${r.Year}|${r.Make}|${r.Model}|${r.Trim ?? ""}|${r.Engine ?? ""}`.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        rows.push(r);
      }
    }
  }
  const vendorText = liveV.filter((h) => h.fitment).slice(0, 20).map((h) => ({ vendorName: supplierLabel(h.vendorName, h.supplier), partNumber: h.partNumber, text: h.fitment }));

  let vehicleOut: SearchResult["vehicle"] = null;
  if (vehicle) {
    const matches = rows.filter((r) => rowFits(r, vehicle));
    const researchRows: CompatRow[] = ((research?.vehicles as any[]) ?? []).map((v) => v.row ?? v);
    const researchFit = researchRows.some((r) => rowFits(r, vehicle)) ||
      ((research?.result?.fitment as any[]) ?? []).some((f) => textFits(`${f.years} ${f.make} ${f.model}`, vehicle));
    let fits: Fits = "unknown";
    let reason = "No fitment information for this part yet.";
    if (matches.length) {
      fits = "yes";
      reason = `Listed for this vehicle in eBay's compatibility table of our listing${docsUsed.length > 1 ? "s" : ""}.`;
    } else if (vendorText.some((t) => textFits(t.text, vehicle))) {
      fits = "likely";
      reason = "A vendor sheet's fitment text mentions this vehicle - check the details.";
    } else if (researchFit) {
      fits = "likely";
      reason = "Found in the research (other eBay listings / Claude) - not in our own listing's table.";
    } else if (rows.length || vendorText.length) {
      fits = "no";
      reason = `Not in the fitment we have (${rows.length} vehicle rows${vendorText.length ? " + vendor notes" : ""}).`;
    }
    vehicleOut = { text: vehicle.text, fits, reason, matches: matches.slice(0, 50) };
  }

  return {
    query,
    kind,
    normalized: norm,
    listings: listingHits,
    vendorItems: vendorHits,
    availability: {
      ebayQuantity: liveL.reduce((a, h) => a + Math.max(0, h.quantity ?? 0), 0),
      ebayListings: liveL.length,
      vendorQuantity: liveV.reduce((a, h) => a + Math.max(0, h.quantity ?? 0), 0),
      vendorInStockNoCount: liveV.filter((h) => h.quantity === null && h.inStock).length,
      vendors: new Set(liveV.filter((h) => (h.quantity ?? 0) > 0 || h.inStock).map((h) => h.vendorId)).size,
    },
    compatibility: { vehicles: groupFitment(rows), rowCount: rows.length, fromListings: docsUsed.length, vendorText },
    vehicle: vehicleOut,
    research,
    missingDetails: listingHits.filter((h) => strong(h.match) && h.status === "active" && !h.detailsLoaded).length,
  };
}
