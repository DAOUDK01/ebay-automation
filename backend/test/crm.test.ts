/** CRM: every WhatsApp lead fills its own record, agents' replies count, pipeline, follow-ups, reports, Zoho import. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";
process.env.MASTER_CLAUDE_BUDGET_USD = "5";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { categoryOf, countryOf, isName, languageOf, missingOf, ownWords, sideOf, teamMember } from "../src/customers/fill";
import { enrichImported } from "../src/customers/import";
import { syncDueLeads, syncLead, today } from "../src/customers/link";
import { Customer } from "../src/customers/models";
import { extractRequest } from "../src/leads/extract";
import { Lead, LeadMessage } from "../src/leads/models";
import { analyzeDueLeads } from "../src/leads/process";
import { researchDeps } from "../src/master/research";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let other = "";
let userId = "";
let hook = "";
let asked = 0;
let answer: Record<string, unknown> = {};

const AD = "Hi PartsBazar360! 👋  I need a Headlight, Tail Light or Side Mirror for my car.";
const call = async (path: string, method = "GET", body?: unknown, as = cookie) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
};
const register = async (email: string) => {
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123", name: "Boss" }) });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: ((await res.json()) as any).user.id };
};
const until = async (what: string, ok: () => Promise<unknown>) => {
  for (let i = 0; i < 80; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`never happened: ${what}`);
};
let n = 0;
const post = (o: object) =>
  fetch(hook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: `m${++n}`, conversationId: "conv1", type: "text", timestamp: String(Math.floor(Date.now() / 1000)), owner: false, eventType: "message", senderName: "Omar", ...o }),
  });
const write = async (waId: string, text: string, o: object = {}) => {
  const before = await LeadMessage.countDocuments();
  await post({ waId, text, ...o });
  await until("message stored", async () => (await LeadMessage.countDocuments()) > before && (await Lead.exists({ waId, lastMessage: text.slice(0, 500), analyzeAfter: { $ne: null } })));
};
/** the customer went quiet: read their messages now */
const read = async (x: Record<string, unknown>) => {
  answer = { make: "", model: "", year: "", vin: "", partDescription: "", searchTerms: [], partNumbers: [], city: "", condition: "", ...x };
  await Lead.updateMany({ analyzeAfter: { $ne: null } }, { $set: { analyzeAfter: new Date(0) } });
  await analyzeDueLeads();
};
const byPhone = (phoneKey: string) => Customer.findOne({ userId, phoneKey }).lean() as Promise<any>;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Customer.init();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const me = await register("crm@example.test");
  cookie = me.cookie;
  userId = me.id;
  other = (await register("crm2@example.test")).cookie;
  const st = await call("/leads/settings", "PUT", { team: ["Taha CS", "Sara"], watiAccount: "12345" });
  hook = `${base}/wati/webhook/${st.json.settings.webhookUrl.split("/").pop()}`;
  researchDeps.ask = (async (o: any) => {
    if (o.payload.customer_messages) asked++;
    return { data: o.payload.customer_messages ? answer : { verdict: "unknown", summary: "", matches: [] }, costUsd: 0.001 };
  }) as any;
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("WATI names find the right team member", () => {
  const team = ["Taha Siyal", "Atta Ullah", "Huzaifa", "Khizar", "Amar Raza"];
  const found = (n: string) => teamMember(team, n) ?? "";
  assert.deepEqual(["Taha CS", "Atta  Procurement", "Khizar Procurement", "amar raza", "Huzaifa Khan"].map(found), ["Taha Siyal", "Atta Ullah", "Khizar", "Amar Raza", "Huzaifa"]);
  assert.deepEqual(["Khadija CS", "Admin Admin", "Amar Khan", "Procurement", ""].map(found), ["", "", "", "", ""]);
  assert.equal(teamMember(["Taha Siyal", "Taha Khan"], "Taha CS"), undefined, "two people called Taha: nobody is guessed");
  assert.equal(teamMember(["Taha Siyal", "Taha CS"], "taha cs"), "Taha CS");
  assert.equal(teamMember(undefined, "Taha"), undefined);
});

test("details worked out from the phone, the words and the part", async () => {
  assert.deepEqual(["971501112222", "966501112222", "201001112222", "12125550100", "123"].map(countryOf), ["United Arab Emirates", "Saudi Arabia", "Egypt", "United States", ""]);
  assert.deepEqual(["need a door", "ابغى باب يمين patrol", "👍", "مجھے ہیڈ لائٹ چاہیے"].map(languageOf), ["English", "Arabic", "", "Urdu"]);
  const kinds = { "front right headlight": "body", "engine hood": "body", "gearbox": "powertrain", "drive shaft and differential": "powertrain", "engine computer": "electrical", "front shock absorber": "suspension", "owner manual": "other", "": "" };
  for (const [part, kind] of Object.entries(kinds)) assert.equal(categoryOf(part), kind, part);
  assert.deepEqual((await extractRequest(userId, "النترا ٢٠١٢", false)).year, "2012");
  assert.equal(sideOf("front right headlight, left mirror"), "front left & right");
  assert.deepEqual(["Omar", "محمد", ".", "😀", "Customer"].map(isName), [true, true, false, false, false]);
  // the ad's button text is nobody's own words, also when WhatsApp cut it short or they wrote on after it
  for (const t of [AD, "Hi PartsBazar360! ?  I need a Headlight,", "Hello! Can I get more info on this?", "مرحبًا! هل يمكنني الحصول على مزيد من المعلومات حول هذا؟", "مرحباً PartsBazar360 👋 أحتاج محرك أو ناقل حركة لسيارتي"]) assert.doesNotMatch(ownWords(t), /[\p{L}\d]/u, t);
  assert.equal(ownWords(`${AD} Patrol 2015`), "Patrol 2015");
  assert.equal(ownWords("I need a headlight for Patrol"), "I need a headlight for Patrol");
  assert.deepEqual(missingOf({ name: "Omar", phoneKey: "971", vehicles: [{ make: "Kia" }] }), ["city", "part", "model", "year", "vin"]);
});

test("a WhatsApp lead makes its record and fills it as the customer tells more", async () => {
  await write("966501112222", AD, { sourceUrl: "https://fb.me/abc", sourceType: 7 });
  await read({});
  let c = await byPhone("966501112222");
  assert.equal(asked, 0, "nothing of their own to read yet: no AI call");
  assert.deepEqual([c.name, c.country, c.language, c.adSource, c.lookingFor, c.interest, c.stage], ["Omar", "Saudi Arabia", "", "https://fb.me/abc", "", "cold", "new"]);
  assert.deepEqual(c.missing, ["city", "part", "make", "model", "year", "vin"]);

  await write("966501112222", "nissan, right headlight");
  await read({ make: "Nissan", partDescription: "right headlight" });
  await write("966501112222", "Patrol 2020, I am in Riyadh, used one");
  await read({ make: "Nissan", model: "Patrol", year: "2020", partDescription: "front right headlight", city: "Riyadh", condition: "used" });
  c = await byPhone("966501112222");
  assert.equal(await Customer.countDocuments({ userId }), 1);
  assert.deepEqual(c.vehicles.map((v: any) => [v.year, v.make, v.model]), [["2020", "Nissan", "Patrol"]], "one car that grew, not two");
  assert.deepEqual([c.lookingFor, c.partCategory, c.partSide, c.partCondition, c.city, c.language, c.messages, c.missing], ["front right headlight", "body", "front right", "used", "Riyadh", "English", 3, ["vin"]]);
  assert.equal(c.firstMessage, AD);
  assert.equal(c.interest, "hot");

  // the team's corrections stay, and reach the lead
  const id = String(c._id);
  const v = { ...c.vehicles[0], model: "Patrol Safari" };
  assert.equal((await call(`/customers/${id}`, "PATCH", { name: "Mr Omar", city: "Jeddah", lookingFor: "right headlight, LED", interest: "warm", vehicles: [v] })).status, 200);
  assert.equal((await Lead.findOne({ waId: "966501112222" }).lean())!.car!.model, "Patrol Safari");
  await write("966501112222", "price?");
  await read({ make: "Nissan", model: "Patrol", year: "2020", partDescription: "front right headlight", city: "Riyadh" });
  c = await byPhone("966501112222");
  assert.deepEqual([c.name, c.city, c.lookingFor, c.interest, c.vehicles.map((x: any) => x.model)], ["Mr Omar", "Jeddah", "right headlight, LED", "warm", ["Patrol Safari"]]);

  const d = (await call(`/customers/${id}`)).json;
  assert.deepEqual([d.messages.length, d.messages[0].text, d.customer.chatLink], [4, AD, "https://live.wati.io/12345/teamInbox/conv1"]);
});

test("agents' WhatsApp replies are their contacts; the bot's aren't", async () => {
  const reply = (o: object) => post({ waId: "966501112222", owner: true, eventType: "sessionMessageSent_v2", text: "We have it", operatorName: "Taha  CS", ...o });
  const waiting = async () => (await call("/customers?waiting=1")).json.total;
  assert.equal(await waiting(), 1);
  await reply({ operatorName: "Bot" });
  await reply({ chatbotTriggeredEventId: "x" });
  await reply({ timestamp: String(Math.floor(Date.now() / 1000) + 2) });
  await until("reply counted", async () => (await byPhone("966501112222")).assignee);
  await reply({ text: "AED 400", timestamp: String(Math.floor(Date.now() / 1000) + 3) });
  await new Promise((r) => setTimeout(r, 200));
  const c = await byPhone("966501112222");
  assert.deepEqual([c.stage, c.assignee, c.activities.filter((a: any) => a.type === "whatsapp").map((a: any) => [a.by, a.text])], ["sourcing", "Taha CS", [["Taha CS", "We have it"]]]);
  assert.equal(await waiting(), 0);
  const r = (await call("/customers/report")).json;
  assert.deepEqual([r.countsReplies, r.agents.find((a: any) => a.name === "Taha CS").contacts], [true, 1]);
  assert.equal((await Lead.findOne({ waId: "966501112222" }).lean())!.assignee, "Taha CS");
});

test("older leads join; an old open request doesn't reopen or replace a newer one; a new request does", async () => {
  const old = (d: string) => ({ createdAt: new Date(d), lastMessageAt: new Date(d), lastInboundAt: new Date(d), ai: { checkedAt: new Date() } });
  await Lead.create({ userId, waId: "971507770001", name: "Ali", partDescription: "door", ...old("2026-01-01") });
  await Lead.create({ userId, waId: "971507770001", name: "Ali", partDescription: "engine", status: "won", ...old("2026-02-01") });
  assert.equal(await syncDueLeads(), 2);
  assert.equal(await syncDueLeads(), 0, "done once");
  // the same two again, at the same moment: still one car each
  await Lead.updateMany({ waId: "971507770001" }, { $set: { "car.make": "Kia", "car.model": "Rio" } });
  await Promise.all((await Lead.find({ waId: "971507770001" }).lean()).map((l) => syncLead(l)));
  assert.equal((await byPhone("971507770001")).vehicles.length, 1);
  let c = await byPhone("971507770001");
  assert.deepEqual([c.stage, c.lookingFor, c.partCategory], ["customer", "door\nengine", "powertrain"]);
  await Lead.updateOne({ waId: "971507770001", partDescription: "door" }, { $set: { crmAt: null } });
  await syncDueLeads();
  c = await byPhone("971507770001");
  assert.deepEqual([c.stage, c.partCategory], ["customer", "powertrain"]);
  await write("971507770001", "need a mirror");
  await read({ partDescription: "mirror" });
  c = await byPhone("971507770001");
  assert.deepEqual([c.stage, c.partCategory], ["new", "body"]);
  assert.equal(c.activities.at(-1).to, "new");
});

test("new customers are shared out in turn when switched on", async () => {
  await call("/leads/settings", "PUT", { autoAssign: true });
  for (const [i, waId] of ["971507770011", "971507770012", "971507770013"].entries()) {
    await write(waId, `door ${i}`);
    await read({ partDescription: "door" });
  }
  await call("/leads/settings", "PUT", { autoAssign: false });
  const who = await Promise.all(["971507770011", "971507770012", "971507770013"].map(async (p) => (await byPhone(p)).assignee));
  assert.deepEqual(who, ["Taha CS", "Sara", "Taha CS"]);
  assert.equal((await Lead.findOne({ waId: "971507770012" }).lean())!.assignee, "Sara");
});

test("pipeline, follow-ups, assigning and reports", async () => {
  const c = await byPhone("966501112222");
  await call(`/customers/${c._id}`, "PATCH", { stage: "closing", dealValue: 400, followUpOn: today(), followUpNote: "collect" });
  const p = (await call("/customers/pipeline?assignee=Taha%20CS")).json;
  const closing = p.columns.find((x: any) => x.stage === "closing");
  assert.deepEqual([closing.count, closing.value, closing.cards[0].name, closing.cards[0].vehicle], [1, { AED: 400 }, "Mr Omar", "2020 Nissan Patrol Safari"]);
  const f = (await call("/customers/followups")).json;
  assert.deepEqual([f.due.rows.map((x: any) => x.followUpNote), f.overdue.count, f.waiting.count], [["collect"], 0, 4]);
  assert.equal((await call("/customers?missing=vin&partCategory=body")).json.total, 5);

  const shared = await call("/customers/assign?missing=vin", "POST", { all: true, agents: ["Sara", "Taha CS"] });
  assert.equal(shared.json.assigned, 5);
  assert.ok(Math.abs((await Customer.countDocuments({ userId, assignee: "Sara" })) - 2) <= 1);
  assert.equal((await call("/customers/assign", "POST", { ids: [String(c._id)], agents: ["X"] }, other)).json.assigned, 0);
  assert.equal((await call("/customers/assign", "POST", { agents: ["Sara"] })).status, 400);

  await call(`/customers/${c._id}`, "PATCH", { stage: "customer" });
  const lost = await byPhone("971507770011");
  await call(`/customers/${lost._id}`, "PATCH", { stage: "lost", lostReason: "Price too high" });
  const s = (await call("/customers/stats?days=7")).json;
  assert.deepEqual([s.totals.total, s.totals.won, s.totals.lost, s.revenue, s.lostReasons], [5, 1, 1, { AED: 400 }, [{ reason: "Price too high", n: 1 }]]);
  assert.deepEqual([s.missing.vin, s.by.ad[0].key], [5, "https://fb.me/abc"]);
  for (const path of ["pipeline", "followups", "stats"]) assert.doesNotMatch(JSON.stringify((await call(`/customers/${path}`, "GET", undefined, other)).json), /Omar/, path);
});

test("Zoho import: looked at first, then added once, filled from the messages by the AI", async () => {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const head = "Last Name,Mobile,WhatsApp ID,Email,Lead Status,Lead Source,Car Make,Car Model,Car Year,VIN,Part Requested,Part Category,Part Side,Stock Match,First Message,Last Message,Message Count,Chat Language,Ad Source,Wati Conversation Link,Last Customer Msg Time,Last Message Time,Created Time";
  const line = (o: Record<string, string>) => head.split(",").map((h) => q(o[h] ?? "")).join(",");
  const csv = [
    head,
    line({ "Last Name": "Nasser", "WhatsApp ID": "968911122233", "Lead Status": "Contacted", "Lead Source": "WhatsApp (Wati)", "Part Requested": `18 Dec 2026 23:53: ${AD}\n18 Dec 2026 23:54: gearbox camry 2015 muscat`, "Part Category": "Body Parts", "Stock Match": "Not in stock", "First Message": AD, "Last Message": "Agent (Taha  CS): checking", "Message Count": "4", "Chat Language": "English", "Ad Source": "Ad/source ID: 1 | URL: https://fb.me/zzz | type: 7", "Wati Conversation Link": "https://live.wati.io/1/teamInbox/a", "Last Customer Msg Time": "2026-12-01 10:00:00", "Last Message Time": "2026-12-01 11:00:00", "Created Time": "2026-12-01 09:00:00" }),
    line({ "Last Name": "Only ad", Mobile: "+974 5551 2222", "Lead Status": "Not Contacted", "Part Requested": `18 Dec 2026 23:53: ${AD}`, "Part Category": "Body Parts", "Part Side": "Both", "First Message": AD, "Chat Language": "English", "Last Message": "Agent (Amar Raza): hello", "Wati Conversation Link": "javascript:alert(1)", "Created Time": "2026-12-02 09:00:00" }),
    line({ "Last Name": "Other name", "WhatsApp ID": "966501112222", "Lead Status": "Lost Lead", VIN: "JN1TANY62U0000001", "Created Time": "2026-11-01 09:00:00" }),
    line({ "Last Name": "Sample", Mobile: "5555555555", Email: "x@noemail.invalid" }),
    line({ "Last Name": "Broken", Mobile: "9.71559E+11" }),
  ].join("\r\n");
  const send = async (p = "", body = csv, as = cookie) => {
    const r = await fetch(`${base}/customers/import?name=leads.csv${p}`, { method: "POST", headers: { cookie: as, "Content-Type": "application/octet-stream" }, body });
    return { status: r.status, json: (await r.json()) as any };
  };
  const before = await Customer.countDocuments({ userId });
  const look = await send();
  assert.deepEqual([look.status, look.json.added, look.json.updated, look.json.skippedCount, look.json.unknownAgents], [200, 2, 1, 2, [{ name: "Amar Raza", n: 1 }]], JSON.stringify(look.json));
  assert.equal(await Customer.countDocuments({ userId }), before, "only a look");
  assert.equal((await send("&apply=1&ai=1")).json.added, 2);
  let c = await byPhone("968911122233");
  assert.deepEqual([c.stage, c.assignee, c.country, c.lookingFor, c.availability, c.adSource, c.messages], ["contacted", "Taha CS", "Oman", "gearbox camry 2015 muscat", "not_found", "https://fb.me/zzz", 4]);
  assert.equal(c.createdAt.toISOString(), "2026-12-01T05:00:00.000Z");
  const ad = await byPhone("97455512222");
  assert.deepEqual([ad.lookingFor, ad.partCategory, ad.partSide, ad.language, ad.chatLink, ad.missing.includes("part"), ad.enrichAfter], ["", "", "", "", "", true, null]);
  const omar = await byPhone("966501112222");
  assert.deepEqual([omar.name, omar.stage, omar.vehicles[0].vin], ["Mr Omar", "customer", "JN1TANY62U0000001"], "known customers keep what we have and get what they lack");

  answer = { make: "Toyota", model: "Camry", year: "2015", vin: "", partDescription: "gearbox", searchTerms: [], partNumbers: [], city: "Muscat", condition: "" };
  await enrichImported();
  c = await byPhone("968911122233");
  assert.deepEqual([c.lookingFor, c.partCategory, c.city, c.vehicles[0].model, c.missing, c.enrichAfter], ["gearbox", "powertrain", "Muscat", "Camry", ["vin"], null]);
  assert.deepEqual((await call(`/customers/${c._id}`)).json.messages, [{ text: "gearbox camry 2015 muscat", at: null }]);

  const again = await send("&apply=1");
  assert.deepEqual([again.json.added, again.json.updated], [0, 3]);
  c = await byPhone("968911122233");
  assert.deepEqual([c.lookingFor, c.partCategory, c.vehicles.length], ["gearbox", "powertrain", 1]);
  assert.equal((await send("", "a,b\n1,2")).status, 400);
});
