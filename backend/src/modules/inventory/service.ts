/** Inventory sync, counts and tab filters. */
import type { Types } from "mongoose";
import type { StoreDocument } from "../../models/Store";
import type { Counts, SyncContext, SyncResult } from "../types";
import { SELLING_CAP } from "../../lib/ebay/sellerList";
import { Listing } from "../../models/Listing";
import { ListingRead } from "../../models/ListingRead";
import { finishRead, readNextPart } from "../../services/listingRead";
import { mergeLists, sellingList } from "./ebay";
import { InventoryItem, InventorySettings, inventorySettings } from "./model";

/** Background full reads at most this often (account sync itself can run every 5 minutes). */
export const INVENTORY_EVERY_MIN = 240;
/** A complete active list this much smaller than what we have as active is not believed (see syncInventory). */
export const COLLAPSE_MIN = 100;
export const COLLAPSE_SHARE = 0.5;
/** A full read takes ~2 minutes for 8,000 listings; ~25,000 (125 pages, then saving them) needs well over 10. */
export const INVENTORY_TIME_LIMIT_MIN = 20;

export const TABS = ["out", "low", "active", "ended"] as const;
export type Tab = (typeof TABS)[number];

/** Mongo filter for one inventory tab. Out of stock = 0 available; low = 1..threshold. */
export function tabFilter(storeId: Types.ObjectId, tab: Tab, threshold: number): Record<string, any> {
  switch (tab) {
    case "out":
      return { storeId, status: "active", quantityAvailable: { $lte: 0 } };
    case "low":
      return { storeId, status: "active", quantityAvailable: { $gt: 0, $lte: threshold } };
    case "ended":
      return { storeId, status: { $in: ["ended", "unsold"] } };
    default:
      return { storeId, status: "active" };
  }
}

/**
 * A full read of the three lists: ~41 GetMyeBaySelling pages for 8,000 active listings, so it runs at most every
 * `INVENTORY_EVERY_MIN` from the background (index.ts); a manual refresh runs it at once.
 */
export async function syncInventory(ctx: SyncContext): Promise<SyncResult> {
  const { store } = ctx;
  const t = ctx.clients.trading;
  if (await ListingRead.exists({ storeId: store._id })) return syncLargeStore(ctx);
  const active = await sellingList(t, "ActiveList");
  if (active.capped) return syncLargeStore(ctx);
  const unsold = await sellingList(t, "UnsoldList");
  const sold = await sellingList(t, "SoldList");
  // only a whole, consistent active list may tell us a listing is no longer live
  let activeKnown = active.complete && active.missing === 0;
  // ...and not one that suddenly has far fewer listings than we know are live (eBay once answered "no active
  // listings" for a seller with 25,000): end them only after a later read says the same
  const wereActive = await InventoryItem.countDocuments({ storeId: store._id, status: "active" });
  const shrank = activeKnown && wereActive >= COLLAPSE_MIN && active.rows.length < wereActive * COLLAPSE_SHARE;
  const { collapseCount } = await inventorySettings(store._id);
  // the read before this one came back just as small: the seller really ended them
  const confirmed = shrank && collapseCount != null && Math.abs(active.rows.length - collapseCount) <= Math.max(10, collapseCount * 0.05);
  const collapse = shrank && !confirmed;
  await InventorySettings.updateOne({ storeId: store._id }, { $set: { collapseCount: collapse ? active.rows.length : null } });
  if (collapse) activeKnown = false;
  let rows = mergeLists(active.rows, unsold.rows, sold.rows);
  if (!activeKnown) {
    // an item on a page we didn't get may still be live: the unsold/sold lists must not mark it ended
    const live = new Set<string>(await InventoryItem.distinct("itemId", { storeId: store._id, status: "active" }));
    rows = rows.filter((r) => r.status === "active" || !live.has(r.itemId));
  }
  const now = new Date();
  if (rows.length) {
    await InventoryItem.bulkWrite(
      rows.map((r) => ({
        updateOne: { filter: { storeId: store._id, itemId: r.itemId }, update: { $set: { ...r, lastSyncedAt: now } }, upsert: true },
      })),
    );
  }
  if (store.purpose === "service") await saveAsListings(store._id, rows, now);
  // was active here but eBay no longer lists it as active (ended elsewhere, or older than the 60-day lists)
  const gone = activeKnown
    ? await InventoryItem.updateMany(
        {
          storeId: store._id,
          status: "active",
          $or: [{ lastSyncedAt: { $lt: now } }, { lastSyncedAt: null }],
        },
        { $set: { status: "ended", quantityAvailable: 0 } },
      )
    : null;
  if (activeKnown && store.purpose === "service") await Listing.updateMany({ storeId: store._id, active: true, lastSyncedAt: { $lt: now } }, { $set: { active: false } });
  const read = active.rows.length;
  if (collapse) {
    throw new Error(
      `Inventory: eBay's active list has ${read} listings but ${wereActive} were active - looks like an eBay glitch, ` +
        `so nothing was marked ended; the next refresh checks again`,
    );
  }
  if (!active.complete) {
    // saved what came back; fail the run so it is retried soon and the reason shows on the sync status
    throw new Error(
      `Inventory: eBay's active list broke off at page ${active.calls} of ${active.totalPages || "?"} ` +
        `(${read} of ${active.total || "?"} active listings read) - saved those, marked nothing ended`,
    );
  }
  const { lowStockThreshold } = await inventorySettings(store._id);
  const low = await InventoryItem.countDocuments({ storeId: store._id, status: "active", quantityAvailable: { $lte: lowStockThreshold } });
  const calls = active.calls + unsold.calls + sold.calls;
  return {
    summary:
      `Inventory: ${read} active (${low} low/out of stock), ${unsold.rows.length} unsold, ${sold.rows.length} sold` +
      (gone?.modifiedCount ? `, ${gone.modifiedCount} ended` : "") +
      (activeKnown ? "" : ` (${active.missing} listings changed while reading - ended ones are checked next time)`) +
      ` · ${calls} eBay calls`,
  };
}

/** A Customer Service account has no optimizer sync: its listing pages are filled from this read, without more eBay calls. */
async function saveAsListings(storeId: Types.ObjectId, rows: ReturnType<typeof mergeLists>, now: Date) {
  if (!rows.length) return;
  await Listing.bulkWrite(
    rows.map((r) => ({
      updateOne: {
        filter: { storeId, itemId: r.itemId },
        update: {
          $set: {
            title: r.title, sku: r.sku, price: r.price, quantitySold: r.quantitySold, watchCount: r.watchers,
            listingType: r.listingType, imageUrl: r.imageUrl, active: r.status === "active", lastSyncedAt: now,
          },
        },
        upsert: true,
      },
    })),
  );
}

/**
 * More than 25,000 active listings: one part of the daily full read, or its end (then also the unsold and sold lists).
 * `nextAt` makes the next account sync carry on right away.
 */
async function syncLargeStore({ store, clients }: SyncContext): Promise<SyncResult> {
  const part = await readNextPart(store, clients.trading);
  const n = (x: number) => x.toLocaleString("en-US");
  if (part.idle) {
    return { nextAt: part.nextAt, summary: `Inventory: all ${n(part.read.lastTotal)} active listings read on ${part.read.finishedAt!.toISOString().slice(0, 16).replace("T", " ")} UTC; read again once a day` };
  }
  if (!part.allRead) {
    const of = part.read.lastTotal ? ` of about ${n(part.read.lastTotal)}` : "";
    return { nextAt: part.nextAt, summary: `Inventory: reading all active listings in parts - ${n(part.read.read)}${of} so far · ${part.calls} eBay calls` };
  }
  const t = clients.trading;
  const unsold = await sellingList(t, "UnsoldList");
  const sold = await sellingList(t, "SoldList");
  const done = await finishRead(store, part.read);
  // these lists only add detail to what isn't active: a sold listing can still have stock
  const live = new Set<string>();
  const rows = mergeLists([], unsold.rows, sold.rows);
  for (let i = 0; i < rows.length; i += 5000) {
    const ids = rows.slice(i, i + 5000).map((r) => r.itemId);
    for (const x of await InventoryItem.find({ storeId: store._id, status: "active", itemId: { $in: ids } }).select("itemId").lean()) live.add(x.itemId);
  }
  const ended = rows.filter((r) => !live.has(r.itemId));
  const now = new Date();
  if (ended.length) {
    await InventoryItem.bulkWrite(
      ended.map((r) => ({ updateOne: { filter: { storeId: store._id, itemId: r.itemId }, update: { $set: { ...r, lastSyncedAt: now } }, upsert: true } })),
    );
  }
  const total = part.read.lastTotal;
  // small enough again for the normal sync
  if (total < SELLING_CAP * 0.9) await ListingRead.deleteOne({ _id: part.read._id });
  return {
    nextAt: done.nextAt,
    summary:
      `Inventory: all ${n(total)} active listings read` +
      (done.ended ? `, ${n(done.ended)} ended` : "") +
      (done.unsure ? `, ${n(done.unsure)} not seen (checked again next time)` : "") +
      ` · ${n(part.read.calls)} eBay calls`,
  };
}

/** Active listings with available quantity <= the store's threshold (includes out of stock). */
export async function inventoryCounts(store: StoreDocument): Promise<Counts> {
  const { lowStockThreshold } = await inventorySettings(store._id);
  return { lowStock: await InventoryItem.countDocuments({ storeId: store._id, status: "active", quantityAvailable: { $lte: lowStockThreshold } }) };
}
