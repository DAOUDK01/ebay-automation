/** Listing sync against eBay's bad days: a missing active list, a sudden drop, 10007 errors, a broken-off read, and
 *  the Promotions ad copy that wrote every ad on every sync. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { encrypt } from "../src/lib/crypto";
import { EbayApiError, TradingClient } from "../src/lib/ebay/trading";
import { Listing } from "../src/models/Listing";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { sellingList } from "../src/modules/inventory/ebay";
import { InventoryItem } from "../src/modules/inventory/model";
import { syncInventory } from "../src/modules/inventory/service";
import { Ad } from "../src/modules/promotions/models";
import { saveAds } from "../src/modules/promotions/sync";
import { syncListings } from "../src/services/pipeline";
import { fakeTrading } from "./fakeTrading";

let mongo: MongoMemoryServer;
before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const makeStore = () =>
  Store.create({
    userId: new mongoose.Types.ObjectId(),
    ebayUserId: "shop",
    name: "Shop",
    auth: { refreshTokenEnc: encrypt("rt"), scopes: [] },
    settings: structuredClone(DEFAULT_SETTINGS),
  }) as Promise<StoreDocument>;

const item = (id: string) =>
  `<Item><ItemID>${id}</ItemID><Title>Part ${id}</Title><Quantity>1</Quantity><QuantityAvailable>1</QuantityAvailable>` +
  `<SellingStatus><CurrentPrice currencyID="USD">10</CurrentPrice><QuantitySold>0</QuantitySold></SellingStatus></Item>`;
const list = (name: string, ids: string[], pages = 1) =>
  `<${name}><ItemArray>${ids.map(item).join("")}</ItemArray><PaginationResult><TotalNumberOfPages>${pages}</TotalNumberOfPages>` +
  `<TotalNumberOfEntries>${ids.length}</TotalNumberOfEntries></PaginationResult></${name}>`;
const ctx = (store: StoreDocument, trading: any) => ({ store, clients: { trading } as any, cursor: null, lastSuccessAt: null, log: () => {} });
const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => String(from + i));

test("a first page without the active list is asked again before it counts as 'no listings'", async () => {
  const fake = fakeTrading({
    GetMyeBaySelling: (xml, n) => (xml.includes("<ActiveList>") ? (n === 1 ? "" : list("ActiveList", ["1", "2"])) : ""),
  });
  const r = await sellingList(fake, "ActiveList");
  assert.deepEqual([r.complete, r.rows.map((x) => x.itemId), r.calls], [true, ["1", "2"], 2]);

  // missing twice, with a warning: the read broke off, it is not an empty list
  const warned = fakeTrading({ GetMyeBaySelling: () => "<Errors><SeverityCode>Warning</SeverityCode><ErrorCode>1</ErrorCode></Errors>" });
  const w = await sellingList(warned, "ActiveList");
  assert.deepEqual([w.complete, w.rows.length], [false, 0]);

  // missing twice, no warning: really empty
  const empty = await sellingList(fakeTrading({ GetMyeBaySelling: () => "" }), "ActiveList");
  assert.deepEqual([empty.complete, empty.rows.length], [true, 0]);
});

test("inventory: a sudden drop isn't believed once (nothing ended); the same drop on the next read is", async () => {
  const store = await makeStore();
  await InventoryItem.insertMany(ids(300).map((id) => ({ storeId: store._id, itemId: id, title: id, status: "active", quantityAvailable: 1 })));
  // eBay answers "no active listings" (as on 2026-12-16 for 25,000 of them)
  const none = fakeTrading({ GetMyeBaySelling: () => "" });
  await assert.rejects(syncInventory(ctx(store, none)), /eBay's active list has 0 listings but 300 were active - .*nothing was marked ended/);
  assert.equal(await InventoryItem.countDocuments({ storeId: store._id, status: "active" }), 300);

  // a normal read again: nothing to confirm, the marker is cleared
  const all = fakeTrading({ GetMyeBaySelling: (xml) => (xml.includes("<ActiveList>") ? list("ActiveList", ids(300)) : "") });
  assert.match((await syncInventory(ctx(store, all))).summary, /300 active/);

  // the seller really ended 290 of them: refused once, then confirmed by the next read
  const ten = fakeTrading({ GetMyeBaySelling: (xml) => (xml.includes("<ActiveList>") ? list("ActiveList", ids(10)) : "") });
  await assert.rejects(syncInventory(ctx(store, ten)), /has 10 listings but 300 were active/);
  assert.equal(await InventoryItem.countDocuments({ storeId: store._id, status: "active" }), 300);
  const second = await syncInventory(ctx(store, ten));
  assert.match(second.summary, /10 active .*290 ended/);
  assert.equal(await InventoryItem.countDocuments({ storeId: store._id, status: "active" }), 10);
});

test("eBay's 10007 'System error' is retried for reads, not for writes", async () => {
  const real = globalThis.fetch;
  const fail = (name: string) =>
    new Response(
      `<${name}Response><Ack>Failure</Ack><Errors><SeverityCode>Error</SeverityCode><ErrorCode>10007</ErrorCode>` +
        `<LongMessage>System error. Unable to process your request. Please try again later.</LongMessage></Errors></${name}Response>`,
    );
  let sends = 0;
  globalThis.fetch = (async (_u: any, init: any) => {
    sends++;
    const name = init.headers["X-EBAY-API-CALL-NAME"];
    return sends === 1 || name !== "GetUser" ? fail(name) : new Response(`<GetUserResponse><Ack>Success</Ack><User><UserID>me</UserID></User></GetUserResponse>`);
  }) as typeof fetch;
  try {
    const t = new TradingClient(async () => "token");
    assert.equal(await t.getUserId(), "me", "a read is sent again after 10007");
    assert.equal(sends, 2);
    sends = 0;
    await assert.rejects(t.call("ReviseFixedPriceItem", "<Item/>"), /\[10007\]/);
    assert.equal(sends, 1, "a write is not sent twice");
  } finally {
    globalThis.fetch = real;
  }
});

test("optimizer listing sync: a broken-off read throws; a sudden drop keeps listings active until a second miss", async () => {
  const pageFrom = (pages: Record<number, string>) => {
    const t = new TradingClient(async () => "token");
    (t as any).call = async (_n: string, xml: string) => {
      const p = Number(/<PageNumber>(\d+)</.exec(xml)![1]);
      return fakeTrading({ GetMyeBaySelling: () => pages[p] ?? "" }).call("GetMyeBaySelling", xml);
    };
    return t;
  };
  // page 2 of 3 never comes: no partial list
  const broken = pageFrom({ 1: list("ActiveList", ["1"], 3) });
  await assert.rejects(broken.allActiveListings(), (e: any) => e instanceof EbayApiError && /broke off at page 2 \(1 listings read\)/.test(e.message));

  const store = await makeStore();
  const deps = (t: TradingClient) => ({ trading: t }) as any;
  assert.equal(await syncListings(store, deps(pageFrom({ 1: list("ActiveList", ids(150)) }))), 150);
  // eBay suddenly lists 5: the other 145 stay active this time
  await syncListings(store, deps(pageFrom({ 1: list("ActiveList", ids(5)) })));
  assert.equal(await Listing.countDocuments({ storeId: store._id, active: true }), 150);
  assert.match(String((await Store.findById(store._id))!.runner?.lastError), /only 5 active listings, 145 fewer than before/);
  // still 5: now they really ended
  await syncListings(store, deps(pageFrom({ 1: list("ActiveList", ids(5)) })));
  assert.equal(await Listing.countDocuments({ storeId: store._id, active: true }), 5);
});

test("promotions: the ad copy writes only what changed", async () => {
  const storeId = new mongoose.Types.ObjectId();
  const ad = (id: string, bid = 5, status = "ACTIVE") => ({ campaignId: "C1", adId: id, listingId: "L" + id, bidPercentage: bid, status });
  await saveAds(storeId, "C1", [ad("1"), ad("2"), ad("3")]);
  const before = Object.fromEntries((await Ad.find({ storeId }).lean()).map((a: any) => [a.adId, a.updatedAt.getTime()]));
  await new Promise((r) => setTimeout(r, 5));
  // 1 unchanged, 2 new bid, 3 gone, 4 new
  await saveAds(storeId, "C1", [ad("1"), ad("2", 8), ad("4")]);
  const now = Object.fromEntries((await Ad.find({ storeId }).lean()).map((a: any) => [a.adId, a]));
  assert.deepEqual(Object.keys(now).sort(), ["1", "2", "4"]);
  assert.equal(now["1"].updatedAt.getTime(), before["1"], "an unchanged ad isn't written");
  assert.equal(now["2"].bidPercentage, 8);
  assert.equal(String(now["4"].storeId), String(storeId));
});
