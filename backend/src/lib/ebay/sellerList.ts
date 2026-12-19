/**
 * Every active listing of a large seller, via GetSellerList.
 *
 * GetMyeBaySelling never shows more than 25,000 active listings: it then always reports 25,000 entries / 125 pages,
 * and which listings are in them changes, so the others looked ended. GetSellerList has no such limit, but wants a
 * range of end dates. Active listings all end in the future ("good 'til cancelled" ones renew monthly), so the range
 * from now on is read in slices. The first page of every slice tells how many there are: only then is it decided
 * whether the rest is worth eBay's daily calls (an unbounded read once ran for 3 hours).
 *
 * eBay has announced that GetSellerList is switched off on 2027-06-30 (successor: GraphQL sellerListingSearch).
 */
import { logger } from "../logger";
import type { TradingClient } from "./trading";

/** GetMyeBaySelling's limit: at this many entries (or pages of 200) there may be more. */
export const SELLING_CAP = 25_000;
export const SELLING_CAP_PAGES = 125;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const PER_PAGE = 200;
const PARALLEL = 5;
/** Calls one read may make (200 listings each). eBay allows the whole app about 5,000 a day. */
export const MAX_READ_CALLS = Math.max(50, Number(process.env.EBAY_LISTING_READ_CALLS ?? 300));
/** Listings due to renew while we read move to a date that may have been read already: their absence means nothing. */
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

export interface SellerListRead {
  /** raw <Item>s, one per listing */
  items: any[];
  /** every announced page was read, and the result isn't smaller than GetMyeBaySelling's limit */
  complete: boolean;
  /** listings eBay counted but didn't send (> 0 = some changed while reading); without those about to renew */
  missing: number;
  /** how many listings eBay says there are */
  total: number;
  /** so many listings that reading them would take more than MAX_READ_CALLS: only counted, `items` is empty */
  tooMany: boolean;
  calls: number;
  /** why it isn't complete */
  problem: string;
}

const str = (v: any): string => (v === undefined || v === null ? "" : Array.isArray(v) ? str(v[0]) : typeof v === "object" ? String(v["#text"] ?? "") : String(v));

/** End-date slices from an hour ago (clock differences) to just under eBay's 120 days; the first = about to renew. */
export function endTimeSlices(now: number): [number, number][] {
  const out: [number, number][] = [[now - HOUR, now + RENEWING_MS], [now + RENEWING_MS, now + 2 * DAY]];
  // monthly renewals all fall in here
  for (let d = 2; d < 34; d += 2) out.push([now + d * DAY, now + (d + 2) * DAY]);
  out.push([now + 34 * DAY, now + 119 * DAY]);
  return out;
}

class ReadBroken extends Error {}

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

export async function readSellerList(t: Pick<TradingClient, "call">, now = Date.now(), maxCalls = MAX_READ_CALLS): Promise<SellerListRead> {
  const started = Date.now();
  const byId = new Map<string, any>();
  const slices = endTimeSlices(now).map(([from, to]) => ({ from, to, total: 0, pages: 0, ids: new Set<string>() }));
  let calls = 0;

  const readPage = async (s: (typeof slices)[number], page: number) => {
    const root = await t.call(
      "GetSellerList",
      `<EndTimeFrom>${new Date(s.from).toISOString()}</EndTimeFrom><EndTimeTo>${new Date(s.to).toISOString()}</EndTimeTo>` +
        `<IncludeWatchCount>true</IncludeWatchCount><IncludeVariations>true</IncludeVariations>` +
        `<Pagination><EntriesPerPage>${PER_PAGE}</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>` +
        `<DetailLevel>ReturnAll</DetailLevel>${FIELDS}`,
    );
    calls++;
    const when = `listings ending ${new Date(s.from).toISOString().slice(0, 10)} to ${new Date(s.to).toISOString().slice(0, 10)}`;
    const items: any[] = root?.ItemArray?.Item ?? [];
    const before = s.ids.size;
    for (const it of items) {
      const id = str(it.ItemID);
      if (!id) continue;
      s.ids.add(id);
      const status = str(it.SellingStatus?.ListingStatus);
      const end = Date.parse(str(it.ListingDetails?.EndTime));
      // the range starts a little in the past, so it can hold listings that just ended
      if (status ? status === "Active" : !(end < now)) byId.set(id, it);
    }
    if (page === 1) {
      s.total = Number(str(root?.PaginationResult?.TotalNumberOfEntries)) || 0;
      s.pages = Number(str(root?.PaginationResult?.TotalNumberOfPages)) || 0;
      // never page on without knowing where it ends
      if (items.length && !s.pages) throw new ReadBroken(`${when}: eBay didn't say how many pages there are`);
    } else if (!items.length) throw new ReadBroken(`${when}: page ${page} of ${s.pages} came back empty`);
    else if (s.ids.size === before) throw new ReadBroken(`${when}: page ${page} of ${s.pages} repeats earlier listings`);
  };

  let problem = "";
  let tooMany = false;
  try {
    await inParallel(slices.map((s) => () => readPage(s, 1)));
    const pages = slices.reduce((a, s) => a + Math.max(1, s.pages), 0);
    tooMany = pages > maxCalls;
    if (!tooMany) {
      await inParallel(slices.flatMap((s) => Array.from({ length: Math.max(0, s.pages - 1) }, (_, i) => () => readPage(s, i + 2))));
    }
  } catch (e) {
    if (!(e instanceof ReadBroken)) throw e;
    problem = e.message;
  }

  const total = slices.reduce((a, s) => a + s.total, 0);
  const missing = slices.slice(1).reduce((a, s) => a + Math.max(0, s.total - s.ids.size), 0);
  const items = tooMany ? [] : [...byId.values()];
  if (tooMany) problem = `the store has about ${total} active listings, more than one read may use eBay calls for (${maxCalls} calls, ${maxCalls * PER_PAGE} listings)`;
  // only asked when there are at least this many: fewer means eBay left some out
  else if (!problem && items.length < SELLING_CAP * 0.99) problem = `only ${items.length} listings, but there are at least ${SELLING_CAP}`;
  else if (!problem && items.filter((it) => str(it.Title)).length < items.length * 0.9) problem = "listings came back without their titles";
  logger.info(
    `GetSellerList: eBay counts ${total} active listings, read ${items.length} in ${calls} calls, ${Math.round((Date.now() - started) / 1000)} s` +
      ` (pages per end-date range: ${slices.map((s) => s.pages).join(" ")})${problem ? ` - ${problem}` : ""}`,
  );
  return { items, complete: !problem, missing, total, tooMany, calls, problem };
}
