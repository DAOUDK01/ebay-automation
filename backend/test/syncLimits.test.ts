/**
 * Account syncs can't block a store's jobs: eBay's call limit (518) fails fast and the module backs off,
 * inventory's full read runs at most every 4h and reads every page, syncs are time-limited and cancellable.
 * Fake eBay clients only - no network.
 */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { encrypt } from "../src/lib/crypto";
import { LEGACY_SCOPES } from "../src/lib/ebay/auth";
import { EbayRateLimited, TradingClient } from "../src/lib/ebay/trading";
import type { EbayItem } from "../src/lib/ebay/types";
import { Job } from "../src/models/Job";
import { Listing } from "../src/models/Listing";
import { Proposal } from "../src/models/Proposal";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { SyncState } from "../src/models/SyncState";
import inventory from "../src/modules/inventory";
import { InventoryItem } from "../src/modules/inventory/model";
import type { AccountModule } from "../src/modules/types";
import { runAccountSync } from "../src/services/accountSync";
import { jobCancelled } from "../src/services/jobs";
import { runBatch, type PipelineDeps } from "../src/services/pipeline";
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
    ebayUserId: `seller${Math.random()}`,
    name: "Shop",
    auth: { refreshTokenEnc: encrypt("rt"), scopes: LEGACY_SCOPES },
    settings: structuredClone(DEFAULT_SETTINGS),
  }) as Promise<StoreDocument>;

const state = (store: StoreDocument, module: string) => SyncState.findOne({ storeId: store._id, module }).lean();
const minutesFromNow = (d: Date | null | undefined) => Math.round(((d?.getTime() ?? 0) - Date.now()) / 60_000);
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const limited = (name = "GetMyeBaySelling") => new EbayRateLimited(name, "Call usage limit has been reached.");

/** A cheap module that always works, to show the other modules keep running. */
function okModule(key: AccountModule["key"] = "orders") {
  const m: AccountModule & { runs: number } = {
    key,
    label: key,
    ready: true,
    runs: 0,
    sync: async () => {
      m.runs++;
      return { summary: "fine" };
    },
  };
  return m;
}

// ------------------------------------------------------------------ fake GetMyeBaySelling

const itemXml = (id: string, qty = 1) =>
  `<Item><ItemID>${id}</ItemID><Title>Part ${id}</Title><Quantity>${qty}</Quantity>` +
  `<SellingStatus><CurrentPrice currencyID="USD">10.00</CurrentPrice><QuantitySold>0</QuantitySold></SellingStatus>` +
  `<ListingType>FixedPriceItem</ListingType></Item>`;
const pagination = (pages: number, entries: number) =>
  `<PaginationResult><TotalNumberOfPages>${pages}</TotalNumberOfPages><TotalNumberOfEntries>${entries}</TotalNumberOfEntries></PaginationResult>`;

/**
 * `active` = the store's active item ids (200 per page). `brokenPage` = that page comes back empty although eBay
 * announced more; `reportedTotal` = what eBay says TotalNumberOfEntries is; `sold` = ids in the 60-day sold list.
 */
function selling(o: { active: string[]; brokenPage?: number; reportedTotal?: number; sold?: string[]; limitedFrom?: number }) {
  const pages = Math.max(1, Math.ceil(o.active.length / 200));
  return fakeTrading({
    GetMyeBaySelling: (xml, n) => {
      if (o.limitedFrom && n >= o.limitedFrom) return limited();
      const p = Number(/<PageNumber>(\d+)</.exec(xml)![1]);
      if (xml.includes("<ActiveList>")) {
        const ids = p === o.brokenPage ? [] : o.active.slice((p - 1) * 200, p * 200);
        return `<ActiveList><ItemArray>${ids.map((id) => itemXml(id)).join("")}</ItemArray>${pagination(pages, o.reportedTotal ?? o.active.length)}</ActiveList>`;
      }
      if (xml.includes("<UnsoldList>")) return `<UnsoldList><ItemArray></ItemArray>${pagination(1, 0)}</UnsoldList>`;
      const sold = (o.sold ?? []).map((id) => `<OrderTransaction><Transaction>${itemXml(id)}</Transaction></OrderTransaction>`).join("");
      return `<SoldList><OrderTransactionArray>${sold}</OrderTransactionArray>${pagination(1, (o.sold ?? []).length)}</SoldList>`;
    },
  });
}
const ids = (n: number, prefix = "") => Array.from({ length: n }, (_, i) => `${prefix}${100000 + i}`);
const activeIn = async (store: StoreDocument) => InventoryItem.countDocuments({ storeId: store._id, status: "active" });
const statusOf = async (store: StoreDocument, itemId: string) => (await InventoryItem.findOne({ storeId: store._id, itemId }).lean())?.status;

// ------------------------------------------------------------------ 518: fail fast

test("Trading 518: a call that can't give up fails at once instead of sleeping 30 minutes", async () => {
  const real = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = (async () => {
    sends++;
    return new Response(
      "<GetItemResponse><Ack>Failure</Ack><Errors><SeverityCode>Error</SeverityCode><ErrorCode>518</ErrorCode>" +
        "<LongMessage>Call usage limit has been reached.</LongMessage></Errors></GetItemResponse>",
    );
  }) as typeof fetch;
  try {
    const t = new TradingClient(async () => "token");
    const started = Date.now();
    await assert.rejects(t.getItem("123"), (e: any) => {
      assert.ok(e instanceof EbayRateLimited);
      assert.match(e.message, /call limit .*\(GetItem, error 518\) - not retried\. Call usage limit has been reached\./);
      return true;
    });
    assert.equal(sends, 1, "not retried");
    assert.ok(Date.now() - started < 2000);
  } finally {
    globalThis.fetch = real;
  }
});

test("rate-limited module: fails fast with a clear error, backs off 1h then 2h, the other modules keep running", async () => {
  const store = await makeStore();
  const orders = okModule();
  const ebay = selling({ active: ["1"], limitedFrom: 1 });
  const mods = [inventory, orders];

  const started = Date.now();
  let runs = await runAccountSync(store, undefined, { trading: ebay } as any, mods);
  assert.ok(Date.now() - started < 3000, "no 30-minute wait inside the job");
  assert.deepEqual(runs.map((r) => [r.module, r.ok]), [["inventory", false], ["orders", true]]);
  assert.match(runs[0].summary, /call limit .*GetMyeBaySelling, error 518.*Inventory waits until \d\d:\d\d UTC \(1h\); the other modules keep running/);
  let st = await state(store, "inventory");
  assert.equal(st?.failures, 1);
  assert.equal(minutesFromNow(st?.backoffUntil), 60);
  assert.match(st!.error, /Inventory waits until/);
  assert.equal(ebay.callsTo("GetMyeBaySelling").length, 1, "stopped at the first 518");

  // scheduled runs leave it alone while it backs off (no eBay call); orders still run
  runs = await runAccountSync(store, undefined, { trading: ebay } as any, mods);
  assert.deepEqual(runs.map((r) => [r.module, r.ok, !!r.skipped]), [["inventory", false, true], ["orders", true, false]]);
  assert.match(runs[0].summary, /waiting until \d\d:\d\d UTC/);
  assert.equal(ebay.callsTo("GetMyeBaySelling").length, 1);
  assert.equal(orders.runs, 2);

  // a manual refresh tries anyway; still limited -> twice as long
  await runAccountSync(store, ["inventory"], { trading: ebay } as any, mods, { force: true });
  st = await state(store, "inventory");
  assert.equal(st?.failures, 2);
  assert.equal(minutesFromNow(st?.backoffUntil), 120);

  // once eBay answers again, the back-off is cleared
  const fine = selling({ active: ["1"] });
  runs = await runAccountSync(store, ["inventory"], { trading: fine } as any, mods, { force: true });
  assert.equal(runs[0].ok, true, runs[0].summary);
  st = await state(store, "inventory");
  assert.deepEqual([st?.failures, st?.backoffUntil, st?.error], [0, null, ""]);
});

// ------------------------------------------------------------------ inventory: how often, how much

test("inventory: the full read runs at most every 4 hours from the background; a manual refresh runs it", async () => {
  const store = await makeStore();
  const ebay = selling({ active: ids(450) });
  let runs = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]);
  assert.equal(runs[0].ok, true, runs[0].summary);
  assert.match(runs[0].summary, /450 active .* · 5 eBay calls/, "3 active pages + unsold + sold");
  const first = await state(store, "inventory");

  // every 5 minutes: skipped, no eBay call, status untouched
  for (let i = 0; i < 3; i++) {
    runs = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]);
    assert.equal(runs[0].skipped, true);
    assert.match(runs[0].summary, /not due - refreshed at .*, next after \d\d:\d\d UTC \(every 4h\)/);
  }
  assert.equal(ebay.calls.length, 5);
  const later = await state(store, "inventory");
  assert.deepEqual([later?.lastSuccessAt, later?.summary], [first?.lastSuccessAt, first?.summary]);

  // Refresh / Sync now
  await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory], { force: true });
  assert.equal(ebay.calls.length, 10);

  // 4 hours later the background runs it again
  await SyncState.updateOne({ storeId: store._id, module: "inventory" }, { $set: { lastSuccessAt: new Date(Date.now() - 241 * 60_000) } });
  runs = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]);
  assert.equal(runs[0].skipped, undefined);
  assert.equal(ebay.calls.length, 15);
});

test("inventory: reads all 8,005 active listings (41 pages), not just the first 5,000", async () => {
  const store = await makeStore();
  await InventoryItem.create({ storeId: store._id, itemId: "999", title: "Ended on eBay", status: "active", quantityAvailable: 1 });
  const ebay = selling({ active: ids(8005) });
  const [run] = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]);
  assert.equal(run.ok, true, run.summary);
  assert.equal(ebay.calls.filter((c) => c.xml.includes("<ActiveList>")).length, 41);
  assert.equal(await activeIn(store), 8005);
  assert.equal(await statusOf(store, "108004"), "active", "the last listing, on page 41");
  assert.equal(await statusOf(store, "999"), "ended", "a complete read may mark missing listings ended");
  assert.match(run.summary, /8005 active .*1 ended · 43 eBay calls/);
});

test("inventory: a read that breaks off part-way marks nothing ended and is retried soon", async () => {
  const store = await makeStore();
  const all = ids(1000); // 5 pages
  await InventoryItem.create([
    { storeId: store._id, itemId: all[900], title: "live, on page 5", status: "active", quantityAvailable: 2 },
    { storeId: store._id, itemId: all[950], title: "live, on page 5, sold one", status: "active", quantityAvailable: 1 },
  ]);
  const ebay = selling({ active: all, brokenPage: 3, sold: [all[950]] });
  const [run] = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]);
  assert.equal(run.ok, false);
  assert.match(run.summary, /active list broke off at page 3 of 5 \(400 of 1000 active listings read\) - saved those, marked nothing ended - tries again after/);
  assert.equal(await statusOf(store, all[900]), "active", "not seen != ended");
  assert.equal(await statusOf(store, all[950]), "active", "the sold list doesn't end a live multi-quantity listing");
  assert.equal(await statusOf(store, all[0]), "active", "what came back is saved");
  assert.equal(await activeIn(store), 402);
  assert.equal(minutesFromNow((await state(store, "inventory"))?.backoffUntil), 15, "retried in 15 min, not every 5");
});

test("inventory: listings that moved between pages while reading -> nothing marked ended this time", async () => {
  const store = await makeStore();
  await InventoryItem.create({ storeId: store._id, itemId: "777", title: "maybe skipped by a page shift", status: "active", quantityAvailable: 1 });
  // eBay counts 451 listings but only 450 distinct ones came back
  const ebay = selling({ active: ids(450), reportedTotal: 451 });
  const [run] = await runAccountSync(store, ["inventory"], { trading: ebay } as any, [inventory]);
  assert.equal(run.ok, true, run.summary);
  assert.match(run.summary, /1 listings changed while reading - ended ones are checked next time/);
  assert.equal(await statusOf(store, "777"), "active");
});

// ------------------------------------------------------------------ time limits + cancel

/** A module that makes `calls` slow eBay calls through ctx.clients (so the guard sees each one). */
function slowModule(key: AccountModule["key"], calls: number, msPerCall: number, extra: Partial<AccountModule> = {}) {
  const t = fakeTrading({ GetUser: () => "<User><UserID>me</UserID></User>" });
  const m: AccountModule = {
    key,
    label: key,
    ready: true,
    ...extra,
    sync: async (ctx) => {
      for (let i = 0; i < calls; i++) {
        await (ctx.clients.trading as any).call("GetUser", "");
        await delay(msPerCall);
      }
      return { summary: `${calls} calls` };
    },
  };
  return { m, t };
}

test("cancel: a running account sync stops within seconds, also mid-module, and makes no more eBay calls", async () => {
  const store = await makeStore();
  const job = await Job.create({ storeId: store._id, type: "account_sync", status: "running" });
  const { m, t } = slowModule("messages", 1000, 10);
  const orders = okModule();
  // what the cancel link (POST /stores/:id/jobs/:jobId/cancel) does
  setTimeout(() => void Job.updateOne({ _id: job._id }, { $set: { status: "cancelled" } }).exec(), 100);

  const started = Date.now();
  const runs = await runAccountSync(store, undefined, { trading: t } as any, [m, orders], {
    shouldStop: () => jobCancelled(job._id),
    pollMs: 20,
  });
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  assert.deepEqual(runs.map((r) => [r.module, r.ok]), [["messages", false], ["orders", false]]);
  assert.match(runs[0].summary, /cancelled/);
  assert.match(runs[1].summary, /not run - the account sync was cancelled/);
  assert.equal(orders.runs, 0);
  const made = t.calls.length;
  await delay(150);
  assert.ok(t.calls.length <= made + 1, "the given-up sync makes no further eBay calls");
  const st = await state(store, "messages");
  assert.equal(st?.failures, 0, "a cancel is not a failure");
  assert.equal(st?.backoffUntil, null);
});

test("time limits: a stuck module is stopped and the rest still run; a busy one is not cut short", async () => {
  const store = await makeStore();
  const t = fakeTrading({ GetUser: () => "<User/>" });
  const stuck: AccountModule = {
    key: "messages",
    label: "Messages",
    ready: true,
    sync: async (ctx) => {
      await (ctx.clients.trading as any).call("GetUser", "");
      return new Promise<never>(() => {}); // never answers
    },
  };
  const busy = slowModule("feedback", 30, 10); // 300+ ms of steady calls, each gap far below the idle limit
  const orders = okModule();
  const runs = await runAccountSync(store, undefined, { trading: t } as any, [stuck, busy.m, orders], { idleLimitMs: 150, pollMs: 20 });
  assert.deepEqual(runs.map((r) => [r.module, r.ok]), [["messages", false], ["feedback", true], ["orders", true]]);
  assert.match(runs[0].summary, /stopped - no eBay call for 150 ms, it looked stuck/);
  assert.equal(orders.runs, 1);
});

test("time limits: a module over its own limit is stopped, and its later eBay calls are refused", async () => {
  const store = await makeStore();
  const { m, t } = slowModule("inventory", 1000, 5, { timeLimitMin: 0.003 }); // 180 ms
  const [run] = await runAccountSync(store, undefined, { trading: t } as any, [m], { pollMs: 20 });
  assert.equal(run.ok, false);
  assert.match(run.summary, /stopped - took longer than 180 ms/);
  const made = t.calls.length;
  await delay(100);
  assert.ok(t.calls.length <= made + 1);
});

test("time limits: the whole account sync has a budget; modules after it wait for the next run", async () => {
  const store = await makeStore();
  const first = slowModule("messages", 1000, 5);
  const orders = okModule();
  const runs = await runAccountSync(store, undefined, { trading: first.t } as any, [first.m, orders], { timeLimitMs: 150, pollMs: 20 });
  assert.match(runs[0].summary, /used up its time/);
  assert.equal(runs[1].skipped, true);
  assert.equal(orders.runs, 0);
});

// ------------------------------------------------------------------ batches

test("batch: eBay's call limit stops the batch at once; the listing isn't marked failed", async () => {
  const store = await makeStore();
  await Listing.create(["1", "2", "3"].map((itemId) => ({ storeId: store._id, itemId, title: `Part ${itemId}`, active: true })));
  let gets = 0;
  const deps: PipelineDeps = {
    trading: {
      allActiveListings: async () => [],
      getItem: async (): Promise<EbayItem> => {
        gets++;
        throw limited("GetItem");
      },
      reviseItem: async () => [],
    },
    rest: { aspectsForCategory: async () => [], competitorsFor: async () => ({ query: "", competitors: [] }) },
    suggest: async () => {
      throw new Error("not reached");
    },
    sleep: async () => {},
  };
  const batch = await runBatch(store, deps, { itemIds: ["1", "2", "3"] });
  assert.equal(gets, 1, "the other listings are not tried");
  assert.match(batch!.error ?? "", /call limit .*GetItem.* - batch stopped; the rest are picked up by a later batch/);
  assert.equal(await Proposal.countDocuments({ batchId: batch!._id }), 0);
  assert.ok(!(await Listing.findOne({ storeId: store._id, itemId: "1" }).lean())?.lastErrorAt, "no 24h error wait");
});
