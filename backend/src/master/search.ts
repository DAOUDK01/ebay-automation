/** Master Inventory search: is a part available (our eBay listings + vendors) and what does it fit? */
import type { Types } from "mongoose";
import { groupFitment } from "../lib/description";
import type { CompatRow } from "../lib/ebay/types";
import { ConnectionRejected } from "../lib/ebay/auth";
import { clientsFor } from "../lib/ebay/sell";
import { logger } from "../lib/logger";
import { Store, type StoreDocument } from "../models/Store";
import { loadDetails } from "./catalog";
import { parseVehicle, rowFitsHow, textFitsHow, type RowFit } from "./fitmentCheck";
import { ListingPart, PartResearch, Vendor, VendorItem } from "./models";
import { isLetterCode, isPartNumberLike, normPn } from "./partNumbers";
import { positionConflict, positionLabel, positionsOf, POSITION_WORDS, type Pos } from "./position";
import { splitInterchange } from "./research";
import { makeRegex, MAKE_ALIASES, PART_SYNONYMS, partRegex } from "./synonyms";
import { suppliersFor, supplierLabel } from "./suppliers";
import { decodeVin, findVin, vinText, type DecodedVin } from "./vin";

/** at most this many listings are read from eBay during one search (the rest wait for the background sync) */
export const ON_DEMAND_DETAILS = 6;

/** Swappable in tests. */
export const searchDeps = {
  /** read one of our listings in full from eBay now (fitment table + specifics); false = never during a search */
  loadDetails: async (storeId: string, itemId: string): Promise<boolean> => {
    const store = (await Store.findById(storeId)) as StoreDocument | null;
    return store ? loadDetails(store, clientsFor(store).trading, itemId) : false;
  },
  onDemand: true,
};

/** a vendor row counts as available: a quantity above 0, "in stock", or no stock info at a vendor whose sheet lists what it has */
export const vendorRowInStock = (d: { quantity?: number | null; inStock?: boolean | null }, noQuantityMeans = "in_stock") =>
  (d.quantity ?? 0) > 0 || d.inStock === true || (d.quantity == null && d.inStock == null && noQuantityMeans !== "unknown");

/**
 * Keyword search conditions: multi-word part names ("tail light") stay one unit and match every way of writing the
 * part ("lamp, tail", "taillamp"); makes match their aliases ("chevy"); years are left to the vehicle check.
 */
export function keywordConditions(query: string): RegExp[] {
  // part names first, on the words as typed: some hold a position word ("rear light", "فانوس خلفي" = tail lamp)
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
  // then the words that only say where the part goes: matched as a position, not as title words
  rest = rest.replace(POSITION_WORDS, " ");
  for (const w of rest.split(/[\s,]+/).filter((x) => x.length >= 2).slice(0, 6)) {
    if (/^(19|20)\d\d$/.test(w)) continue; // years: the vehicle check / fitment decides
    out.push(MAKE_ALIASES[w] ? makeRegex(w)! : new RegExp(`(?:^|[^a-z0-9])${esc(w)}`, "i"));
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LIMIT = 60;

/** "possible": shares a number only Claude named (or with low confidence) - shown, never counted as the part */
export type MatchKind = "exact" | "related" | "possible" | "partial" | "keyword";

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
  /** why it only probably fits ("the GCC Sunny is sold in the US as the Nissan Versa") */
  fitNote?: string;
  /** where the part goes ("front left"), "" when unknown */
  position: string;
  /** the customer asked for another side / position ("asked for left, this is right") */
  positionConflict: string;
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
  fitNote?: string;
  position: string;
  positionConflict: string;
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
  vehicle: null | { text: string; fits: Fits; reason: string; matches: CompatRow[]; vin?: DecodedVin | null; position?: string };
  research: any;
  /** listings matched that haven't been read in full yet (no fitment table known) */
  missingDetails: number;
  /** listings read from eBay during this search */
  readNow: number;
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
    // research numbers: only ones seen on eBay listings / our data count as the same part
    const ix = research ? splitInterchange(research.result as any, norm, (research.interchange as string[]) ?? []) : { trusted: [], unverified: [] };
    // the same part under other numbers: interchange numbers on our listings / vendor rows / trusted research
    const related = new Set<string>([
      ...[...listings.values()].flatMap((l) => l.doc.partNumbers ?? []),
      ...[...items.values()].flatMap((i) => i.doc.partNumbers ?? []),
      ...ix.trusted,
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
    // numbers only Claude named: shown as "possible", not followed further
    const unverified = ix.unverified.filter((n) => !related.has(n)).slice(0, 20);
    if (unverified.length) {
      const pickU = (pns: string[]) => pns.find((p) => unverified.includes(p)) ?? "";
      addL(await L({ partNumbers: { $in: unverified } }), "possible", (d) => pickU(d.partNumbers));
      addV(await V({ partNumbers: { $in: unverified } }), "possible", (d) => pickU(d.partNumbers));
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

  // a VIN instead of (or with) the car: decoded into year / make / model / engine
  let vin: DecodedVin | null = null;
  const vinIn = findVin(vehicleText);
  if (vinIn) {
    vin = await decodeVin(vinIn).catch(() => null);
    const rest = vehicleText.replace(new RegExp(vinIn, "i"), " ").trim();
    if (vin) vehicleText = [vinText(vin), rest].filter(Boolean).join(" ");
  }
  const vehicle = parseVehicle(vehicleText);
  // the side / position asked for, in the search or with the car ("left headlight", "civic front")
  const want = positionsOf(`${query} ${vehicleText}`);

  // listings we'd answer with but haven't read in full yet: read a few from eBay now
  let readNow = 0;
  if (searchDeps.onDemand) {
    const due = [...listings.values()]
      .filter((l) => l.doc.status === "active" && !l.doc.detailsAt && (l.match === "exact" || l.match === "related" || (vehicle && l.match === "keyword")))
      .slice(0, ON_DEMAND_DETAILS);
    readNow = await readListingsNow(due.map((l) => l.doc));
    if (due.length) {
      const fresh = await ListingPart.find({ _id: { $in: due.map((l) => l.doc._id) } }).lean();
      for (const f of fresh as any[]) {
        const k = `${f.storeId}:${f.itemId}`;
        const l = listings.get(k);
        if (l) l.doc = f;
      }
    }
  }

  const fitOf = (rows: CompatRow[]): RowFit | null => {
    if (!vehicle || !rows?.length) return null;
    let best: RowFit | null = null;
    for (const r of rows) {
      const f = rowFitsHow(r, vehicle);
      if (f?.how === "yes") return f;
      if (f && !best) best = f;
    }
    return best;
  };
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
    ...(() => {
      if (!vehicle || !d.compatCount) return { fits: null };
      const f = fitOf(d.compat as CompatRow[]);
      return { fits: !!f, fitNote: f?.how === "likely" ? f.note : "" };
    })(),
    ...posFields(`${d.title} ${d.placement ?? ""}`, want),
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
      ...(() => {
        // the car is often only in the title ("2012-2019 Nissan Versa Left Tail Light", fitment "2019 Nissan")
        const text = [d.fitment, d.title].filter(Boolean).join("\n");
        if (!vehicle || !text) return { fits: null };
        const f = textFitsHow(text, vehicle);
        return { fits: !!f, fitNote: f?.how === "likely" ? f.note : "" };
      })(),
      ...posFields(`${d.title ?? ""} ${d.fitment ?? ""}`, want),
    };
  });
  const order: Record<MatchKind, number> = { exact: 0, related: 1, possible: 2, partial: 3, keyword: 4 };
  const inStockFirst = (q: number | null, active = true) => (active && (q ?? 0) > 0 ? 0 : 1);
  // the wrong side / position goes last within its group
  const sideLast = (h: { positionConflict: string }) => (h.positionConflict ? 1 : 0);
  listingHits.sort((a, b) => order[a.match] - order[b.match] || sideLast(a) - sideLast(b) || inStockFirst(a.quantity, a.status === "active") - inStockFirst(b.quantity, b.status === "active") || (b.quantity ?? 0) - (a.quantity ?? 0));
  vendorHits.sort((a, b) => order[a.match] - order[b.match] || sideLast(a) - sideLast(b) || inStockFirst(a.quantity ?? (a.inStock ? 1 : 0)) - inStockFirst(b.quantity ?? (b.inStock ? 1 : 0)));

  // availability and fitment count only the part asked for (exact + same-part numbers), not loose matches
  const hasSamePart = [...listingHits, ...vendorHits].some((h) => h.match === "exact" || h.match === "related");
  const strong = (m: MatchKind) => !hasSamePart || m === "exact" || m === "related";
  const liveL = listingHits.filter((h) => strong(h.match) && h.status === "active" && !h.positionConflict);
  const liveV = vendorHits.filter((h) => strong(h.match) && !h.positionConflict);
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
    const fitsRows = rows.map((r) => ({ r, f: rowFitsHow(r, vehicle) })).filter((x) => x.f);
    const exact = fitsRows.filter((x) => x.f!.how === "yes");
    const other = fitsRows.filter((x) => x.f!.how === "likely");
    const researchRows: CompatRow[] = ((research?.vehicles as any[]) ?? []).map((v) => v.row ?? v);
    const researchFit = researchRows.some((r) => rowFitsHow(r, vehicle)) ||
      ((research?.result?.fitment as any[]) ?? []).some((f) => textFitsHow(`${f.years} ${f.make} ${f.model}`, vehicle));
    // vendor rows of the part itself (fitment column or title) that name this car
    const vendorFit = liveV.filter((h) => h.fits).map((h) => ({ how: h.fitNote ? "likely" : "yes", note: h.fitNote ?? "" }) as RowFit);
    let fits: Fits = "unknown";
    let reason = "No fitment information for this part yet.";
    let matches = exact.map((x) => x.r);
    if (exact.length) {
      fits = "yes";
      reason = `Listed for this vehicle in eBay's compatibility table of our listing${docsUsed.length > 1 ? "s" : ""}.`;
    } else if (other.length) {
      fits = "likely";
      reason = `Listed for the ${other[0].r.Make} ${other[0].r.Model}: ${other[0].f!.note}.`;
      matches = other.map((x) => x.r);
    } else if (vendorFit.some((f) => f.how === "yes")) {
      fits = "likely";
      reason = "A vendor row for this part names this vehicle (fitment or title) - check the details.";
    } else if (vendorFit.length) {
      fits = "likely";
      reason = `A vendor sheet lists it under another name of this car: ${vendorFit[0].note}.`;
    } else if (researchFit) {
      fits = "likely";
      reason = "Found in the research (other eBay listings / Claude) - not in our own listing's table.";
    } else if (rows.length || liveV.some((h) => h.fits === false)) {
      fits = "no";
      reason = `Not in the fitment we have (${rows.length} vehicle rows${vendorText.length ? " + vendor notes" : ""}).`;
    }
    if (vin?.note) reason += ` VIN: ${vin.note}`;
    vehicleOut = { text: vehicle.text, fits, reason, matches: matches.slice(0, 50), vin, position: positionLabel(want) };
  } else if (vin) {
    vehicleOut = { text: vin.vin, fits: "unknown", reason: `Couldn't read the car from this VIN. ${vin.note}`, matches: [], vin, position: positionLabel(want) };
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
    readNow,
  };
}

/** where a part goes, and whether that's what was asked for */
function posFields(text: string, want: Set<Pos>) {
  const have = positionsOf(text);
  return { position: positionLabel(have), positionConflict: want.size ? positionConflict(want, have) : "" };
}

/**
 * Read listings in full from eBay now (a few, at most 3 at a time, within ~12 seconds): their fitment table is
 * what the answer needs. A listing that fails is left for the background sync (which retries it).
 */
async function readListingsNow(docs: any[]): Promise<number> {
  if (!docs.length) return 0;
  let done = 0;
  const queue = [...docs];
  const work = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      try {
        if (await searchDeps.loadDetails(String(d.storeId), d.itemId)) done++;
      } catch (e: any) {
        if (!(e instanceof ConnectionRejected)) logger.warn(`search: couldn't read listing ${d.itemId} now: ${e?.message ?? e}`);
        queue.length = 0;
      }
    }
  };
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all([work(), work(), work()]), new Promise((r) => (timer = setTimeout(r, 12_000)))]);
  clearTimeout(timer);
  return done;
}
