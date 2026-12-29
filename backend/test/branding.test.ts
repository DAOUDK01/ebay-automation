/** Every store's A+ descriptions carry its own name: defaults, saved settings, waiting and live descriptions. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { renderAplus } from "../src/lib/description";
import { MOTORSUPPLY, rebrand } from "../src/lib/rebrand";
import { Batch } from "../src/models/Batch";
import { Listing } from "../src/models/Listing";
import { Proposal } from "../src/models/Proposal";
import { DEFAULT_SETTINGS, resolveSettings, Store, type StoreDocument } from "../src/models/Store";
import { fixStoreBranding } from "../src/services/branding";
import { findWrongBrand, processCorrection } from "../src/services/corrections";
import type { PipelineDeps } from "../src/services/pipeline";

const OWN = { brandName: "Prime Motive", brandHighlight: "Motive", tagline: "" };
const NOTES = "Bought from MotorSupply Co last year";
const html = (brand: object, storeName = "primemotive", over: object = {}) =>
  renderAplus({
    content: { headline: "Mount", intro: "A mount.", highlights: ["Tested"], fitment_summary: "Check.", condition_notes: "Used.", included: [], install_tips: "", faqs: [] },
    title: "Acme Mount OEM Used", condition: "Used", pictures: ["https://i.ebayimg.com/a.jpg"], specifics: { Brand: ["Acme"] }, compatibility: [],
    currentHtml: `<p>${NOTES}</p>`, brand: { ...DEFAULT_SETTINGS.modules.description, ...brand }, storeName, sellerId: "primemotive",
    related: [{ itemId: "1", title: "Other", price: 5, imageUrl: "https://i.ebayimg.com/b.jpg" }],
    ...over,
  } as Parameters<typeof renderAplus>[0]);

let mongo: MongoMemoryServer;
before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test("a new store starts with its own name", () => {
  assert.equal(resolveSettings(undefined).modules.description.brandName, "");
  assert.ok(!JSON.stringify(DEFAULT_SETTINGS).includes("MotorSupply"));
  assert.ok(!html({}).replace(NOTES, "").includes("MotorSupply"));
});

test("rebrand gives exactly what the template makes with the right name, and keeps the seller's notes", () => {
  const wrong = html(MOTORSUPPLY);
  for (const own of [OWN, { ...OWN, tagline: "Parts & more $&" }, { brandName: "primemotive", brandHighlight: "", tagline: "" }]) {
    assert.equal(rebrand(wrong, own), html(own));
  }
  assert.ok(rebrand(wrong, OWN).includes(NOTES));
  assert.equal(rebrand(wrong, MOTORSUPPLY), wrong);
  assert.equal(rebrand("<p>MotorSupply Co</p>", OWN), "<p>MotorSupply Co</p>", "only our own template");
});

const newStore = (ebayUserId: string, description: object) => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  Object.assign(settings.modules.description, description);
  return Store.create({ userId: new Types.ObjectId(), ebayUserId, name: ebayUserId, auth: { refreshTokenEnc: "x" }, settings }) as unknown as Promise<StoreDocument>;
};
const desc = async (s: StoreDocument) => (await Store.findById(s._id).lean())!.settings.modules.description;

test("saved settings and waiting descriptions are corrected once; MotorSupply Co and own choices stay", async () => {
  const prime = await newStore("primemotive", { ...MOTORSUPPLY, returnsText: "mine" });
  const motor = await newStore("motorsupply_co", MOTORSUPPLY);
  const motorOld = await newStore("MotorSupply.Co", { brandName: undefined, brandHighlight: undefined, tagline: undefined });
  const other = await newStore("best_parts", { ...MOTORSUPPLY, brandName: "Best Parts" });
  const add = (s: StoreDocument, status: string, itemId: string) => Proposal.create({ storeId: s._id, itemId, status, changes: { title: "t", description: html(MOTORSUPPLY) } });
  const [waiting, rejected, motors] = [await add(prime, "approved", "1"), await add(prime, "rejected", "2"), await add(motor, "proposed", "3")];
  await fixStoreBranding();

  const d = await desc(prime);
  assert.deepEqual([d.brandName, d.brandHighlight, d.tagline, d.returnsText], ["", "", "", "mine"]);
  assert.equal((await desc(motor)).brandName, "MotorSupply Co");
  assert.deepEqual([(await desc(motorOld)).brandName, (await desc(motorOld)).tagline], ["MotorSupply Co", MOTORSUPPLY.tagline]);
  assert.equal((await desc(other)).brandName, "Best Parts");

  const text = async (p: any) => ((await Proposal.findById(p._id).lean())!.changes as any).description;
  assert.equal(await text(waiting), html({}));
  assert.equal(((await Proposal.findById(waiting._id).lean())!.changes as any).title, "t");
  assert.equal(await text(rejected), html(MOTORSUPPLY));
  assert.equal(await text(motors), html(MOTORSUPPLY));

  // chosen on purpose later: kept
  await Store.updateOne({ _id: prime._id }, { $set: { "settings.modules.description.brandName": "MotorSupply Co" } });
  await fixStoreBranding();
  assert.equal((await desc(prime)).brandName, "MotorSupply Co");
});

test("live listings with the wrong name are found and corrected for review, used parts included", async () => {
  const s = await newStore("prime_two", {});
  const storeId = s._id;
  const push = (itemId: string, description: string, daysAgo: number) =>
    Proposal.create({ storeId, itemId, status: "pushed", pushedAt: new Date(Date.now() - daysAgo * 86400_000), changes: { description } });
  await Listing.create(["1", "2", "4"].map((itemId) => ({ storeId, itemId, title: "x", active: true })));
  await Listing.create({ storeId, itemId: "3", title: "x", active: false });
  await push("1", html(MOTORSUPPLY), 2);
  await push("2", html(MOTORSUPPLY), 3);
  await push("2", html(OWN), 1); // already replaced
  await push("3", html(MOTORSUPPLY), 1); // ended
  await push("4", html(OWN), 1);
  assert.deepEqual(await findWrongBrand(s), ["1"]);

  const live = html(MOTORSUPPLY);
  const deps = {
    trading: { getItem: async () => ({ itemId: "1", title: "Acme Mount OEM Used", conditionId: "3000", condition: "Used", itemSpecifics: {}, descriptionHtml: live }) },
  } as unknown as PipelineDeps;
  const batch = await Batch.create({ storeId, number: 1, mode: "review", trigger: "manual", status: "review" } as any);
  await processCorrection(s, deps, batch._id as Types.ObjectId, "1");
  const p: any = await Proposal.findOne({ batchId: batch._id }).lean();
  assert.equal(p.status, "proposed");
  assert.deepEqual(Object.keys(p.changes), ["description"]);
  assert.equal(p.changes.description, html({}, "prime_two"));
  assert.equal(p.before.descriptionHtml, live, "can be reverted");
  assert.deepEqual(await findWrongBrand(s), [], "waiting for review");
});
