/** Inventory sync, counts and tab filters. */
import type { Types } from "mongoose";
import type { StoreDocument } from "../../models/Store";
import type { Counts, SyncContext, SyncResult } from "../types";
import { mergeLists, sellingList } from "./ebay";
import { InventoryItem, inventorySettings } from "./model";

/** Background full reads at most this often (account sync itself can run every 5 minutes). */
export const INVENTORY_EVERY_MIN = 240;
/** A full read normally takes ~2 minutes; this long means something is wrong. */
export const INVENTORY_TIME_LIMIT_MIN = 10;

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
  const active = await sellingList(t, "ActiveList");
  const unsold = await sellingList(t, "UnsoldList");
  const sold = await sellingList(t, "SoldList");
  // only a whole, consistent active list may tell us a listing is no longer live
  const activeKnown = active.complete && active.missing === 0;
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
  // was active here but eBay no longer lists it as active (ended elsewhere, or older than the 60-day lists)
  const gone = activeKnown
    ? await InventoryItem.updateMany(
        { storeId: store._id, status: "active", $or: [{ lastSyncedAt: { $lt: now } }, { lastSyncedAt: null }] },
        { $set: { status: "ended", quantityAvailable: 0 } },
      )
    : null;
  const read = active.rows.length;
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

/** Active listings with available quantity <= the store's threshold (includes out of stock). */
export async function inventoryCounts(store: StoreDocument): Promise<Counts> {
  const { lowStockThreshold } = await inventorySettings(store._id);
  return { lowStock: await InventoryItem.countDocuments({ storeId: store._id, status: "active", quantityAvailable: { $lte: lowStockThreshold } }) };
}
