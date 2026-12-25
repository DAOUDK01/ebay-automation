/** Stores with more than 25,000 active listings: GetMyeBaySelling is capped there, GetSellerList isn't. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { encrypt } from "../src/lib/crypto";
import { endTimeSlices, readSlice, SPLIT_PAGES, type Slice } from "../src/lib/ebay/sellerList";
import { EbayRateLimited } from "../src/lib/ebay/trading";
import { ListingRead } from "../src/models/ListingRead";
import { syncCatalog } from "../src/master/catalog";
import { ListingPart } from "../src/master/models";
import { finishRead, readNextPart } from "../src/services/listingRead";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { InventoryItem } from "../src/modules/inventory/model";
import { bigSeller, catalog, DAY, START } from "./bigSeller";

let mongo: MongoMemoryServer;
before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const makeStore = (name: string) =>
  Store.create({ userId: new mongoose.Types.ObjectId(), ebayUserId: name, name, auth: { refreshTokenEnc: encrypt("rt"), scopes: [] }, settings: structuredClone(DEFAULT_SETTINGS) }) as Promise<StoreDocument>;
const NO_LIMIT = { partMs: 1e9, partCalls: 1e9 };
const later = (store: StoreDocument, ms: number) => ListingRead.updateOne({ storeId: store._id }, [{ $set: { startedAt: { $subtract: ["$startedAt", ms] } } }], { updatePipeline: true } as any);
const status = async (store: StoreDocument, itemId: string) => (await InventoryItem.findOne({ storeId: store._id, itemId }).lean())?.status;
const old = (store: StoreDocument, itemId: string) => ({ storeId: store._id, itemId, title: itemId, createdAt: new Date(START - 90 * DAY), lastSyncedAt: new Date(START - 2 * DAY) });

/** 6,000 listings in two days: more pages than one slice may have */
const dense = catalog.slice(0, 6000).map((l, i) => ({ ...l, end: START + 3 * 3600_000 + i * 25_000 }));

test("end-date slices join up and stay under eBay's 120 days", () => {
  const s = endTimeSlices(START);
  for (let i = 1; i < s.length; i++) assert.equal(s[i][0], s[i - 1][1]);
  assert.ok(s[0][0] < START && s.at(-1)![1] - START >= 100 * DAY && s.every(([a, b]) => b - a < 120 * DAY));
});

test("one slice: a full one is split without gaps; a broken reply is never taken as the whole slice", async () => {
  const day: Slice = [START, START + 32 * DAY];
  const r = await readSlice(bigSeller(catalog), day);
  assert.ok(r.split && r.split.length > 1 && r.split[0][0] === day[0] && r.split.at(-1)![1] === day[1]);
  for (let i = 1; i < r.split!.length; i++) assert.equal(r.split![i][0], r.split![i - 1][1]);

  const small: Slice = [START, START + 2 * DAY]; // ~1,700 listings, 9 pages
  const count = catalog.filter((l) => l.end < small[1]).length;
  const whole = await readSlice(bigSeller(catalog), small);
  assert.deepEqual([!whole.split && whole.items.length, !whole.split && whole.missing], [count, 0]);
  const on = (what: string, p: number) => bigSeller(catalog, { before: (_n, _f, page) => (page === p ? what : undefined) });
  await assert.rejects(readSlice(on("empty", 2), small), /page 2 of \d+ came back empty/);
  await assert.rejects(readSlice(on("empty", 1), small), /sent none/);
  await assert.rejects(readSlice(on("repeat", 3), small), /page 3 of \d+ repeats/);
  await assert.rejects(readSlice(on("nopages", 1), small), /didn't say how many pages/);
  await assert.rejects(readSlice({ call: async () => ({}) } as any, small), /no listing count/);
  // more than fits, all ending within a minute: refused, not read without an end
  const crowded = Array.from({ length: 60_000 }, (_, i) => ({ id: String(i + 1), end: START + DAY }));
  await assert.rejects(readSlice(bigSeller(crowded), [START + DAY - 30_000, START + DAY + 30_000]), /more than 250 pages/);
});

test("an error or eBay's call limit part-way: the read goes on where it stopped, nothing is ended", async () => {
  const store = await makeStore("resume");
  await InventoryItem.insertMany([{ ...old(store, "5"), status: "active", quantityAvailable: 1 }], { timestamps: false } as any);
  let fail = true;
  const ebay = bigSeller(dense, { before: (n) => (fail && n === 35 ? new EbayRateLimited("GetSellerList", "limit used up") : undefined) });
  await assert.rejects(readNextPart(store, ebay as any, NO_LIMIT), EbayRateLimited);
  const stopped = (await ListingRead.findOne({ storeId: store._id }))!;
  assert.ok(stopped.read > 0 && stopped.slices.length > 0 && stopped.calls >= 35, "progress and calls are kept");
  assert.equal(await status(store, "5"), "active");
  fail = false;
  const p = await readNextPart(store, ebay as any, NO_LIMIT);
  assert.deepEqual([p.allRead, p.read.read, p.read.missing], [true, dense.length, 0]);
  assert.ok(p.read.calls < 85, `${p.read.calls} calls: finished ranges aren't read twice`);
});

test("a day's calls are limited; the read goes on the next day", async () => {
  const store = await makeStore("daily");
  const ebay = bigSeller(dense);
  const o = { ...NO_LIMIT, dailyCalls: 22 };
  let p = await readNextPart(store, ebay as any, o);
  assert.ok(!p.allRead && p.calls >= 22 && p.calls <= 22 + SPLIT_PAGES);
  assert.equal(p.nextAt.getTime(), p.read.startedAt.getTime() + DAY);
  assert.equal((await readNextPart(store, ebay as any, o)).calls, 0);
  await later(store, DAY);
  assert.ok((await readNextPart(store, ebay as any, o)).calls > 0);
});

test("eBay left some out, or most seem gone: a listing is ended only when two reads in a row miss it", async () => {
  const store = await makeStore("unsure");
  await InventoryItem.insertMany([{ ...old(store, "5"), status: "active", quantityAvailable: 1 }], { timestamps: false } as any);
  const few = catalog.slice(0, 300);
  const read = async (o: Parameters<typeof bigSeller>[1], rows = few) => {
    const p = await readNextPart(store, bigSeller(rows, o) as any, NO_LIMIT);
    assert.ok(p.allRead);
    return finishRead(store, p.read);
  };
  const first = await read({ uncounted: 2 });
  assert.deepEqual([first.ended, first.unsure, await status(store, "5")], [0, 1, "active"]);
  // finishing the same read again (it was interrupted) isn't a second miss
  const same = (await ListingRead.findOne({ storeId: store._id }))!;
  assert.equal((await finishRead(store, same)).ended, 0);
  await later(store, DAY);
  assert.equal((await read({ uncounted: 2 })).ended, 1);
  assert.equal(await status(store, "5"), "ended");
  // a sudden collapse
  await later(store, DAY);
  await InventoryItem.updateMany({ storeId: store._id }, { $set: { lastSyncedAt: new Date(START - DAY), createdAt: new Date(START - 90 * DAY) } }, { timestamps: false, overwriteImmutable: true } as any);
  const drop = await read({}, few.slice(0, 20));
  assert.deepEqual([drop.ended, drop.unsure], [0, 280]);
  // one date range wrongly answered as empty: 150 of 4,150 gone
  const other = await makeStore("empty_range");
  await InventoryItem.insertMany(Array.from({ length: 4000 }, (_, i) => ({ ...old(other, `s${i}`), status: "active", lastSyncedAt: new Date(START + 60_000) })), { timestamps: false } as any);
  await InventoryItem.insertMany(Array.from({ length: 150 }, (_, i) => ({ ...old(other, `g${i}`), status: "active" })), { timestamps: false } as any);
  const r = await ListingRead.create({ storeId: other._id, startedAt: new Date(START), slices: [], read: 4000 });
  const range = await finishRead(other, r);
  assert.deepEqual([range.ended, range.unsure], [0, 150]);
});

test("listings that renew while the store is read are never missed or ended", async () => {
  const store = await makeStore("renewing");
  const rows = catalog.slice(0, 6000).filter((_, i) => i % 3 === 0).map((l) => ({ ...l })); // all end within the next ~7 days
  // every few calls the listings of the ranges just ahead renew: they move a month on
  const ebay = bigSeller(rows, {
    before: (n, from, page) => {
      if (page === 1 && n % 3 === 0) for (const l of rows.filter((x) => x.end > from && x.end < from + 6 * 3600_000)) l.end += 30 * DAY;
    },
  });
  await InventoryItem.insertMany(rows.map((l) => ({ ...old(store, l.id), status: "active", quantityAvailable: 1, endTime: new Date(l.end) })), { timestamps: false } as any);
  const p = await readNextPart(store, ebay as any, NO_LIMIT);
  await finishRead(store, p.read);
  assert.equal(await InventoryItem.countDocuments({ storeId: store._id, status: "active", lastSyncedAt: { $gte: p.read.startedAt } }), rows.length);
});

test("Master Inventory indexes only what changed since its last run", async () => {
  const store = await makeStore("index");
  await InventoryItem.insertMany(Array.from({ length: 2500 }, (_, i) => ({ storeId: store._id, itemId: String(i + 1), title: `Lamp ${i}`, status: "active", quantityAvailable: 1 })));
  const run = (cursor: any) => syncCatalog({ store, clients: { trading: {} } as any, cursor, lastSuccessAt: null, log: () => {} }, 0);
  const first = await run(null);
  assert.match(first.summary!, /2500 listings indexed/);
  await InventoryItem.updateMany({ storeId: store._id }, { $set: { updatedAt: new Date(Date.now() - 3600_000) } }, { timestamps: false });
  await InventoryItem.bulkWrite([{ updateOne: { filter: { storeId: store._id, itemId: "9" }, update: { $set: { quantityAvailable: 0, status: "ended" } } } }]);
  assert.match((await run(first.cursor)).summary!, /1 changed listings indexed/);
  assert.equal((await ListingPart.findOne({ storeId: store._id, itemId: "9" }).lean())?.status, "ended");
});
