/** Stores with more than 25,000 active listings: GetMyeBaySelling is capped there, GetSellerList isn't. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { encrypt } from "../src/lib/crypto";
import { TradingClient } from "../src/lib/ebay/trading";
import { Listing } from "../src/models/Listing";
import { ListingRead } from "../src/models/ListingRead";
import { SyncState } from "../src/models/SyncState";
import inventory from "../src/modules/inventory";
import { runAccountSync } from "../src/services/accountSync";
import { hasRecentFullRead } from "../src/services/listingRead";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { InventoryItem } from "../src/modules/inventory/model";
import { syncListings } from "../src/services/pipeline";
import { bigSeller, catalog, DAY, N, START } from "./bigSeller";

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
const later = (store: StoreDocument, ms: number) => ListingRead.updateOne({ storeId: store._id }, [{ $set: { startedAt: { $subtract: ["$startedAt", ms] } } }], { updatePipeline: true } as any);
const status = async (store: StoreDocument, itemId: string) => (await InventoryItem.findOne({ storeId: store._id, itemId }).lean())?.status;
const old = (store: StoreDocument, itemId: string) => ({ storeId: store._id, itemId, title: itemId, createdAt: new Date(START - 90 * DAY), lastSyncedAt: new Date(START - 2 * DAY) });

test("account sync: a large store is read in parts, straight after each other, then once a day", async () => {
  const store = await makeStore("parts");
  const last = catalog[N - 1].id;
  await InventoryItem.insertMany([
    { ...old(store, last), status: "ended" }, // wrongly ended
    { ...old(store, "5"), status: "active", quantityAvailable: 1 }, // really gone
    { storeId: store._id, itemId: "7", title: "relisted from the app meanwhile", status: "active", quantityAvailable: 1, createdAt: new Date(Date.now() + 60_000) },
  ], { timestamps: false } as any);
  await Listing.insertMany([{ ...old(store, "5"), active: true }], { timestamps: false } as any);
  const ebay = bigSeller(catalog);
  const run = async () => (await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]))[0];

  process.env.EBAY_LISTING_PART_CALLS = "60"; // this store would fit in one part
  let r = await run();
  let runs = 1;
  assert.match(r.summary, /reading all active listings in parts - [\d,]+ so far · \d+ eBay calls/);
  assert.deepEqual([await status(store, "5"), await hasRecentFullRead(store._id)], ["active", true]);
  while (/in parts/.test(r.summary) && runs < 10) {
    r = await run(); // the very next scheduled sync goes on, although inventory normally runs every 4 hours
    runs++;
  }
  assert.ok(runs >= 2);
  assert.match(r.summary, /all 26,000 active listings read, 1 ended · \d+ eBay calls/);
  assert.deepEqual([await status(store, "5"), await status(store, "7"), await status(store, last)], ["ended", "active", "active"]);
  assert.equal(await Listing.countDocuments({ storeId: store._id, active: true }), N, "the optimizer has them too");
  assert.equal((await Listing.findOne({ storeId: store._id, itemId: "5" }).lean())?.active, false);
  const row = await InventoryItem.findOne({ storeId: store._id, itemId: last }).lean();
  assert.deepEqual([row?.quantityAvailable, row?.price, row?.sku, row?.watchers, row?.imageUrl], [2, 10.5, `S${last}`, 2, `https://img/${last}.jpg`]);

  const before = ebay.calls.length;
  r = await run();
  assert.deepEqual([r.skipped, ebay.calls.length], [true, before], "not again the same day");
  assert.match(r.summary, /not due - next after/);
  // a manual refresh neither
  [r] = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory], { force: true });
  assert.match(r.summary, /all 26,000 active listings read on/);
  assert.equal(ebay.calls.length, before);
  // the optimizer's own sync uses it instead of listing 25,000 again
  const client = Object.assign(new TradingClient(async () => "token"), { call: ebay.call }) as TradingClient;
  assert.equal(await syncListings(store, { trading: client } as any), N);
  assert.equal(ebay.calls.length, before);
  // a day later
  await later(store, DAY);
  await SyncState.updateOne({ storeId: store._id, module: "inventory" }, { $set: { nextAt: new Date(Date.now() - 1) } });
  assert.match((await run()).summary, /of about 26,000 so far/);
});
