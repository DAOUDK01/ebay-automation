/**
 * Every active listing of a large seller, via GetSellerList.
 *
 * GetMyeBaySelling never shows more than 25,000 active listings: it then always reports 25,000 entries / 125 pages,
 * and which listings are in them changes, so the others looked ended. GetSellerList has no such limit, but wants a
 * range of end dates. Active listings all end in the future ("good 'til cancelled" ones renew monthly), so the range
 * from now on is read in slices.
 *
 * eBay has announced that GetSellerList is switched off on 2027-06-30 (successor: GraphQL sellerListingSearch).
 */
import type { TradingClient } from "./trading";

/** GetMyeBaySelling's limit: at this many entries (or pages of 200) there may be more. */
export const SELLING_CAP = 25_000;
export const SELLING_CAP_PAGES = 125;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const PER_PAGE = 200;
const MAX_PAGES = 500;
const PARALLEL = 3;

/** Only what the app uses: whole items (with their descriptions) would be many MB per page. */
const FIELDS = [
  "HasMoreItems",
  "PaginationResult",
  ...[
    "ItemID", "Title", "SKU", "Quantity", "WatchCount", "ListingType",
    "SellingStatus.CurrentPrice", "SellingStatus.QuantitySold", "SellingStatus.ListingStatus",
    "PictureDetails.GalleryURL", "PictureDetails.PictureURL",
    "ListingDetails.StartTime", "ListingDetails.EndTime", "ListingDetails.ViewItemURL",
    "Variations.Variation.Quantity",
  ].map((f) => `ItemArray.Item.${f}`),
]
  .map((f) => `<OutputSelector>${f}</OutputSelector>`)
  .join("");

export interface SellerListRead {
  /** raw <Item>s, one per listing */
  items: any[];
  /** every slice was read to its last page, and the result isn't smaller than GetMyeBaySelling's limit */
  complete: boolean;
  /** listings eBay counted but didn't send (> 0 = some changed while reading) */
  missing: number;
  calls: number;
  /** why it isn't complete */
  problem: string;
}

const str = (v: any): string => (v === undefined || v === null ? "" : Array.isArray(v) ? str(v[0]) : typeof v === "object" ? String(v["#text"] ?? "") : String(v));

/** End-date slices from an hour ago (clock differences) to just under eBay's 120 days. */
export function endTimeSlices(now: number): [number, number][] {
  const out: [number, number][] = [[now - HOUR, now + 2 * DAY]];
  // monthly renewals all fall in here: small slices keep each one far from any paging limit
  for (let d = 2; d < 34; d += 2) out.push([now + d * DAY, now + (d + 2) * DAY]);
  out.push([now + 34 * DAY, now + 119 * DAY]);
  return out;
}

export async function readSellerList(t: Pick<TradingClient, "call">, now = Date.now()): Promise<SellerListRead> {
  const byId = new Map<string, any>();
  let calls = 0;
  let missing = 0;
  let problem = "";

  const readSlice = async (from: number, to: number) => {
    const ids = new Set<string>();
    let total = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const root = await t.call(
        "GetSellerList",
        `<EndTimeFrom>${new Date(from).toISOString()}</EndTimeFrom><EndTimeTo>${new Date(to).toISOString()}</EndTimeTo>` +
          `<IncludeWatchCount>true</IncludeWatchCount><IncludeVariations>true</IncludeVariations>` +
          `<Pagination><EntriesPerPage>${PER_PAGE}</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>` +
          `<DetailLevel>ReturnAll</DetailLevel>${FIELDS}`,
      );
      calls++;
      const items: any[] = root?.ItemArray?.Item ?? [];
      for (const it of items) {
        const id = str(it.ItemID);
        if (!id) continue;
        ids.add(id);
        const status = str(it.SellingStatus?.ListingStatus);
        const end = Date.parse(str(it.ListingDetails?.EndTime));
        // the range starts a little in the past, so it can hold listings that just ended
        if (status ? status === "Active" : !(end < now)) byId.set(id, it);
      }
      total = Number(str(root?.PaginationResult?.TotalNumberOfEntries)) || 0;
      const pages = Number(str(root?.PaginationResult?.TotalNumberOfPages)) || 0;
      if (str(root?.HasMoreItems) !== "true" && page >= pages) return Math.max(0, total - ids.size);
      if (!items.length) throw new SliceBroken(`page ${page} of ${pages || "?"} came back empty`);
    }
    throw new SliceBroken(`more than ${MAX_PAGES} pages`);
  };

  // in date order, so a listing that renews while we read is found again in a later slice
  const queue = endTimeSlices(now);
  const worker = async () => {
    for (let s = queue.shift(); s && !problem; s = queue.shift()) {
      try {
        // counted more than it sent: usually listings that changed meanwhile, so look once more
        missing += (await readSlice(...s)) && (await readSlice(...s));
      } catch (e) {
        queue.length = 0;
        if (!(e instanceof SliceBroken)) throw e;
        problem = `listings ending ${new Date(s[0]).toISOString().slice(0, 10)} to ${new Date(s[1]).toISOString().slice(0, 10)}: ${e.message}`;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  const items = [...byId.values()];
  // only asked when there are at least this many: fewer means eBay left some out
  if (!problem && items.length < SELLING_CAP * 0.99) problem = `only ${items.length} listings, but there are at least ${SELLING_CAP}`;
  if (!problem && items.filter((it) => str(it.Title)).length < items.length * 0.9) problem = "listings came back without their titles";
  return { items, complete: !problem, missing, calls, problem };
}

class SliceBroken extends Error {}
