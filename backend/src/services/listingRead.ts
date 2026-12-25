/**
 * Full listing read for stores with more than 25,000 active listings, once a day.
 *
 * eBay sends 200 listings per call, so ~217,000 take about 1,100 calls (of the ~5,000 a day the whole app may make)
 * and about an hour. The worker does one job at a time per store, so it is read in parts of a few minutes: every
 * account sync continues where the last one stopped (models/ListingRead.ts), also after an error or a restart.
 * One read serves both the Inventory tab and the optimizer's listings. Only a finished read ends listings.
 */
import type { StoreDocument } from "../models/Store";
import { Store } from "../models/Store";
import { Listing } from "../models/Listing";
import { ListingRead } from "../models/ListingRead";
import { endTimeSlices, readSlice, type Slice } from "../lib/ebay/sellerList";
import { listingSummary, type TradingClient } from "../lib/ebay/trading";
import { logger } from "../lib/logger";
import { parseSellingItem } from "../modules/inventory/ebay";
import { InventoryItem } from "../modules/inventory/model";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** One part starts no new slice after this long / this many calls: orders and messages are waiting. */
const PART_MS = 5 * 60_000;
const partCallLimit = () => Math.max(20, Number(process.env.EBAY_LISTING_PART_CALLS ?? 150));
/** Calls one store's read may make per day; a store too large for that is read over several days. */
export const DAILY_CALLS = Math.max(100, Number(process.env.EBAY_LISTING_READ_CALLS ?? 2000));
/** A read that couldn't finish for this long starts over. */
const STALE_MS = 7 * DAY;

type Read = NonNullable<Awaited<ReturnType<typeof ListingRead.findOne>>>;

export interface PartResult {
  /** nothing to do: the last read is recent enough */
  idle?: boolean;
  /** every listing was read: call finishRead */
  allRead: boolean;
  /** when to go on */
  nextAt: Date;
  read: Read;
  /** eBay calls this part made */
  calls: number;
}

/** The store is read this way and that is up to date, so nothing else needs to list its listings. */
export async function hasRecentFullRead(storeId: StoreDocument["_id"], now = Date.now()) {
  return !!(await ListingRead.exists({ storeId, updatedAt: { $gte: new Date(now - 2 * DAY) } }));
}

const freshRead = (now: number) => ({ startedAt: new Date(now), finishedAt: null, slices: endTimeSlices(now), read: 0, missing: 0, calls: 0 });
const nextStart = (r: Read, now: number) => new Date(Math.max(r.startedAt.getTime() + DAY, now + HOUR));

async function saveListings(store: StoreDocument, items: any[]) {
  const now = new Date();
  for (let i = 0; i < items.length; i += 1000) {
    const part = items.slice(i, i + 1000);
    await InventoryItem.bulkWrite(
      part.map((it) => {
        const r = parseSellingItem(it, "active");
        return { updateOne: { filter: { storeId: store._id, itemId: r.itemId }, update: { $set: { ...r, lastSyncedAt: now, missedAt: null } }, upsert: true } };
      }),
      { ordered: false },
    );
    await Listing.bulkWrite(
      part.map((it) => {
        const r = listingSummary(it);
        return { updateOne: { filter: { storeId: store._id, itemId: r.itemId }, update: { $set: { ...r, active: true, lastSyncedAt: now, missedAt: null } }, upsert: true } };
      }),
      { ordered: false },
    );
  }
}

/** Reads the next part, starting a new read when one is due. */
export async function readNextPart(
  store: StoreDocument,
  trading: Pick<TradingClient, "call">,
  o: { now?: number; partMs?: number; partCalls?: number; dailyCalls?: number } = {},
): Promise<PartResult> {
  const now = o.now ?? Date.now();
  const began = Date.now();
  let read = await ListingRead.findOne({ storeId: store._id });
  if (!read) read = await ListingRead.create({ storeId: store._id, ...freshRead(now) });
  else if (read.finishedAt && now < read.startedAt.getTime() + DAY) return { idle: true, allRead: false, nextAt: nextStart(read, now), read, calls: 0 };
  else if (read.finishedAt || now - read.startedAt.getTime() > STALE_MS) {
    read.set(freshRead(now));
    await read.save();
  }

  let calls = 0;
  const counted = { call: ((...a: Parameters<TradingClient["call"]>) => (calls++, trading.call(...a))) as TradingClient["call"] };
  const before = read.calls;
  const partCalls = o.partCalls ?? partCallLimit();
  const days = Math.floor((now - read.startedAt.getTime()) / DAY) + 1;
  const allowed = (o.dailyCalls ?? DAILY_CALLS) * days;
  try {
    while (read.slices.length && calls < partCalls && Date.now() - began < (o.partMs ?? PART_MS) && before + calls < allowed) {
      const [slice, ...rest] = read.slices as Slice[];
      const r = await readSlice(counted, slice);
      if (r.split) read.slices = [...r.split, ...rest];
      else {
        await saveListings(store, r.items);
        read.slices = rest;
        read.read += r.items.length;
        read.missing += r.missing;
      }
      read.calls = before + calls;
      await read.save();
    }
  } finally {
    // calls of a slice that failed count as well
    if (read.calls !== before + calls) await ListingRead.updateOne({ _id: read._id }, { $set: { calls: before + calls } });
  }
  const allRead = !read.slices.length;
  const capped = !allRead && before + calls >= allowed;
  logger.info(
    `[${store.name}] full listing read: ${read.read} listings so far, ${calls} calls in ${Math.round((Date.now() - began) / 1000)} s (${read.calls} in all), ` +
      (allRead ? "all read" : `${read.slices.length} date ranges to go${capped ? ", today's calls are used up" : ""}`),
  );
  return { allRead, nextAt: capped ? new Date(read.startedAt.getTime() + days * DAY) : new Date(now), read, calls };
}

/**
 * After the last part: what wasn't seen has ended. When eBay left some out, or suspiciously many are gone, only what
 * the read before this one didn't see either is ended; the rest is checked by the next one.
 */
export async function finishRead(store: StoreDocument, read: Read, now = Date.now()) {
  const started = read.startedAt;
  const out = { ended: 0, unsure: 0 };
  const collections = [
    { model: InventoryItem as any, live: { status: "active" }, over: { status: "ended", quantityAvailable: 0 } },
    { model: Listing as any, live: { active: true }, over: { active: false } },
  ];
  for (const { model, live, over } of collections) {
    const seen = await model.countDocuments({ storeId: store._id, ...live, lastSyncedAt: { $gte: started } });
    const gone = {
      storeId: store._id,
      ...live,
      // created meanwhile (a relist from this app): its date may have been read already
      createdAt: { $lt: started },
      $or: [{ lastSyncedAt: { $lt: started } }, { lastSyncedAt: null }],
    };
    const count = await model.countDocuments(gone);
    // more than 2% gone in a day looks like a date range eBay wrongly answered as empty
    const sure = !read.missing && !(count >= 100 && count > seen * 0.02);
    // missedAt from this same read (a finish that was interrupted) doesn't count as a second miss
    const ended = await model.updateMany(sure ? gone : { ...gone, missedAt: { $ne: null, $lt: started } }, { $set: { ...over, missedAt: null } });
    const unsure = sure ? 0 : (await model.updateMany({ ...gone, missedAt: null }, { $set: { missedAt: new Date(now) } })).modifiedCount;
    if (model === InventoryItem) Object.assign(out, { ended: ended.modifiedCount, unsure });
    if (unsure) logger.warn(`[${store.name}] full listing read: ${unsure} ${model.modelName} rows not seen, ended only if the next read misses them too`);
  }
  read.finishedAt = new Date(now);
  read.lastTotal = read.read;
  await read.save();
  await Store.updateOne({ _id: store._id }, { $set: { lastSyncAt: new Date(now) } });
  return { ...out, nextAt: nextStart(read, now) };
}
