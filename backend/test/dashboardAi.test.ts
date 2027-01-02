/** The dashboard's AI card: spending by job and model, and switching the model of a job. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import bcrypt from "bcryptjs";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
process.env.JWT_SECRET ??= "x".repeat(40);
process.env.ENCRYPTION_KEY ??= "ab".repeat(32);
import { createApp } from "../src/app";
import { claudeConfig } from "../src/master/research";
import { addMasterUsage, MasterUsage } from "../src/master/models";
import { DEFAULT_SETTINGS, resolveSettings, Store } from "../src/models/Store";
import { addUsage, AiSpend, Usage } from "../src/models/Usage";
import { User } from "../src/models/User";
import { purgeStoreData } from "../src/services/storeData";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
const cookie = { boss: "", sara: "", other: "" };
const id: Record<string, any> = {};
const usd = (n: number) => Number(n.toFixed(6));

const call = async (method: string, body?: unknown, as = cookie.boss, path = "/dashboard/ai") => {
  const res = await fetch(base + path, { method, headers: { cookie: as, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: (await res.json()) as any, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
};
const store = (name: string, userId: any, claude: object, purpose = "full") =>
  Store.create({ userId, ebayUserId: name, name, purpose, auth: { refreshTokenEnc: "x" }, settings: { ...structuredClone(DEFAULT_SETTINGS), claude: { ...DEFAULT_SETTINGS.claude, ...claude } } });
const settings = async (s: any) => resolveSettings((await Store.findById(s._id).lean())!.settings as any);

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([AiSpend.init(), User.init()]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const passwordHash = await bcrypt.hash("password-123", 4);
  const boss = await User.create({ email: "boss@x.test", name: "Boss", passwordHash });
  await User.create({ email: "sara@x.test", name: "Sara", passwordHash, memberPasswordHash: passwordHash, ownerId: boss._id, role: "wati" });
  const other = await User.create({ email: "other@x.test", name: "Other", passwordHash });
  for (const who of ["boss", "sara", "other"] as const) cookie[who] = (await call("POST", { email: `${who}@x.test`, password: "password-123" }, "", "/auth/login")).cookie;
  id.boss = boss._id;
  id.opus = await store("Opus shop", boss._id, { model: "claude-opus-5-5", inputPricePerMtok: 4, outputPricePerMtok: 20, monthlyBudgetUsd: 50 });
  id.sonnet = await store("Sonnet shop", boss._id, {});
  id.service = await store("Service", boss._id, { model: "claude-opus-5-5", monthlyBudgetUsd: 20 }, "service");
  id.foreign = await store("Foreign", other._id, { model: "claude-opus-5-5" });
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("spending by job and model, last month, budgets, and what the same work costs on each model", async () => {
  // before jobs were counted: only the totals
  await Usage.create({ storeId: id.opus._id, month: new Date().toISOString().slice(0, 7), usd: 5, calls: 50 });
  const d = new Date();
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  await MasterUsage.create({ userId: id.boss, month: last, usd: 7, calls: 70 });
  await addMasterUsage(id.boss, 0.2, "claude-sonnet-5-6");
  await addMasterUsage(id.boss, 0.1, "gemini-3.5-flash-lite");
  await addUsage(id.opus._id, 4, 10, 10, "listings", "claude-opus-5-5");
  await addUsage(id.sonnet._id, 1, 10, 10, "listings", "claude-sonnet-5-6");
  await addUsage(id.service._id, 0.5, 10, 10, "chats", "claude-sonnet-5-6");
  await addUsage(id.foreign._id, 99, 10, 10, "listings", "claude-opus-5-5");

  const { json } = await call("GET");
  assert.deepEqual([usd(json.totalUsd), json.calls, json.lastMonthUsd, usd(json.uncountedUsd)], [10.8, 55, 7, 5]);
  assert.deepEqual(json.budgets.map((b: any) => [b.name, usd(b.usd), b.budgetUsd]), [["Leads and research", 0.3, 25], ["Opus shop", 9, 50], ["Sonnet shop", 1, 90], ["Service", 0.5, 20]]);
  const [leads, chats, listings] = json.jobs;
  assert.deepEqual([leads.job, leads.models, usd(leads.usd), leads.calls], ["leads", ["claude-sonnet-5-6"], 0.3, 2]);
  assert.equal(usd(leads.sameWork["claude-haiku-5-5"]), 0.01, "Gemini's part can't be converted");
  assert.deepEqual([chats.models, chats.usd], [["claude-sonnet-5-6"], 0.5]);
  assert.deepEqual([listings.models.sort(), listings.usd], [["claude-opus-5-5", "claude-sonnet-5-6"], 5], "stores differ; a Customer Service account has no listings");
  assert.deepEqual(listings.byModel.map((m: any) => m.model), ["claude-opus-5-5", "claude-sonnet-5-6"]);
  // $4 on Opus = $2 on Sonnet = $0.10 on Haiku; $1 on Sonnet = $2 on Opus = $0.05 on Haiku
  assert.deepEqual(Object.values(listings.sameWork).map((n: any) => usd(n)), [0.15, 3, 6]);
});

test("switching: each job on its own, with its prices, in all the business's stores and nobody else's", async () => {
  const before = await settings(id.opus);
  const r = await call("PUT", { job: "listings", model: "claude-haiku-5-5" });
  assert.deepEqual(r.json.jobs[2].models, ["claude-haiku-5-5"]);
  const now = await settings(id.opus);
  assert.deepEqual(now, { ...before, claude: { ...before.claude, model: "claude-haiku-5-5", inputPricePerMtok: 0.1, outputPricePerMtok: 0.5 } }, "nothing else changes");
  assert.equal((await settings(id.service)).claude.model, "claude-opus-5-5");
  assert.equal((await settings(id.foreign)).claude.model, "claude-opus-5-5");

  await call("PUT", { job: "chats", model: "claude-opus-5-5" });
  for (const s of [id.opus, id.sonnet, id.service]) assert.equal((await settings(s)).claude.chatModel, "claude-opus-5-5");
  assert.equal((await settings(id.opus)).claude.model, "claude-haiku-5-5");
  assert.equal((await settings(id.foreign)).claude.chatModel, "claude-sonnet-5-6");

  assert.equal((await claudeConfig(id.boss)).model, "claude-sonnet-5-6");
  await call("PUT", { job: "leads", model: "claude-haiku-5-5" });
  assert.equal((await claudeConfig(id.boss)).model, "claude-haiku-5-5");
});

test("admins only, known models only; a business without stores sees only leads; a deleted store's spending goes too", async () => {
  assert.equal((await call("GET", undefined, cookie.sara)).status, 403);
  assert.equal((await call("PUT", { job: "leads", model: "claude-opus-5-5" }, cookie.sara)).status, 403);
  assert.equal((await call("PUT", { job: "leads", model: "claude-made-up" })).status, 400);
  assert.equal((await call("PUT", { job: "everything", model: "claude-haiku-5-5" })).status, 400);
  await Store.deleteOne({ _id: id.foreign._id });
  await purgeStoreData(id.foreign._id);
  assert.equal(await AiSpend.countDocuments({ ownerId: id.foreign._id }), 0);
  assert.deepEqual((await call("GET", undefined, cookie.other)).json.jobs.map((j: any) => j.job), ["leads"]);
});
