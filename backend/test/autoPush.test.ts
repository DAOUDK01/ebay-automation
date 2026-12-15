/** Stopping automatic pushes: Pause, Review mode and cancel, through the real routes. Fake eBay + Claude. */
process.env.JWT_SECRET = "test-secret";
process.env.ALLOW_REGISTRATION = "true";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import { TradingClient } from "../src/lib/ebay/trading";
import { Batch } from "../src/models/Batch";
import { Job } from "../src/models/Job";
import { Proposal } from "../src/models/Proposal";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import * as jobs from "../src/services/jobs";
import { pushProposals, runBatch, settleOrphanBatches, type PipelineDeps } from "../src/services/pipeline";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let userId = "";

async function call(path: string, method = "GET", body?: unknown) {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return { status: res.status, json: (await res.json()) as any };
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  await call("/auth/register", "POST", { email: "stop@example.com", password: "password123", name: "S" });
  userId = (await call("/auth/me")).json.user.id;
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

const IDS = ["1", "2", "3", "4", "5"];
let n = 0;

interface Options {
  mode?: "review" | "auto";
  enabled?: boolean;
  trigger?: "schedule" | "manual";
  /** the batch is already optimized: the job only has the push left (as after a restart) */
  optimized?: "review" | "auto";
  onOptimize?: (k: number) => Promise<unknown>;
  onRevise?: (k: number) => Promise<unknown>;
}

async function setup(o: Options = {}) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.mode = o.mode ?? "auto";
  settings.modules.shipping.enabled = false;
  settings.modules.description.enabled = false;
  const store = (await Store.create({
    userId,
    ebayUserId: `stop_${++n}`,
    name: `Stop ${n}`,
    auth: { refreshTokenEnc: encrypt("x"), scopes: [] },
    settings,
    runner: { enabled: o.enabled ?? true, lastError: "" },
  })) as StoreDocument;
  const storeId = store._id;
  const trigger = o.trigger ?? "schedule";
  const job = await Job.create({ storeId, type: "batch", status: "running", payload: { trigger }, runAt: new Date() });
  let batchId: mongoose.Types.ObjectId | undefined;
  if (o.optimized) {
    const b = await Batch.create({ storeId, number: 1, mode: o.optimized, trigger, status: "running", jobId: job._id, itemIds: IDS, counts: { total: IDS.length } });
    batchId = b._id as mongoose.Types.ObjectId;
    await Proposal.insertMany(IDS.map((itemId) => ({ storeId, batchId, itemId, status: "proposed", changes: { title: `New title ${itemId}` } })));
  }

  const pushed: string[] = [];
  let reads = 0;
  const deps = {
    trading: {
      getItem: async (itemId: string) => {
        await o.onOptimize?.(++reads);
        return {
          itemId, title: "Acme Front Engine Mount AC-5551", listingType: "FixedPriceItem", conditionId: "1000", condition: "New",
          categoryId: "1", price: 40, currency: "USD", itemSpecifics: { Brand: ["Acme"] }, variationNames: [],
          compatibilitySample: [], shipping: { options: [] }, descriptionText: "",
        };
      },
      reviseItem: async (itemId: string) => {
        pushed.push(itemId);
        await o.onRevise?.(pushed.length);
        return [];
      },
    },
    rest: { aspectsForCategory: async () => [], competitorsFor: async () => ({ query: "", competitors: [] }) },
    suggest: async () => ({
      suggestion: { title: "Acme Front Left Engine Mount AC-5551 New", item_specifics: [], recommended_price: 0, compatibility: [] },
      costUsd: 0, inputTokens: 0, outputTokens: 0,
    }),
    sleep: async () => {},
  } as unknown as PipelineDeps;

  return {
    store, storeId, job, pushed, deps, batchId,
    pause: () => call(`/stores/${storeId}/runner`, "POST", { enabled: false }),
    resume: () => call(`/stores/${storeId}/runner`, "POST", { enabled: true }),
    review: () => call(`/stores/${storeId}`, "PATCH", { settings: { ...settings, mode: "review" } }),
    run: async () =>
      (await runBatch(store, deps, { itemIds: IDS, trigger, jobId: job._id, shouldStop: () => jobs.jobCancelled(job._id) }))!,
    waiting: async () => (await Proposal.find({ storeId, status: { $in: ["proposed", "approved"] } }).lean()).map((p) => p.itemId).sort(),
  };
}

test("no interruption: auto pushes everything", async () => {
  const t = await setup();
  const b = await t.run();
  assert.deepEqual(t.pushed, IDS);
  assert.equal(b.status, "done");
});

test("Pause mid-push: the one being sent finishes, nothing after it", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({ optimized: "auto", onRevise: async (k) => k === 2 && t.pause() });
  const b = await t.run();
  assert.deepEqual(t.pushed, ["1", "2"]);
  assert.deepEqual(await t.waiting(), ["3", "4", "5"]);
  assert.equal(b.status, "review");
  assert.equal(b.push!.done, 2);
  assert.equal(b.push!.total, 5);
  assert.match(b.error ?? "", /push stopped/);
});

test("Review mode mid-push: stops before the next listing", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({ optimized: "auto", onRevise: async (k) => k === 2 && t.review() });
  const b = await t.run();
  assert.deepEqual(t.pushed, ["1", "2"]);
  assert.equal(b.status, "review");
  assert.match(b.error ?? "", /Review mode/);
});

test("Pause and at once un-pause: the stopped batch stays stopped", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({
    optimized: "auto",
    onRevise: async (k) => {
      if (k !== 1) return;
      await t.pause();
      await t.resume();
    },
  });
  await t.run();
  assert.deepEqual(t.pushed, ["1"]);
});

test("Pause while optimizing: what was finished is left for review", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({ onOptimize: async (k) => k === 2 && t.pause() });
  const b = await t.run();
  assert.deepEqual(t.pushed, []);
  assert.deepEqual(await t.waiting(), ["1", "2"]);
  assert.equal(b.status, "review");
});

test("Pause on the last listing: still no push", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({ onOptimize: async (k) => k === IDS.length && t.pause() });
  await t.run();
  assert.deepEqual(t.pushed, []);
});

test("Review mode while optimizing: the batch finishes, and waits for review", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({ onOptimize: async (k) => k === 2 && t.review() });
  const b = await t.run();
  assert.deepEqual(t.pushed, []);
  assert.deepEqual(await t.waiting(), IDS);
  assert.equal(b.status, "review");
});

test("a scheduled batch queued just as the runner was paused doesn't push", async () => {
  const t = await setup({ enabled: false, trigger: "schedule" });
  await t.run();
  assert.deepEqual(t.pushed, []);
});

for (const [name, response] of [
  ["server error", () => new Response("unavailable", { status: 503 })],
  [
    "rate limit (30-minute wait)",
    () =>
      new Response(
        "<ReviseFixedPriceItemResponse><Ack>Failure</Ack><Errors><SeverityCode>Error</SeverityCode><ErrorCode>518</ErrorCode><LongMessage>limit</LongMessage></Errors></ReviseFixedPriceItemResponse>",
      ),
  ],
] as const) {
  test(`Pause while eBay's client waits to retry after a ${name}: not sent again`, { timeout: 20_000 }, async () => {
    const t = await setup({ optimized: "auto" });
    const real = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("127.0.0.1")) return real(url, init);
      sends++;
      setTimeout(() => void t.pause(), 100);
      return response();
    };
    try {
      const trading = new TradingClient(async () => "token");
      t.deps.trading.reviseItem = trading.reviseItem.bind(trading);
      const b = await t.run();
      assert.equal(sends, 1);
      assert.equal(b.status, "review");
      assert.deepEqual(await t.waiting(), IDS, "not marked failed or pushed");
    } finally {
      globalThis.fetch = real;
    }
  });
}

test("a batch started by hand while paused still follows auto mode", async () => {
  const t = await setup({ enabled: false, trigger: "manual" });
  await t.run();
  assert.deepEqual(t.pushed, IDS);
});

test("a batch that began in review never auto-pushes, even resumed after a switch to auto", async () => {
  const t = await setup({ mode: "auto", optimized: "review" });
  const b = await t.run();
  assert.deepEqual(t.pushed, []);
  assert.equal(b.status, "review");
});

test("a removed job counts as stopped", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  t = await setup({ optimized: "auto", onRevise: async (k) => k === 1 && Job.deleteOne({ _id: t.job._id }) });
  await t.run();
  assert.deepEqual(t.pushed, ["1"]);
});

test("approved push by hand: Pause leaves it alone, cancel stops it", async () => {
  let t!: Awaited<ReturnType<typeof setup>>;
  let pushJob: any;
  t = await setup({
    mode: "review",
    optimized: "review",
    onRevise: async (k) => {
      if (k === 1) await t.pause();
      if (k === 3) await call(`/stores/${t.storeId}/jobs/${pushJob._id}/cancel`, "POST");
    },
  });
  await Proposal.updateMany({ batchId: t.batchId }, { $set: { status: "approved" } });
  pushJob = await Job.create({ storeId: t.storeId, type: "push", status: "running", payload: { batchId: String(t.batchId) }, runAt: new Date() });
  await pushProposals(t.store, t.deps, t.batchId!, ["approved"], async () => ((await jobs.jobCancelled(pushJob._id)) ? "cancelled" : ""));
  assert.deepEqual(t.pushed, ["1", "2", "3"]);
  assert.deepEqual(await t.waiting(), ["4", "5"]);
  const b = (await Batch.findById(t.batchId).lean())!;
  assert.equal(b.status, "review");
  assert.match(b.error ?? "", /push stopped/);
});

test("a stopped push can't leave its batch stuck on 'pushing'", async () => {
  const t = await setup({ optimized: "auto" });
  const status = async () => (await Batch.findById(t.batchId).lean())!.status;
  const set = (ago: number, push: object) =>
    Batch.collection.updateOne({ _id: t.batchId }, { $set: { status: "pushing", push, updatedAt: new Date(Date.now() - ago) } });

  await set(20 * 60_000, { total: 5, done: 2, startedAt: new Date() });
  await settleOrphanBatches(t.storeId);
  assert.equal(await status(), "pushing", "its job is still running");

  await Job.updateOne({ _id: t.job._id }, { $set: { status: "cancelled" } });
  await set(5000, { total: 5, done: 2, startedAt: new Date() });
  await settleOrphanBatches(t.storeId);
  assert.equal(await status(), "pushing", "the listing being sent may still be finishing");

  await set(20 * 60_000, { total: 5, done: 2, startedAt: new Date() });
  await settleOrphanBatches(t.storeId);
  assert.equal(await status(), "review", "worker died after Pause");

  const queued = await Job.create({ storeId: t.storeId, type: "push", status: "queued", payload: { batchId: String(t.batchId) }, runAt: new Date() });
  await set(20_000, { total: 5, done: 0, startedAt: null });
  await settleOrphanBatches(t.storeId);
  assert.equal(await status(), "pushing", "a queued push is waiting its turn");

  await Job.updateOne({ _id: queued._id }, { $set: { status: "cancelled" } });
  await settleOrphanBatches(t.storeId);
  assert.equal(await status(), "review", "cancelled before it started");
});
