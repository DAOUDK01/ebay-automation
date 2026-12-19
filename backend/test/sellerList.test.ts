/** Stores with more than 25,000 active listings: GetMyeBaySelling is capped there, GetSellerList isn't. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { encrypt } from "../src/lib/crypto";
import { endTimeSlices, readSellerList, RENEWING_MS } from "../src/lib/ebay/sellerList";
import { TradingClient } from "../src/lib/ebay/trading";
import { Listing } from "../src/models/Listing";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { InventoryItem } from "../src/modules/inventory/model";
import { syncInventory } from "../src/modules/inventory/service";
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

const DAY = 86_400_000;
const N = 26_000;
const START = Date.now();
/** id -> end time: spread over the next 31 days, like monthly renewals */
const catalog = Array.from({ length: N }, (_, i) => ({ id: String(100_000 + i), end: START + 60_000 + Math.floor((i / N) * 31 * DAY) }));

const item = (id: string, end: number, status = "Active") =>
  `<Item><ItemID>${id}</ItemID><Title>Part ${id}</Title><SKU>S${id}</SKU><Quantity>3</Quantity><ListingType>FixedPriceItem</ListingType><WatchCount>2</WatchCount>` +
  `<SellingStatus><CurrentPrice currencyID="USD">10.5</CurrentPrice><QuantitySold>1</QuantitySold><ListingStatus>${status}</ListingStatus></SellingStatus>` +
  `<PictureDetails><PictureURL>https://img/${id}.jpg</PictureURL><PictureURL>https://img/b.jpg</PictureURL></PictureDetails>` +
  `<ListingDetails><EndTime>${new Date(end).toISOString()}</EndTime></ListingDetails></Item>`;

function bigSeller(o: { listings?: typeof catalog; extra?: string; emptyPage?: boolean; uncounted?: number; repeat?: boolean; noPages?: boolean; inflate?: number } = {}) {
  const listings = o.listings ?? catalog;
  return fakeTrading({
    GetMyeBaySelling: (xml) =>
      xml.includes("<ActiveList>")
        ? `<ActiveList><ItemArray>${listings.slice(0, 25_000).slice((Number(/<PageNumber>(\d+)</.exec(xml)![1]) - 1) * 200, Number(/<PageNumber>(\d+)</.exec(xml)![1]) * 200).map((l) => item(l.id, l.end)).join("")}</ItemArray><PaginationResult><TotalNumberOfPages>125</TotalNumberOfPages><TotalNumberOfEntries>25000</TotalNumberOfEntries></PaginationResult></ActiveList>`
        : "",
    GetSellerList: (xml) => {
      const at = (tag: string) => Date.parse(new RegExp(`<${tag}>([^<]+)<`).exec(xml)![1]);
      const page = Number(/<PageNumber>(\d+)</.exec(xml)![1]);
      const [from, to] = [at("EndTimeFrom"), at("EndTimeTo")];
      assert.ok(to - from < 120 * DAY, "eBay refuses 120 days or more");
      const rows = listings.filter((l) => l.end >= from && l.end < to);
      const pages = Math.ceil(rows.length / 200);
      const first = from > START && from < START + DAY; // the slice after the about-to-renew one
      const past = from < START;
      const at1 = o.repeat ? 1 : page;
      const body = o.emptyPage && page === 2 ? "" : rows.slice((at1 - 1) * 200, at1 * 200).map((l) => item(l.id, l.end)).join("");
      return (
        `<HasMoreItems>${page < pages}</HasMoreItems><ItemArray>${body}${past && page === 1 ? (o.extra ?? "") : ""}</ItemArray>` +
        `<PaginationResult><TotalNumberOfPages>${o.noPages ? "" : pages * (o.inflate ?? 1)}</TotalNumberOfPages><TotalNumberOfEntries>${rows.length + (first ? (o.uncounted ?? 0) : 0)}</TotalNumberOfEntries></PaginationResult>`
      );
    },
  });
}

const makeStore = (name: string) =>
  Store.create({ userId: new mongoose.Types.ObjectId(), ebayUserId: name, name, auth: { refreshTokenEnc: encrypt("rt"), scopes: [] }, settings: structuredClone(DEFAULT_SETTINGS) }) as Promise<StoreDocument>;
const ctx = (store: StoreDocument, trading: any) => ({ store, clients: { trading } as any, cursor: null, lastSuccessAt: null, log: () => {} });

test("end-date slices join up and stay under eBay's 120 days", () => {
  const s = endTimeSlices(START);
  for (let i = 1; i < s.length; i++) assert.equal(s[i][0], s[i - 1][1]);
  assert.ok(s[0][0] < START && s.at(-1)![1] - START >= 100 * DAY && s.every(([a, b]) => b - a < 120 * DAY));
});

test("reads every listing once; just-ended ones are left out; asks only for the fields it uses", async () => {
  const fake = bigSeller({ extra: item("9", START - 1000, "Completed") });
  const r = await readSellerList(fake);
  assert.deepEqual([r.items.length, r.complete, r.missing, r.problem], [N, true, 0, ""]);
  const xml = fake.callsTo("GetSellerList")[0].xml;
  assert.match(xml, /<OutputSelector>ItemArray\.Item\.Title<\/OutputSelector>/);
  assert.doesNotMatch(xml, /Description/);
});

test("a read that breaks off, comes back too small, or can't be counted is never taken as the whole list", async () => {
  const broken = await readSellerList(bigSeller({ emptyPage: true }));
  assert.equal(broken.complete, false);
  assert.match(broken.problem, /page 2 of \d+ came back empty/);
  const small = await readSellerList(bigSeller({ listings: catalog.slice(0, 300) }));
  assert.match(small.problem, /only 300 listings, but there are at least 25000/);
  const uncounted = await readSellerList(bigSeller({ uncounted: 4 }));
  assert.deepEqual([uncounted.complete, uncounted.missing], [true, 4]);
  // eBay's own errors (e.g. the call limit) come through unchanged
  await assert.rejects(readSellerList(fakeTrading({ GetSellerList: () => new Error("limit used up") })), /limit used up/);
});

test("the read always ends soon: too many listings, repeated pages or no page count", async () => {
  const slices = endTimeSlices(START).length;
  // as on 2026-12-19, when paging on without knowing the end took 3 hours
  const huge = bigSeller({ inflate: 20 });
  const r = await readSellerList(huge);
  assert.deepEqual([r.tooMany, r.complete, r.items.length, r.total], [true, false, 0, N]);
  assert.equal(huge.calls.length, slices, "only counted");
  assert.match(r.problem, /about 26000 active listings, more than one read may use/);

  const repeats = bigSeller({ repeat: true });
  assert.match((await readSellerList(repeats)).problem, /repeats earlier listings/);
  assert.ok(repeats.calls.length < slices + 10);
  const noPages = bigSeller({ noPages: true });
  assert.match((await readSellerList(noPages)).problem, /didn't say how many pages/);
  assert.ok(noPages.calls.length <= slices);
});

test("inventory: more than 25,000 stay active, wrongly ended ones come back, really ended ones end", async () => {
  const store = await makeStore("big_inventory");
  const last = catalog[N - 1].id;
  await InventoryItem.insertMany([
    { storeId: store._id, itemId: last, title: "wrongly ended", status: "ended", quantityAvailable: 0 },
    { storeId: store._id, itemId: "5", title: "really gone", status: "active", quantityAvailable: 1 },
    { storeId: store._id, itemId: "6", title: "renewing now", status: "active", quantityAvailable: 1, endTime: new Date(Date.now() + RENEWING_MS / 4) },
  ]);
  const status = async (itemId: string) => (await InventoryItem.findOne({ storeId: store._id, itemId }).lean())?.status;
  // when the full read isn't possible it carries on with eBay's 25,000 and ends nothing
  for (const o of [{ emptyPage: true }, { inflate: 20 }]) {
    const part = await syncInventory(ctx(store, bigSeller(o)));
    assert.match(part.summary!, /25000 active .*; nothing marked ended/);
    assert.deepEqual([await status("5"), await status(last)], ["active", "ended"]);
  }
  const r = await syncInventory(ctx(store, bigSeller()));
  assert.match(r.summary!, /26000 active .*1 ended/);
  assert.deepEqual([await status("5"), await status("6"), await status(last)], ["ended", "active", "active"]);
  assert.equal(await InventoryItem.countDocuments({ storeId: store._id, status: "active" }), N + 1);
  const back = await InventoryItem.findOne({ storeId: store._id, itemId: last }).lean();
  assert.deepEqual([back?.quantityAvailable, back?.price, back?.sku, back?.watchers, back?.imageUrl], [2, 10.5, `S${last}`, 2, `https://img/${last}.jpg`]);
});

test("optimizer: syncs all of them; when that isn't possible it syncs 25,000 and ends nothing", async () => {
  const store = await makeStore("big_optimizer");
  const client = (fake: ReturnType<typeof fakeTrading>) => Object.assign(new TradingClient(async () => "token"), { call: fake.call }) as TradingClient;
  assert.equal(await syncListings(store, { trading: client(bigSeller()) } as any), N);
  assert.equal(await Listing.countDocuments({ storeId: store._id, active: true }), N);
  for (const o of [{ emptyPage: true }, { inflate: 20 }]) {
    assert.equal(await syncListings(store, { trading: client(bigSeller(o)) } as any), 25_000);
    assert.equal(await Listing.countDocuments({ storeId: store._id, active: true }), N);
  }
  const l = await Listing.findOne({ storeId: store._id, itemId: catalog[0].id }).lean();
  assert.equal(l?.imageUrl, `https://img/${catalog[0].id}.jpg`);
});
