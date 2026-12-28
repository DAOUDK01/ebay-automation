/** WATI catch-up: conversations the webhook missed, and the warning when WATI goes quiet. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";
process.env.MASTER_CLAUDE_BUDGET_USD = "1";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { Customer } from "../src/customers/models";
import { catchUpDeps, catchUpDue, deliveryState } from "../src/leads/catchup";
import { EXTRACT_PROMPT } from "../src/leads/extract";
import { Lead, LeadMessage, WatiSettings } from "../src/leads/models";
import { analyzeDueLeads } from "../src/leads/process";
import { addMasterUsage, MasterUsage } from "../src/master/models";
import { researchDeps } from "../src/master/research";
import { searchDeps } from "../src/master/search";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const TOKEN = "secret.wati-token";
let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let hook = "";
let asked: string[] = [];

/** a pretend WATI */
interface Msg { id: string; at: number; text?: string | null; type?: string; owner?: boolean; operatorName?: string; botType?: string; eventType?: string }
let chats: Record<string, { name: string; updated: number; msgs: Msg[] }> = {};
let requests: string[] = [];
let answer: ((path: string) => Response | undefined) | null = null;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const item = (m: Msg) => ({
  id: m.id, text: m.text === undefined ? "hi" : m.text, type: m.type ?? "text", owner: m.owner ?? false, operatorName: m.operatorName ?? null, botType: m.botType ?? null,
  timestamp: String(Math.floor(m.at / 1000)), created: new Date(m.at).toISOString(), conversationId: "conv", eventType: m.eventType ?? "message",
});
const fakeWati = (async (url: string, init: any) => {
  const u = new URL(url);
  assert.equal(u.origin, "https://live-mt-server.wati.io");
  assert.equal(init.redirect, "error", "the token isn't sent on to another site");
  const path = u.pathname.replace("/10253005/api/v1/", "");
  requests.push(path);
  if (init.headers.Authorization !== `Bearer ${TOKEN}`) return json({}, 401);
  const special = answer?.(path);
  if (special) return special;
  const size = Number(u.searchParams.get("pageSize"));
  const page = Number(u.searchParams.get("pageNumber"));
  const cut = <T>(a: T[]) => a.slice((page - 1) * size, page * size);
  if (path === "getContacts") {
    const all = Object.entries(chats).sort((a, b) => b[1].updated - a[1].updated);
    return json({
      contact_list: cut(all).map(([wAid, c]) => ({ wAid, fullName: c.name, lastUpdated: new Date(c.updated).toISOString(), customParams: [{ name: "source_url", value: "https://fb.me/ad1" }] })),
      link: { nextPage: page * size < all.length ? "x" : null },
    });
  }
  const msgs = [...(chats[path.split("/")[1]]?.msgs ?? [])].sort((a, b) => b.at - a.at);
  return json({ messages: { items: cut(msgs).map(item) }, link: { nextPage: null } });
}) as unknown as typeof fetch;

const call = async (path: string, method = "GET", body?: unknown) => {
  const res = await fetch(base + path, { method, headers: { cookie, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: (await res.json()) as any };
};
const settings = async () => (await call("/leads/settings")).json.settings;
const runNow = async () => {
  await call("/leads/settings/catch-up", "POST", { days: 14 });
  requests = [];
  await catchUpDue();
  return settings();
};

before(async () => {
  searchDeps.onDemand = false;
  Object.assign(catchUpDeps, { fetch: fakeWati, pauseMs: 0, retryMs: 0 });
  researchDeps.ask = (async (o: any) => {
    if (o.system !== EXTRACT_PROMPT) return { data: { summary: "", matches: [] }, costUsd: 0 };
    asked.push(o.payload.customer_messages);
    return { data: { make: "", model: "", year: "", vin: "", partDescription: "", searchTerms: [], partNumbers: [] }, costUsd: 0 };
  }) as any;
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const r = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "a@example.test", password: "password-123" }) });
  cookie = r.headers.get("set-cookie")!.split(";")[0];
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([Lead.deleteMany({}), LeadMessage.deleteMany({}), Customer.deleteMany({}), MasterUsage.deleteMany({}), WatiSettings.deleteMany({})]);
  await LeadMessage.init();
  chats = {};
  answer = null;
  asked = [];
  const s = (await call("/leads/settings", "PUT", { watiAccount: "10253005", team: ["Taha CS"] })).json.settings;
  hook = s.webhookUrl.replace(/^.*\/api/, base);
  assert.equal((await call("/leads/settings/catch-up", "PUT", { token: `Bearer ${TOKEN}` })).status, 200);
});

test("token: checked with WATI, stored encrypted, never sent back, kept by other saves, removable", async () => {
  const bad = await call("/leads/settings/catch-up", "PUT", { token: "wrong" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /doesn't accept/);
  assert.equal((await settings()).catchUp.on, true, "a wrong one doesn't replace the good one");
  await call("/leads/settings", "PUT", { team: ["Taha CS", "Ali"] });
  const res = await call("/leads/settings");
  assert.equal(res.json.settings.catchUp.on, true);
  assert.ok(!JSON.stringify(res.json).includes(TOKEN));
  assert.ok(!JSON.stringify(await WatiSettings.find().lean()).includes(TOKEN));
  assert.equal((await call("/leads/settings/catch-up", "PUT", { token: "" })).json.settings.catchUp.on, false);
  requests = [];
  await catchUpDue();
  assert.equal(requests.length, 0, "nothing is read without a token");
  assert.equal((await call("/leads/settings/catch-up", "POST", { days: 14 })).status, 400);
});

test("missed messages come in once, with their own times, and join what the webhook brought", async () => {
  const now = Date.now();
  await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "m2", waId: "966500000001", text: "2015 sunny gearbox", eventType: "message", senderName: "Omar", timestamp: String(Math.floor((now - 2 * HOUR) / 1000)) }) });
  for (let i = 0; i < 40 && !(await LeadMessage.countDocuments()); i++) await new Promise((r) => setTimeout(r, 50));
  chats = {
    // WATI doesn't change lastUpdated when a known contact writes: this one looks untouched for a month
    "966500000001": { name: "Omar", updated: now - 30 * DAY, msgs: [{ id: "m1", at: now - 3 * HOUR, text: "salam" }, { id: "m2", at: now - 2 * HOUR, text: "2015 sunny gearbox" }] },
    "966500000002": {
      name: "Hany", updated: now - 9 * DAY,
      msgs: [
        { id: "old", at: now - 40 * DAY, text: "before the window" },
        { id: "a1", at: now - 9 * DAY, text: "headlight for patrol 2018" },
        { id: "a2", at: now - 9 * DAY + 60_000, text: null, type: "image" },
        { id: "b0", at: now - 9 * DAY + 65_000, owner: true, operatorName: "Bot", text: "Welcome!" },
        { id: "b1", at: now - 9 * DAY + 70_000, owner: true, operatorName: "Taha CS", text: "We have it" },
        { id: "t1", at: now - 8 * DAY, eventType: "ticket", text: "closed by Bot" },
      ],
    },
    "966500000003": { name: "966500000003", updated: now - DAY, msgs: [] },
  };
  const s = await runNow();
  assert.deepEqual([s.catchUp.running, s.catchUp.checked, s.catchUp.found, s.catchUp.error], [false, 3, 3, ""]);
  assert.equal(await LeadMessage.countDocuments({}), 4);

  const omar: any = await Lead.find({ waId: "966500000001" }).lean();
  assert.equal(omar.length, 1, "joined the live lead");
  assert.equal(omar[0].lastMessage, "2015 sunny gearbox", "an older message doesn't become the last one");
  assert.equal(omar[0].recovered, false);
  assert.equal(omar[0].unread, 2);

  const hany: any = await Lead.findOne({ waId: "966500000002" }).lean();
  assert.equal(hany.lastMessage, "[image]");
  assert.equal(Math.floor(+hany.lastMessageAt / 1000), Math.floor((now - 9 * DAY + 60_000) / 1000));
  assert.equal(Math.floor(+hany.createdAt / 1000), Math.floor((now - 9 * DAY) / 1000), "as old as its first message");
  assert.equal(hany.unread, 0, "an agent has answered since");
  assert.equal(hany.adSource, "https://fb.me/ad1");
  assert.equal(hany.assignee, "Taha CS", "the agent who answered");
  const c: any = await Customer.findOne({ phoneKey: /500000002$/ }).lean();
  assert.equal(c.activities.filter((a: any) => a.type === "whatsapp").length, 1);

  const again = await runNow();
  assert.equal(again.catchUp.found, 0);
  assert.equal(await LeadMessage.countDocuments({}), 4, "a second run stores nothing twice");
  assert.equal((await Customer.findOne({ _id: c._id }).lean() as any).activities.filter((a: any) => a.type === "whatsapp").length, 1);
});

test("a long conversation is read page by page", async () => {
  const now = Date.now();
  chats = { "966500000004": { name: "Long", updated: now, msgs: Array.from({ length: 120 }, (_, i) => ({ id: `p${i}`, at: now - DAY + i * 1000, text: `line ${i}` })) } };
  assert.equal((await runNow()).catchUp.found, 120);
  assert.equal(await Lead.countDocuments({}), 1);
});

test("closed requests: a message from before the end stays there; a later one is a new lead", async () => {
  const now = Date.now();
  const userId = (await WatiSettings.findOne().lean())!.userId;
  const won = await Lead.create({ userId, waId: "966500000005", status: "won", lastMessageAt: new Date(now - 3 * DAY), lastMessage: "thanks", createdAt: new Date(now - 5 * DAY) });
  chats = { "966500000005": { name: "Z", updated: now, msgs: [{ id: "c1", at: now - 4 * DAY, text: "how much" }, { id: "c2", at: now - DAY, text: "need a bumper too" }] } };
  await runNow();
  const w: any = await Lead.findById(won._id).lean();
  assert.deepEqual([w.status, w.lastMessage, w.unread, w.analyzeAfter], ["won", "thanks", 0, null]);
  assert.equal(await LeadMessage.countDocuments({ leadId: won._id }), 1);
  assert.equal((await Lead.findOne({ waId: "966500000005", status: "new" }).lean())!.lastMessage, "need a bumper too");
});

test("live customers are read first, and recovered ones stop at 80% of the AI budget", async () => {
  const now = Date.now();
  const userId = (await WatiSettings.findOne().lean())!.userId;
  chats = { "966500000006": { name: "Late", updated: now, msgs: [{ id: "l1", at: now - 2 * DAY, text: "mirror for corolla" }] } };
  await runNow();
  const live = { userId, waId: "966500000007", name: "Live", lastMessage: "x" };
  const l = await Lead.create({ ...live, analyzeAfter: new Date() });
  await LeadMessage.create({ userId, leadId: l._id, direction: "in", text: "door for camry", waMessageId: "live1" });
  await Lead.updateMany({ recovered: true }, { $set: { analyzeAfter: new Date(now - HOUR) } });
  await analyzeDueLeads();
  assert.deepEqual(asked, ["door for camry", "mirror for corolla"]);

  asked = [];
  await addMasterUsage(userId, 0.85);
  await Lead.updateMany({}, { $set: { analyzeAfter: new Date(now - HOUR) } });
  await analyzeDueLeads();
  assert.deepEqual(asked, ["door for camry"]);
  assert.match((await Lead.findOne({ recovered: true }).lean())!.extractError, /kept for new customers/);
});

test("trouble: a conversation that fails is tried again next time; a rejected token stops the run; a dead run restarts", async () => {
  const now = Date.now();
  chats = {
    "966500000008": { name: "A", updated: now, msgs: [{ id: "x1", at: now - DAY }] },
    "966500000009": { name: "B", updated: now - 1, msgs: [{ id: "x2", at: now - DAY }] },
  };
  answer = (p) => (p === "getMessages/966500000008" ? json({}, 500) : undefined);
  let s = await runNow();
  assert.equal(s.catchUp.found, 1);
  assert.match(s.catchUp.error, /^1 conversation couldn't be read/);
  assert.equal((await WatiSettings.findOne().lean())!.catchUp!.fullThrough, null, "not finished: looked at again");

  answer = () => json({}, 401);
  s = await runNow();
  assert.match(s.catchUp.error, /doesn't accept this API token/);
  assert.equal(requests.length, 1);

  requests = [];
  await catchUpDue();
  assert.equal(requests.length, 0, "waits an hour before the next try");
  answer = null;
  await WatiSettings.updateOne({}, { $set: { "catchUp.running": true, "catchUp.beatAt": new Date(now - 60_000) } });
  await catchUpDue();
  assert.equal(requests.length, 0, "running somewhere else");
  await WatiSettings.updateOne({}, { $set: { "catchUp.beatAt": new Date(now - 10 * 60_000) } });
  await catchUpDue();
  assert.equal((await settings()).catchUp.error, "");
  assert.equal(await LeadMessage.countDocuments({}), 2);
});

test("hourly runs only open recently changed contacts; the daily one opens all", async () => {
  const now = Date.now();
  for (let i = 0; i < 60; i++) chats[`9665100000${String(i).padStart(2, "0")}`] = { name: "c", updated: now - 10 * DAY, msgs: [] };
  chats["966520000000"] = { name: "new", updated: now, msgs: [] };
  await runNow();
  const opened = () => requests.filter((r) => r.startsWith("getMessages")).length;
  assert.equal(opened(), 61);
  requests = [];
  await catchUpDue(now + 30 * 60_000);
  assert.equal(requests.length, 0);
  await catchUpDue(now + 2 * HOUR);
  assert.equal(opened(), 1);
  requests = [];
  await catchUpDue(now + 25 * HOUR);
  assert.equal(opened(), 61);
});

test("warning: missed messages, a long silence, and no false alarm when WATI is quiet too", async () => {
  const now = Date.now();
  const at = (h: number) => new Date(now - h * HOUR);
  assert.equal(deliveryState({ lastWebhookAt: null }, now), "", "never set up: the page says so already");
  assert.equal(deliveryState({ lastWebhookAt: at(3) }, now), "");
  assert.equal(deliveryState({ lastWebhookAt: at(5) }, now), "quiet");
  assert.equal(deliveryState({ lastWebhookAt: at(5), catchUp: { tokenEnc: "x", through: at(1) } }, now), "", "WATI was asked: nothing new");
  assert.equal(deliveryState({ lastWebhookAt: at(5), catchUp: { tokenEnc: "x", through: at(1), error: "x" } }, now), "quiet");
  assert.equal(deliveryState({ lastWebhookAt: at(2), catchUp: { tokenEnc: "x", through: at(0), missedAt: at(1) } }, now), "missed");
  assert.equal(deliveryState({ lastWebhookAt: at(0), catchUp: { missedAt: at(1) } }, now), "", "delivering again");

  await WatiSettings.updateOne({}, { $set: { lastWebhookAt: at(11 * 24) } });
  chats = { "966500000010": { name: "M", updated: now, msgs: [{ id: "w1", at: now - HOUR }] } };
  assert.equal((await runNow()).delivery, "missed");
});
