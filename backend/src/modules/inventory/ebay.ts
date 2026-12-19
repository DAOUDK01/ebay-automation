/**
 * Trading API calls for inventory: GetMyeBaySelling (active / unsold / sold lists), ReviseInventoryStatus,
 * RelistFixedPriceItem (RelistItem for auctions) and EndFixedPriceItem (EndItem for auctions).
 * Parsing is pure and tested; the HTTP side is the shared TradingClient.call.
 */
import type { TradingClient } from "../../lib/ebay/trading";
import { readSellerList, SELLING_CAP, SELLING_CAP_PAGES } from "../../lib/ebay/sellerList";
import { xmlEscape } from "../../lib/ebay/trading";
import type { InventoryStatus } from "./model";

export type Trading = Pick<TradingClient, "call">;

export const arr = <T = any>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);
export const txt = (v: any): string => {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return txt(v[0]);
  if (typeof v === "object") return String(v["#text"] ?? "");
  return String(v);
};
const num = (v: any) => Number(txt(v) || 0) || 0;
const date = (v: any) => {
  const d = txt(v) ? new Date(txt(v)) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

export interface StockRow {
  itemId: string;
  title: string;
  sku: string;
  imageUrl: string;
  url: string;
  listingType: string;
  price: number;
  currency: string;
  quantity: number;
  quantityAvailable: number;
  quantitySold: number;
  watchers: number;
  status: InventoryStatus;
  hasVariations: boolean;
  startTime: Date | null;
  endTime: Date | null;
}

/** <Item> from a GetMyeBaySelling list -> StockRow. */
export function parseSellingItem(it: any, status: InventoryStatus): StockRow {
  const priceEl = it.SellingStatus?.CurrentPrice ?? it.BuyItNowPrice ?? it.StartPrice;
  const quantity = num(it.Quantity);
  const sold = num(it.SellingStatus?.QuantitySold);
  const availableRaw = txt(it.QuantityAvailable);
  const available = availableRaw !== "" ? num(availableRaw) : Math.max(0, quantity - sold);
  return {
    itemId: txt(it.ItemID),
    title: txt(it.Title),
    sku: txt(it.SKU),
    imageUrl: txt(it.PictureDetails?.GalleryURL) || txt(it.PictureDetails?.PictureURL),
    url: txt(it.ListingDetails?.ViewItemURL),
    listingType: txt(it.ListingType),
    price: num(priceEl),
    currency: (priceEl && typeof priceEl === "object" && priceEl["@_currencyID"]) || "USD",
    quantity,
    quantityAvailable: status === "active" ? available : 0,
    quantitySold: sold,
    watchers: num(it.WatchCount),
    status,
    hasVariations: it.Variations !== undefined,
    startTime: date(it.ListingDetails?.StartTime),
    endTime: date(it.ListingDetails?.EndTime),
  };
}

/** Items in <SoldList>: each OrderTransaction holds a Transaction, or an Order with several. */
export function soldListItems(sold: any): any[] {
  const out: any[] = [];
  for (const ot of arr(sold?.OrderTransactionArray?.OrderTransaction)) {
    const txns = ot.Transaction ? arr(ot.Transaction) : arr(ot.Order?.TransactionArray?.Transaction);
    for (const t of txns) {
      const item = arr(t.Item)[0];
      if (item) out.push(item);
    }
  }
  return out;
}

type ListName = "ActiveList" | "UnsoldList" | "SoldList";
/** Only a stop for a runaway pager (500 pages = 100,000 listings); reaching it counts as an incomplete read. */
export const MAX_PAGES = 500;

export interface SellingList {
  rows: StockRow[];
  /** every page eBay announced was read */
  complete: boolean;
  /** ActiveList: eBay's TotalNumberOfEntries minus the distinct items read (> 0 = listings moved between pages while reading) */
  missing: number;
  /** eBay's TotalNumberOfEntries / TotalNumberOfPages (0 = not reported) */
  total: number;
  totalPages: number;
  /** eBay calls made */
  calls: number;
  /** why it isn't complete, when there is more to say than the page it stopped at */
  problem?: string;
  /** read by end date: listings about to renew may be absent although they're live */
  byEndDate?: boolean;
}

/** Every row of one GetMyeBaySelling list (paged, 200 per page), and whether the read was complete. */
export async function sellingList(t: Trading, list: ListName, maxPages = MAX_PAGES): Promise<SellingList> {
  const rows: StockRow[] = [];
  const status: InventoryStatus = list === "ActiveList" ? "active" : list === "UnsoldList" ? "unsold" : "ended";
  let complete = false;
  let total = 0;
  let totalPages = 0;
  let calls = 0;
  let problem = "";
  let beyond = 0;
  const ask = (page: number) =>
    t.call(
      "GetMyeBaySelling",
      `<${list}><Include>true</Include>${list === "ActiveList" ? "" : "<DurationInDays>60</DurationInDays>"}` +
        `<Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></${list}>` +
        `<DetailLevel>ReturnAll</DetailLevel>`,
    );
  for (let page = 1; page <= maxPages; page++) {
    let root = await ask(page);
    calls++;
    let block = root[list];
    if (!block && page === 1) {
      // eBay leaves out an empty list - but on 2026-12-16 it also left out a seller's 25,000 active listings once,
      // and believing it marked them all ended. Ask again before believing a missing first page.
      root = await ask(page);
      calls++;
      block = root[list];
    }
    if (!block) {
      // a missing later page, or a first page that came with errors/warnings, means the read broke off
      complete = page === 1 && !arr(root.Errors).length;
      break;
    }
    if (
      list === "ActiveList" &&
      page === 1 &&
      (num(block.PaginationResult?.TotalNumberOfEntries) >= SELLING_CAP || num(block.PaginationResult?.TotalNumberOfPages) >= SELLING_CAP_PAGES)
    ) {
      // eBay shows at most 25,000 here: read a store this large by end date instead
      const all = await readSellerList(t);
      calls += all.calls;
      if (all.complete) {
        const found = all.items.map((it) => parseSellingItem(it, status));
        return { rows: found, complete: true, missing: all.missing, total: all.total, totalPages: 0, calls, byEndDate: true };
      }
      // too many for eBay's daily calls, or the read broke off: carry on with the 25,000 eBay shows here (`missing` keeps the others from being ended)
      problem = all.problem;
      beyond = Math.max(1, all.total - SELLING_CAP);
    }
    const items = list === "SoldList" ? soldListItems(block) : arr(block.ItemArray?.Item);
    rows.push(...items.map((it) => parseSellingItem(it, status)).filter((r) => r.itemId));
    totalPages = num(block.PaginationResult?.TotalNumberOfPages);
    total = num(block.PaginationResult?.TotalNumberOfEntries);
    if (page >= totalPages) {
      complete = true;
      break;
    }
    if (!items.length) break; // eBay announced more pages but sent an empty one
  }
  // SoldList counts transactions, not items, so only the active/unsold lists can be checked against eBay's total
  const missing = list !== "SoldList" && total ? Math.max(0, total - new Set(rows.map((r) => r.itemId)).size) : 0;
  return { rows, complete, missing: missing + beyond, total: total + beyond, totalPages, calls, ...(problem ? { problem } : {}) };
}

/** Merge the three lists into one row per item: active wins, then unsold, then ended (sold). */
export function mergeLists(active: StockRow[], unsold: StockRow[], sold: StockRow[]): StockRow[] {
  const byId = new Map<string, StockRow>();
  for (const r of sold) if (!byId.has(r.itemId)) byId.set(r.itemId, { ...r, status: "ended", quantityAvailable: 0 });
  for (const r of unsold) byId.set(r.itemId, { ...r, status: "unsold", quantityAvailable: 0 });
  for (const r of active) byId.set(r.itemId, r);
  return [...byId.values()];
}

// ---------------------------------------------------------------- writes

export interface StockChange {
  itemId: string;
  /** new quantity AVAILABLE (ReviseInventoryStatus sets available, not total listed) */
  quantity?: number;
  price?: number;
}
export interface ChangeResult extends StockChange {
  ok: boolean;
  error?: string;
  warnings?: string[];
}

/** ReviseInventoryStatus takes at most 4 items per call. */
export const REVISE_BATCH = 4;
export const chunk = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

export const reviseXml = (group: StockChange[]) =>
  group
    .map(
      (c) =>
        `<InventoryStatus><ItemID>${xmlEscape(c.itemId)}</ItemID>` +
        (c.quantity !== undefined ? `<Quantity>${Math.max(0, Math.floor(c.quantity))}</Quantity>` : "") +
        (c.price !== undefined ? `<StartPrice>${c.price.toFixed(2)}</StartPrice>` : "") +
        `</InventoryStatus>`,
    )
    .join("");

async function reviseGroup(t: Trading, group: StockChange[]): Promise<ChangeResult[]> {
  try {
    const root = await t.call("ReviseInventoryStatus", reviseXml(group), 1);
    const confirmed = new Set(arr(root.InventoryStatus).map((s: any) => txt(s.ItemID)));
    const warnings = arr(root.Errors).map((e: any) => txt(e.LongMessage)).filter(Boolean);
    return group.map((c) =>
      !confirmed.size || confirmed.has(c.itemId)
        ? { ...c, ok: true, ...(warnings.length ? { warnings } : {}) }
        : { ...c, ok: false, error: "eBay did not confirm this item" },
    );
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (group.length === 1) return [{ ...group[0], ok: false, error: msg }];
    // one bad item fails the whole call - send them one by one to find out which (setting qty/price is idempotent)
    const out: ChangeResult[] = [];
    for (const c of group) out.push(...(await reviseGroup(t, [c])));
    return out;
  }
}

/** Send quantity/price changes in groups of 4; one result per item, in input order. */
export async function reviseInventory(t: Trading, changes: StockChange[]): Promise<ChangeResult[]> {
  const out: ChangeResult[] = [];
  for (const group of chunk(changes, REVISE_BATCH)) out.push(...(await reviseGroup(t, group)));
  return out;
}

const isAuction = (listingType: string) => listingType === "Chinese";

/** Relist an ended item; returns the new item id. */
export async function relistItem(t: Trading, itemId: string, listingType = ""): Promise<string> {
  const call = isAuction(listingType) ? "RelistItem" : "RelistFixedPriceItem";
  const root = await t.call(call, `<Item><ItemID>${xmlEscape(itemId)}</ItemID></Item>`, 1);
  const newId = txt(root.ItemID);
  if (!newId) throw new Error(`${call} returned no new item id`);
  return newId;
}

export const END_REASONS = ["NotAvailable", "Incorrect", "LostOrBroken", "OtherListingError"] as const;
export type EndReason = (typeof END_REASONS)[number];

export async function endItem(t: Trading, itemId: string, reason: EndReason, listingType = ""): Promise<Date | null> {
  const call = isAuction(listingType) ? "EndItem" : "EndFixedPriceItem";
  const root = await t.call(call, `<ItemID>${xmlEscape(itemId)}</ItemID><EndingReason>${reason}</EndingReason>`, 1);
  return date(root.EndTime);
}
