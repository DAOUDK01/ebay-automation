/** Corrections of live listings an earlier push misdescribed: real MongoDB + routes, fake eBay, no Claude. */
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
import { buildCorrection } from "../src/lib/correction";
import { renderAplus } from "../src/lib/description";
import type { EbayItem, ListingChanges } from "../src/lib/ebay/types";
import { Job } from "../src/models/Job";
import { Listing } from "../src/models/Listing";
import { Proposal } from "../src/models/Proposal";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { pushProposals, revertProposal, runBatch, type PipelineDeps } from "../src/services/pipeline";

const SPECS = { Brand: ["Acme"], "Manufacturer Part Number": ["AC-5551"] };

function item(title: string, over: Partial<EbayItem> = {}): EbayItem {
  return {
    itemId: "10", title, listingType: "FixedPriceItem", conditionId: "1000", condition: "New", price: 40, currency: "USD",
    itemSpecifics: SPECS, site: "eBayMotors", compatibilitySample: [],
    ...over,
  } as EbayItem;
}

/** what the old rules pushed: "Genuine OEM" badge, the wrong title as alt text, a leaked format note */
const wrongHtml = (title: string, sellerNotes = "New Acme mount.") =>
  renderAplus({
    content: {
      headline: "Acme Engine Mount",
      intro: "This is a new Acme engine mount, not a used OEM part.",
      highlights: ["Part number AC-5551"],
      fitment_summary: "Check the part number.",
      condition_notes: "The condition is New. The title format uses the words OEM Used, so please check. Returns are accepted.",
      included: [],
      install_tips: "",
      faqs: [],
    },
    title,
    condition: "New",
    ribbon: "Genuine OEM",
    pictures: ["https://i.ebayimg.com/a.jpg"],
    specifics: SPECS,
    compatibility: [],
    currentHtml: `<p>${sellerNotes}</p>`,
    brand: DEFAULT_SETTINGS.modules.description,
    storeName: "acme_parts",
    related: [],
  } as Parameters<typeof renderAplus>[0]);

test("title: only the wrong words change", () => {
  const r = buildCorrection(item("2010-2014 Acme Civic Engine Mount AC-5551 OEM Used"), "Acme AC-5551 Engine Mount for Honda Civic");
  assert.deepEqual(r.changes, { title: "2010-2014 Acme Civic Engine Mount AC-5551 New" });
});

test("title: a swapped-in number is replaced and the maker's name is put back", () => {
  const r = buildCorrection(item("2010-2014 Honda Civic Engine Mount 50820-TA0-A01 OEM Used"), "Acme AC-5551 Engine Mount for Honda Civic");
  assert.equal(r.changes.title, "2010-2014 Acme Honda Civic Engine Mount AC-5551 New");
});

test("title: a number the seller's own title had stays, unless 80 characters are not enough", () => {
  const original = "Acme Honda 50820-TA0-A01 Engine Mount AC-5551";
  const short = buildCorrection(item("Honda Engine Mount 50820-TA0-A01 OEM Used"), original);
  assert.equal(short.changes.title, "Acme Honda Engine Mount 50820-TA0-A01 AC-5551 New");
  const long = buildCorrection(item("Honda Civic Accord Front Right Upper Engine Motor Mount 50820-TA0-A01 OEM Used"), original);
  assert.equal(long.changes.title, "Acme Honda Civic Accord Front Right Upper Engine Motor Mount AC-5551 New");
});

test("title: says so when the maker's name doesn't fit in 80 characters", () => {
  const title = "1988-1992 Toyota Cressida Rear Lower Floating Knuckle Bushing TAB-168Z OEM Used";
  const specs = { Brand: ["Febest"], "Manufacturer Part Number": ["TAB-168Z"] };
  const r = buildCorrection(item(title, { itemSpecifics: specs }), "Febest Rear Knuckle Floating Bushing TAB-168Z");
  assert.equal(r.changes.title, title.replace("OEM Used", "New"));
  assert.ok(r.notes.some((n) => /check by hand: no room/.test(n)));
});

test("used parts and new genuine parts keep what is true of them", () => {
  const used = item("Honda Civic Engine Mount 50820-TA0-A01 OEM Used", { conditionId: "3000", condition: "Used", itemSpecifics: { Brand: ["Honda"] } });
  assert.deepEqual(buildCorrection(used, used.title).changes, {});

  const title = "Honda Civic Engine Mount 50820-TA0-A01 OEM Used";
  const genuine = item(title, { itemSpecifics: { Brand: ["Honda"] }, descriptionHtml: wrongHtml(title) });
  const r = buildCorrection(genuine, title);
  assert.equal(r.changes.title, "Honda Civic Engine Mount 50820-TA0-A01 OEM New");
  assert.ok(r.changes.description!.includes(">Genuine OEM<"));
});

test("description: badge, alt text and leaked note change; everything else stays", () => {
  const title = "Acme R&D Engine Mount AC-5551 OEM Used";
  const html = wrongHtml(title);
  const { changes } = buildCorrection(item(title, { descriptionHtml: html }), "Acme R&D Engine Mount AC-5551");
  const out = changes.description!;
  assert.ok(html.includes(">Genuine OEM<"), "fixture has the wrong badge");
  assert.ok(out.includes(">Brand New<"));
  assert.ok(!out.includes(">Genuine OEM<"));
  assert.ok(out.includes('alt="Acme R&amp;D Engine Mount AC-5551 New"'));
  assert.ok(!out.includes("OEM Used"));
  assert.match(out, /The condition is New\. Returns are accepted\./);
  assert.match(out, /not a used OEM part/, "a true negation is left alone");
  assert.equal(out.match(/<[a-z]+/g)!.length, html.match(/<[a-z]+/g)!.length, "same markup");
});

test("seller's own 'Genuine OEM' notes are flagged, not rewritten", () => {
  const title = "Acme Engine Mount AC-5551 OEM Used";
  const r = buildCorrection(item(title, { descriptionHtml: wrongHtml(title, "Genuine OEM quality mount.") }), "Acme Engine Mount AC-5551");
  assert.match(r.changes.description!, /Genuine OEM quality mount/);
  assert.ok(r.notes.some((n) => /check by hand/.test(n)));
});

// ------------------------------------------------------------------ end to end
let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";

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
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("route → batch → review → push → revert, in auto mode, without Claude", async () => {
  const me = await call("/auth/register", "POST", { email: "fix@example.com", password: "password123", name: "F" });
  assert.equal(me.status, 201);
  const store = (await Store.create({
    userId: (await call("/auth/me")).json.user.id,
    ebayUserId: "acme_parts",
    name: "Acme",
    auth: { refreshTokenEnc: encrypt("x"), scopes: [] },
    settings: { ...structuredClone(DEFAULT_SETTINGS), mode: "auto" },
  })) as StoreDocument;
  const storeId = store._id;
  const wrong = "Acme Engine Mount AC-5551 OEM Used";
  const original = "Acme Engine Mount AC-5551";
  const add = (itemId: string, conditionId: string, brand: string, active = true, status = "pushed") =>
    Promise.all([
      Listing.create({ storeId, itemId, title: wrong, active }),
      Proposal.create({
        storeId, itemId, status, pushedAt: new Date(Date.now() - 86400_000),
        before: { title: original, conditionId, itemSpecifics: { ...SPECS, Brand: [brand] } },
        changes: { title: wrong },
      }),
    ]);
  await add("10", "1000", "Acme");
  await add("11", "3000", "Honda"); // used genuine: correct as it is
  await add("12", "1000", "Acme", false); // ended
  await add("13", "1000", "Acme", true, "rejected"); // never reached eBay

  const url = `/stores/${storeId}/batches/corrections`;
  assert.deepEqual((await call(url)).json, { count: 1, wording: 1, brand: 0, queued: false });
  assert.equal((await call(url, "POST", {})).status, 400, "needs confirm");
  await Job.create({ storeId, type: "batch", status: "running", payload: {}, runAt: new Date() });
  const queued = await call(url, "POST", { confirm: true });
  assert.equal(queued.status, 202, "queues behind a running batch");
  assert.equal((await call(url, "POST", { confirm: true })).status, 409);
  const job = (await Job.findById(queued.json.job._id).lean())!;
  const payload = job.payload as any;
  assert.deepEqual(payload.itemIds, ["10"]);
  assert.equal(payload.correct, true);

  const live = { title: wrong, descriptionHtml: wrongHtml(wrong) };
  const revised: ListingChanges[] = [];
  const deps = {
    trading: {
      getItem: async () => item(live.title, { descriptionHtml: live.descriptionHtml }),
      reviseItem: async (_id: string, changes: ListingChanges) => {
        revised.push(changes);
        return [];
      },
    },
    suggest: async () => assert.fail("a correction never calls Claude"),
    sleep: async () => {},
  } as unknown as PipelineDeps;

  const batch = (await runBatch(store, deps, { itemIds: payload.itemIds, correct: true, jobId: job._id }))!;
  assert.equal(batch.status, "review");
  assert.equal(batch.correct, true);
  assert.equal(revised.length, 0, "auto mode must not push a correction");
  const p = (await Proposal.findOne({ batchId: batch._id }).lean())!;
  assert.equal(p.kind, "correction");
  assert.equal(p.status, "proposed");
  assert.deepEqual(Object.keys(p.changes as object).sort(), ["description", "title"], "no price, specifics or shipping");
  assert.equal(p.costUsd, 0);
  await Job.deleteMany({ storeId });
  assert.equal((await call(url)).json.count, 0, "not offered again while waiting for review");

  await call(`/stores/${storeId}/proposals/${p._id}`, "PATCH", { status: "rejected" });
  assert.equal((await call(url)).json.count, 1, "offered again after a rejection");
  const redo = await call(`/stores/${storeId}/batches/${batch._id}/redo`, "POST", { confirm: true });
  assert.equal(redo.json.job.payload.correct, true, "re-running a correction batch stays a correction");
  await Job.deleteMany({ storeId });

  await call(`/stores/${storeId}/proposals/${p._id}`, "PATCH", { status: "approved" });
  await pushProposals(store, deps, batch._id, ["approved"]);
  assert.equal(revised[0].title, "Acme Engine Mount AC-5551 New");
  assert.equal((await call(url)).json.count, 0, "fixed");

  await revertProposal(store, deps, String(p._id));
  assert.deepEqual(revised[1], { title: wrong, description: live.descriptionHtml }, "revert restores both");
});
