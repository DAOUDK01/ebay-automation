/**
 * The eBay side of Master Inventory: every listing of every connected account, indexed by part number,
 * with the quantity available and its eBay compatibility table.
 *
 * Runs as the "catalog" account module (after the Inventory module, which supplies quantities):
 *  1. index the listings the Inventory sync changed (title + SKU part numbers) - no eBay calls
 *  2. fill fitment/specifics for free from the optimizer's saved snapshots of listings it already read
 *  3. read up to CATALOG_DETAILS_PER_RUN full listings from eBay (GetItem) per run, oldest first,
 *     and at most CATALOG_DETAILS_PER_DAY in 24 hours over all stores: eBay allows the whole app about 5,000
 *     Trading calls a day, and orders, messages and the listing syncs need theirs
 */
import { ConnectionRejected } from "../lib/ebay/auth";
import { EbayRateLimited } from "../lib/ebay/trading";
import type { CompatRow, EbayItem } from "../lib/ebay/types";
import { Listing } from "../models/Listing";
import { Proposal } from "../models/Proposal";
import { Store, type StoreDocument } from "../models/Store";
import { InventoryItem } from "../modules/inventory/model";
import type { SyncContext, SyncResult } from "../modules/types";
import { ListingPart } from "./models";
import { dedupe, isPartNumberLike, listingPartNumbers, normPn } from "./partNumbers";

export const DETAILS_PER_RUN = Math.max(0, Number(process.env.CATALOG_DETAILS_PER_RUN ?? 40));
/** over all stores, in any 24 hours (40 every 15 minutes was 3,800 a day, and everything else got error 518) */
export const DETAILS_PER_DAY = Math.max(0, Number(process.env.CATALOG_DETAILS_PER_DAY ?? 1500));
/** every Customer Service account needs calls for its messages and stock: these reads give way (a search reads what it needs anyway) */
const PER_SERVICE_ACCOUNT = 100;
const MIN_PER_DAY = 500;
/** full listings are read again after this long, or as soon as their title changes */
export const DETAILS_MAX_AGE_DAYS = 30;
/** a listing eBay failed to return is tried again after this long */
const RETRY_AFTER_HOURS = 24;
export const MAX_COMPAT_ROWS = 1500;
const FIT = ["Year", "Make", "Model", "Trim", "Engine"] as const;

export const compactRows = (rows: CompatRow[] = []) =>
  rows
    .map((r) => Object.fromEntries(FIT.filter((f) => r[f]).map((f) => [f, String(r[f])])) as CompatRow)
    .filter((r) => r.Make || r.Model)
    .slice(0, MAX_COMPAT_ROWS);

/** Part numbers to index for a listing: its specifics' numbers first, then the title's. */
function numbers(title: string, specPns: string[]) {
  const raw = dedupe([...specPns, ...listingPartNumbers(title)]).slice(0, 30);
  return { partNumbersRaw: raw, partNumbers: raw.map(normPn) };
}

/** What a full listing (GetItem / optimizer snapshot) adds to the index. */
export function detailsFields(item: Pick<EbayItem, "title" | "itemSpecifics" | "condition"> & { compatibilityAll?: CompatRow[]; compatibilitySample?: CompatRow[] }) {
  const specPns = listingPartNumbers("", item.itemSpecifics ?? {});
  const compat = compactRows(item.compatibilityAll ?? item.compatibilitySample ?? []);
  return {
    specPartNumbers: specPns,
    ...numbers(item.title, specPns),
    condition: item.condition ?? "",
    brand: item.itemSpecifics?.Brand?.[0] ?? "",
    placement: (item.itemSpecifics?.["Placement on Vehicle"] ?? []).join(", ").slice(0, 120),
    compat,
    compatCount: compat.length,
    detailsTitle: item.title,
    detailsError: "",
  };
}

/** Step 1: one index row per listing that changed since `since`, from the Inventory module's stock snapshot (or the optimizer's list). */
async function indexListings(store: StoreDocument, since: Date | null): Promise<number> {
  type Row = { itemId: string; title: string; sku: string; url: string; imageUrl: string; price: number; currency: string; quantity: number | null; status: string };
  const save = async (rows: Row[]) => {
    const spec = new Map(
      (await ListingPart.find({ storeId: store._id, itemId: { $in: rows.map((r) => r.itemId) } }).select("itemId specPartNumbers").lean()).map((p: any) => [p.itemId, p.specPartNumbers ?? []]),
    );
    await ListingPart.bulkWrite(
      rows.map((r) => ({
        updateOne: {
          filter: { storeId: store._id, itemId: r.itemId },
          update: {
            $set: {
              userId: store.userId,
              ...r,
              url: r.url || `https://www.ebay.com/itm/${r.itemId}`,
              skuNorm: isPartNumberLike(r.sku) ? normPn(r.sku) : "",
              ...numbers(r.title, spec.get(r.itemId) ?? []),
            },
          },
          upsert: true,
        },
      })),
    );
  };
  // a store can have 200,000 listings: never hold them all at once
  const saveAll = async (docs: AsyncIterable<any>, row: (r: any) => Row) => {
    let n = 0;
    let rows: Row[] = [];
    for await (const d of docs) {
      rows.push(row(d));
      n++;
      if (rows.length === 1000) {
        await save(rows);
        rows = [];
      }
    }
    if (rows.length) await save(rows);
    return n;
  };
  if (await InventoryItem.exists({ storeId: store._id })) {
    return saveAll(
      InventoryItem.find({ storeId: store._id, ...(since ? { updatedAt: { $gte: since } } : {}) })
        .select("itemId title sku url imageUrl price currency quantityAvailable status")
        .lean()
        .cursor(),
      (r) => ({
        itemId: r.itemId, title: r.title ?? "", sku: r.sku ?? "", url: r.url ?? "", imageUrl: r.imageUrl ?? "",
        price: r.price ?? 0, currency: r.currency ?? "USD", quantity: r.quantityAvailable ?? 0, status: r.status ?? "active",
      }),
    );
  }
  return saveAll(Listing.find({ storeId: store._id }).select("itemId title sku imageUrl price active").lean().cursor(), (r) => ({
    itemId: r.itemId, title: r.title ?? "", sku: r.sku ?? "", url: `https://www.ebay.com/itm/${r.itemId}`, imageUrl: r.imageUrl ?? "",
    price: r.price ?? 0, currency: "USD", quantity: null, status: r.active ? "active" : "ended",
  }));
}

/** Step 2: listings the optimizer already read in full (its review snapshots) need no eBay call. */
async function fillFromSnapshots(store: StoreDocument): Promise<number> {
  const need = (await ListingPart.find({ storeId: store._id, detailsAt: null }).select("itemId").limit(2000).lean()).map((p) => p.itemId);
  let filled = 0;
  for (let i = 0; i < need.length; i += 200) {
    const snaps = await Proposal.find({ storeId: store._id, itemId: { $in: need.slice(i, i + 200) }, "before.itemSpecifics": { $exists: true } })
      .sort({ createdAt: -1 })
      .select("itemId createdAt before.title before.itemSpecifics before.condition before.compatibilityAll before.compatibilitySample")
      .lean();
    const latest = new Map<string, any>();
    for (const s of snaps) if (!latest.has(s.itemId)) latest.set(s.itemId, s);
    for (const [itemId, s] of latest) {
      await ListingPart.updateOne(
        { storeId: store._id, itemId, detailsAt: null },
        { $set: { ...detailsFields(s.before), detailsAt: s.createdAt ?? new Date() } },
      );
      filled++;
    }
  }
  return filled;
}

/** Read one listing in full from eBay and save its part numbers + fitment. */
export async function loadDetails(store: StoreDocument, trading: { getItem: (id: string) => Promise<EbayItem> }, itemId: string) {
  try {
    const item = await trading.getItem(itemId);
    await ListingPart.updateOne({ storeId: store._id, itemId }, { $set: { ...detailsFields(item), detailsAt: new Date() } });
    return true;
  } catch (e: any) {
    // not this listing's fault: don't mark it as failed
    if (e instanceof ConnectionRejected || e instanceof EbayRateLimited) throw e;
    const retryAt = new Date(Date.now() - (DETAILS_MAX_AGE_DAYS * 24 - RETRY_AFTER_HOURS) * 3600_000);
    await ListingPart.updateOne({ storeId: store._id, itemId }, { $set: { detailsAt: retryAt, detailsError: String(e?.message ?? e).slice(0, 300) } });
    return false;
  }
}

/** Active listings that need a fresh full read: never read, read for an older title, or read long ago. */
async function dueForDetails(store: StoreDocument, limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  const old = new Date(Date.now() - DETAILS_MAX_AGE_DAYS * 86400_000);
  const never = await ListingPart.find({ storeId: store._id, status: "active", detailsAt: null }).select("itemId").limit(limit).lean();
  if (never.length >= limit) return never.map((p) => p.itemId);
  const stale = await ListingPart.find({
    storeId: store._id,
    status: "active",
    detailsAt: { $ne: null },
    $or: [{ detailsAt: { $lt: old } }, { $expr: { $ne: ["$detailsTitle", "$title"] }, detailsError: "" }],
  })
    .sort({ detailsAt: 1 })
    .select("itemId")
    .limit(limit - never.length)
    .lean();
  return [...never, ...stale].map((p) => p.itemId);
}

async function detailsPerDay() {
  return Math.min(DETAILS_PER_DAY, Math.max(MIN_PER_DAY, DETAILS_PER_DAY - PER_SERVICE_ACCOUNT * (await Store.countDocuments({ purpose: "service" }))));
}

export async function syncCatalog(ctx: SyncContext, perRun = DETAILS_PER_RUN, perDay?: number): Promise<SyncResult> {
  const { store } = ctx;
  // only what changed since the last run (with some overlap for writes that were under way)
  const startedAt = new Date();
  const since = ctx.cursor?.indexedAt ? new Date(new Date(ctx.cursor.indexedAt).getTime() - 5 * 60_000) : null;
  const indexed = await indexListings(store, since);
  const fromSnapshots = await fillFromSnapshots(store);
  let read = 0;
  let limited = false;
  const today = await ListingPart.countDocuments({ detailsAt: { $gte: new Date(Date.now() - 86400_000) } });
  for (const itemId of await dueForDetails(store, Math.min(perRun, (perDay ?? (await detailsPerDay())) - today))) {
    try {
      if (await loadDetails(store, ctx.clients.trading, itemId)) read++;
    } catch (e) {
      if (!(e instanceof EbayRateLimited)) throw e;
      limited = true; // the index itself is up to date; the rest is read once eBay allows calls again
      break;
    }
  }
  const [withDetails, active] = await Promise.all([
    ListingPart.countDocuments({ storeId: store._id, status: "active", detailsAt: { $ne: null }, detailsError: "" }),
    ListingPart.countDocuments({ storeId: store._id, status: "active" }),
  ]);
  const extra = [fromSnapshots && `${fromSnapshots} from saved snapshots`, read && `${read} read from eBay`, limited && "stopped: eBay's daily call limit is used up"].filter(Boolean).join(", ");
  return {
    cursor: { indexedAt: startedAt.toISOString() },
    summary: `Master inventory: ${indexed} ${since ? "changed listings" : "listings"} indexed, ${withDetails}/${active} active with fitment details${extra ? ` (${extra})` : ""}`,
  };
}
