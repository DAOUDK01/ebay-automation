/** Background reading of full listings leaves eBay's daily calls for the syncs that matter. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { encrypt } from "../src/lib/crypto";
import { EbayRateLimited } from "../src/lib/ebay/trading";
import { syncCatalog } from "../src/master/catalog";
import { ListingPart } from "../src/master/models";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import feedback from "../src/modules/feedback";
import { InventoryItem } from "../src/modules/inventory/model";

let mongo: MongoMemoryServer;
before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function makeStore(name: string, n: number) {
  const store = (await Store.create({
    userId: new mongoose.Types.ObjectId(), ebayUserId: name, name, auth: { refreshTokenEnc: encrypt("rt"), scopes: [] }, settings: structuredClone(DEFAULT_SETTINGS),
  })) as StoreDocument;
  await InventoryItem.insertMany(Array.from({ length: n }, (_, i) => ({ storeId: store._id, itemId: `${name}-${i}`, title: `Part ${i}`, status: "active", quantityAvailable: 1 })));
  return store;
}
const run = (store: StoreDocument, getItem: (id: string) => Promise<any>, perRun: number, perDay: number) =>
  syncCatalog({ store, clients: { trading: { getItem } } as any, cursor: null, lastSuccessAt: null, log: () => {} }, perRun, perDay);
const details = (id: string) => ({ itemId: id, title: "Part", itemSpecifics: {}, compatibilityAll: [], compatibilitySample: [] });

test("details: at most perDay in 24 hours, over all stores", async () => {
  const [a, b] = [await makeStore("a", 10), await makeStore("b", 10)];
  let reads = 0;
  const getItem = async (id: string) => (reads++, details(id));
  await run(a, getItem, 4, 6);
  assert.equal(reads, 4);
  await run(b, getItem, 4, 6);
  assert.equal(reads, 6, "the other store gets what is left of the day");
  await run(a, getItem, 4, 6);
  assert.equal(reads, 6, "used up");
  await ListingPart.updateMany({ detailsAt: { $ne: null } }, { $set: { detailsAt: new Date(Date.now() - 25 * 3600_000) } });
  await run(a, getItem, 4, 6);
  assert.equal(reads, 10, "a day later it goes on");
});

test("details: eBay's call limit stops the reading at once and marks no listing as failed", async () => {
  await ListingPart.deleteMany({});
  const store = await makeStore("c", 5);
  let calls = 0;
  const r = await run(store, async () => {
    calls++;
    throw new EbayRateLimited("GetItem", "used up");
  }, 5, 100);
  assert.equal(calls, 1);
  assert.match(r.summary!, /5 listings indexed.*daily call limit is used up/);
  assert.equal(await ListingPart.countDocuments({ storeId: store._id, detailsAt: null, detailsError: "" }), 5);
});

test("feedback is not read on every 15-minute sync", () => assert.equal(feedback.minIntervalMin, 60));
