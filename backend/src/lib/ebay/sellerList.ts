/**
 * GetSellerList, read by end date: the way to see every active listing of a large seller.
 *
 * GetMyeBaySelling never shows more than 25,000 active listings: it then always reports 25,000 entries / 125 pages,
 * and which listings are in them changes, so the others looked ended. GetSellerList has no such limit, but wants a
 * range of end dates. Active listings all end in the future ("good 'til cancelled" ones renew monthly), so the range
 * from now on is read in slices. services/listingRead.ts does that in short parts, once a day.
 *
 * eBay has announced that GetSellerList is switched off on 2027-06-30 (successor: GraphQL sellerListingSearch).
 */
import type { TradingClient } from "./trading";

/** GetMyeBaySelling's limit: at this many entries (or pages of 200) there may be more. */
export const SELLING_CAP = 25_000;
export const SELLING_CAP_PAGES = 125;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PER_PAGE = 200;
const PARALLEL = 5;
/** A slice with more pages is split first: a short slice changes little while it is read, and is quick to redo. */
export const SPLIT_PAGES = 25;
/** Slices aren't split below this; more than MAX_PAGES of listings ending within it can't be right. */
const MIN_SLICE = MINUTE;
const MAX_PAGES = 250;
/** Listings due to renew while we read move to a date a month later. */
export const RENEWING_MS = 2 * HOUR;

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

/** [from, to] in ms */
export type Slice = [number, number];

const str = (v: any): string => (v === undefined || v === null ? "" : Array.isArray(v) ? str(v[0]) : typeof v === "object" ? String(v["#text"] ?? "") : String(v));

/**
 * End-date slices from an hour ago (clock differences) to just under eBay's 120 days, soonest first. Read in this
 * order nothing slips through: a listing that renews before its slice is read moves to a slice that is still to come.
 */
export function endTimeSlices(now: number): Slice[] {
  const out: Slice[] = [[now - HOUR, now + RENEWING_MS], [now + RENEWING_MS, now + 2 * DAY]];
  // monthly renewals all fall in here
  for (let d = 2; d < 34; d += 2) out.push([now + d * DAY, now + (d + 2) * DAY]);
  out.push([now + 34 * DAY, now + 119 * DAY]);
  return out;
}

/** The read can't go on as announced; the slice has to be read again. */
export class ReadBroken extends Error {}

/** Run `jobs` a few at a time; the first failure stops the rest. */
async function inParallel(jobs: (() => Promise<void>)[]) {
  const queue = [...jobs];
  const work = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        await job();
      } catch (e) {
        queue.length = 0;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
}

export type SliceRead =
  /** too many listings for one go: read these instead */
  | { split: Slice[] }
  /** raw <Item>s of the active listings, one per listing; `missing` = eBay counted more than it sent */
  | { split?: undefined; items: any[]; missing: number };

/** Every active listing ending within one slice. Makes at most MAX_PAGES calls, normally at most SPLIT_PAGES. */
export async function readSlice(t: Pick<TradingClient, "call">, [from, to]: Slice): Promise<SliceRead> {
  const when = `listings ending ${new Date(from).toISOString().slice(0, 16)} to ${new Date(to).toISOString().slice(0, 16)}`;
  const ids = new Set<string>();
  const active = new Map<string, any>();
  let pages = 0;
  let total = 0;

  const readPage = async (page: number) => {
    const root = await t.call(
      "GetSellerList",
      `<EndTimeFrom>${new Date(from).toISOString()}</EndTimeFrom><EndTimeTo>${new Date(to).toISOString()}</EndTimeTo>` +
        `<IncludeWatchCount>true</IncludeWatchCount><IncludeVariations>true</IncludeVariations>` +
        `<Pagination><EntriesPerPage>${PER_PAGE}</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>` +
        `<DetailLevel>ReturnAll</DetailLevel>${FIELDS}`,
    );
    const items: any[] = root?.ItemArray?.Item ?? [];
    const before = ids.size;
    for (const it of items) {
      const id = str(it.ItemID);
      if (!id) continue;
      ids.add(id);
      const status = str(it.SellingStatus?.ListingStatus);
      // part of the range may be in the past by now, so it can hold listings that ended
      if (status ? status === "Active" : !(Date.parse(str(it.ListingDetails?.EndTime)) < Date.now())) active.set(id, it);
    }
    if (page === 1) {
      total = Number(str(root?.PaginationResult?.TotalNumberOfEntries)) || 0;
      pages = Number(str(root?.PaginationResult?.TotalNumberOfPages)) || 0;
      // never page on without knowing where it ends, nor take "listings, but none sent" for an empty range
      if (items.length && !pages) throw new ReadBroken(`${when}: eBay didn't say how many pages there are`);
      if (!items.length && total) throw new ReadBroken(`${when}: eBay counts ${total} but sent none`);
      if (!root?.PaginationResult) throw new ReadBroken(`${when}: eBay's answer had no listing count`);
    } else if (!items.length) {
      // the last page can empty itself when a few listings end meanwhile; `missing` counts them
      if (page < pages) throw new ReadBroken(`${when}: page ${page} of ${pages} came back empty`);
    } else if (ids.size === before) throw new ReadBroken(`${when}: page ${page} of ${pages} repeats earlier listings`);
  };

  await readPage(1);
  if (pages > SPLIT_PAGES && to - from > MIN_SLICE) {
    // ranges are uneven (many listings renew on the day they were uploaded): parts still too full are split again
    const n = Math.min(24, Math.ceil(pages / (SPLIT_PAGES / 2)), Math.ceil((to - from) / MIN_SLICE));
    const at = (i: number) => (i === n ? to : from + Math.round(((to - from) * i) / n));
    return { split: Array.from({ length: n }, (_, i): Slice => [at(i), at(i + 1)]) };
  }
  if (pages > MAX_PAGES) throw new ReadBroken(`${when}: more than ${MAX_PAGES} pages`);
  await inParallel(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => () => readPage(i + 2)));
  const items = [...active.values()];
  if (items.length >= 20 && items.filter((it) => str(it.Title)).length < items.length * 0.9) throw new ReadBroken(`${when}: listings came back without their titles`);
  return { items, missing: Math.max(0, total - ids.size) };
}
