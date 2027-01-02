/** What the team does in WATI: who is active, what customers wait for, and promises ("we will let you know") nobody kept. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { Call } from "../src/calls/models";
import { Customer } from "../src/customers/models";
import { Lead, LeadMessage, WatiSettings } from "../src/leads/models";
import { AUTH_COOKIE, signSession } from "../src/middleware/auth";
import { User } from "../src/models/User";
import { Attendance, TeamSettings } from "../src/team/models";
import { kindOf } from "../src/team/promise";
import { codeProblem, signature } from "../src/team/codes";
import { noteReply, WatiOperator, WatiPromise, WatiReply } from "../src/team/wati";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let bossId = "";
let boss = "";
let saraId = "";
let sara = "";
let ali = "";
const PHONE = "971501112222";
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const call = async (p: string, method = "GET", body?: unknown, as = boss, headers: object = {}) => {
  const res = await fetch(base + p, { method, headers: { cookie: as, "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
};
const uid = () => new mongoose.Types.ObjectId(bossId);
const reply = (text: string, min: number, more: object = {}) => noteReply(uid(), { waId: PHONE, operator: "Sara", text, at: ago(min), ...more });
const promises = async (as = boss) => (await call("/team/promises", "GET", undefined, as)).json.promises as any[];
/** Sara on the board */
const row = async () => {
  const { json } = await call("/team");
  return { ...json.shifts.flatMap((s: any) => s.people).find((p: any) => p.id === saraId).wati, board: json.wati };
};
/** checked in this many minutes ago */
const checkedIn = (min: number) => {
  const at = ago(min);
  const hour = 3600_000;
  return Attendance.create({
    userId: bossId, memberId: saraId, shift: "morning", day: new Date(Date.now() + 5 * hour).toISOString().slice(0, 10), startsAt: at, endsAt: new Date(Date.now() + 3 * hour), closesAt: new Date(Date.now() + 5 * hour),
    periods: [{ in: at, out: null }], openSince: at, lastSeenAt: at,
  } as any);
};
/** a customer of Sara's who wrote these many minutes ago */
async function customer(wrote: number[], more: object = {}) {
  const lead = await Lead.create({ userId: bossId, waId: PHONE, name: "Omar", assignee: "Sara", lastMessageAt: ago(Math.min(...wrote)) });
  await LeadMessage.insertMany(wrote.map((m) => ({ userId: bossId, leadId: lead._id, direction: "in", text: "price?", at: ago(m) })));
  return Customer.create({ userId: bossId, name: "Omar", phone: `+${PHONE}`, phoneKey: PHONE, assignee: "Sara", lastInboundAt: ago(Math.min(...wrote)), ...more });
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([WatiReply.init(), WatiPromise.init(), WatiOperator.init(), Attendance.init()]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const login = async (d: object) => {
    const u = await User.create({ passwordHash: "-", ...d } as any);
    return [String(u._id), `${AUTH_COOKIE}=${signSession(String(u._id))}`];
  };
  [bossId, boss] = await login({ email: "boss@x.test", name: "Boss" });
  [saraId, sara] = await login({ email: "sara@x.test", name: "Sara", ownerId: bossId, role: "wati" });
  [, ali] = await login({ email: "ali@x.test", name: "Ali", ownerId: bossId, role: "wati" });
});
beforeEach(async () => {
  await Promise.all([Attendance, TeamSettings, WatiReply, WatiPromise, WatiOperator, Customer, Lead, LeadMessage, Call, WatiSettings].map((m: any) => m.deleteMany({})));
  await User.updateOne({ _id: saraId }, { $set: { shift: "morning", shiftSince: ago(60 * 24 * 90), watiOpenedAt: null, watiOpenedName: "" } });
  await WatiSettings.create({ userId: bossId, webhookKey: "k1", endpoint: "https://live-mt-server.wati.io/12345", team: ["Sara", "Ali"], lastReplyAt: ago(1) });
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("promises, courtesies and answers, as the team writes them", () => {
  const all = (kind: string, list: string[]) => assert.deepEqual(list.filter((t) => kindOf(t) !== kind).map((t) => `${t} => ${kindOf(t)}`), [], kind);
  all("promise", [
    "Yes, we are checking and we'll let you know shortly", "We’re checking and will let u know", "ok sir let me check", "I will check and get back to you", "We will update you soon",
    "Still checking with the vendor sir", "checking availability, please wait", "One moment please", "please wait", "give me 5 minutes", "Will inform you in a while",
    "I'll send you the price shortly", "we will share the quotation", "will call you tomorrow", "Let me confirm with our warehouse", "We are looking for the part", "I need to ask the supplier",
    "Left one is 500 AED, for the right one we will let you know", "Checking sir", "will revert shortly", "kindly hold on",
    "سنخبرك قريبا", "جاري التحقق من توفر القطعة", "لحظة من فضلك", "بشيك وبرد عليك", "نتأكد ونخبرك", "انتظر دقيقة", "راح نبلغك",
    "main check karke batata hun", "check kar raha hoon sir", "pata karta hun", "thori der wait karen", "abhi batati hoon", "confirm kar ke batate hain", "bata dunga",
    "میں چیک کر کے بتاتا ہوں", "تھوڑی دیر انتظار کریں",
  ]);
  all("courtesy", ["Thank you", "ok sir", "You're welcome!", "👍", "", "Good morning", "شكرا لك", "السلام عليكم", "Thank you so much dear 🙏", "noted", "shukriya janab"]);
  all("answer", [
    "Yes it is available, 500 AED", "Sorry, not available", "No", "Price is 1200 AED including delivery", "Please send me the chassis number and I will check", "Send us the VIN, we will check and let you know",
    "Do you want new or used?", "It fits your car", "نعم متوفر بسعر 500 درهم", "ارسل رقم الشاصي", "جی ہاں، یہ دستیاب ہے", "ji available hai 800 dirham", "Once you confirm we will send the quotation", "Checked, we have it in stock", "Let me know if you need anything else",
  ]);
  assert.equal(kindOf("", "image"), "answer");
});

test("a promise stands until a real answer, whatever order replies arrive in", async () => {
  await customer([400]);
  await reply("We are checking, will let you know", 390);
  await reply("Thank you sir", 389);
  let [p] = await promises();
  assert.equal(p.name, "Omar");
  assert.equal(p.memberId, saraId);
  assert.equal(p.by, "Sara");
  assert.equal(p.due, true);
  assert.equal(p.text, "We are checking, will let you know");
  // still at it: waits since the first, the reminder counts from the last
  await reply("Still checking sir", 60);
  [p] = await promises();
  assert.equal(+new Date(p.promisedAt), +(await WatiReply.findOne({ text: /^We are/ }))!.at);
  assert.equal(p.due, false);
  // an older answer that the catch-up brings late doesn't settle what was promised after it
  await reply("It was 300 AED last year", 395);
  assert.equal((await promises()).length, 1);
  await reply("Available, 500 AED", 5);
  assert.deepEqual(await promises(), []);
  await reply("Will let you know about the other one", 1);
  assert.equal((await promises())[0].due, false);
});

test("the same reply from the webhook and the catch-up counts once, also at the same moment", async () => {
  const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 3600_000);
  const r = { waId: PHONE, operator: "Sara", text: "let me check", at };
  await Promise.all([noteReply(uid(), r), noteReply(uid(), r), noteReply(uid(), { ...r, operator: "Sara" })]);
  assert.equal(await WatiReply.countDocuments(), 1);
  assert.equal((await promises()).length, 1);
  assert.equal((await promises())[0].name, `+${PHONE}`, "nobody saved: the number");
});

test("the webhook: an agent's reply is counted, the bot's isn't, and the customer's record still follows", async () => {
  await customer([30]);
  const post = (o: object) => fetch(`${base}/wati/webhook/k1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventType: "sessionMessageSent_v2", waId: PHONE, owner: true, type: "text", conversationId: "c9", timestamp: String(Math.floor(Date.now() / 1000)), ...o }) });
  await post({ text: "Our bot will let you know", operatorName: "Bot" });
  await post({ text: "We will let you know", operatorName: "Sara CS", operatorEmail: "other@x.test" });
  for (let i = 0; i < 100 && !(await Customer.findOne({ "activities.type": "whatsapp" })); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(await Customer.findOne({ "activities.by": "Sara" }));
  const list = await promises();
  assert.equal(list.length, 1);
  assert.equal(list[0].memberId, saraId);
  assert.equal(list[0].chatLink, "https://live.wati.io/12345/teamInbox/c9");
});

test("told on the phone, lost, or marked as answered: nothing is owed", async () => {
  const c = await customer([400]);
  await reply("will let you know", 390);
  await Customer.updateOne({ _id: c._id }, { $push: { activities: { type: "note", by: "Sara", at: ago(5) } } });
  assert.equal((await promises()).length, 1, "a note is not an answer");
  await Customer.updateOne({ _id: c._id }, { $push: { activities: { type: "call", by: "Sara", at: ago(4) } } });
  assert.equal((await promises()).length, 0);
  await Customer.updateOne({ _id: c._id }, { $set: { activities: [], stage: "lost" } });
  assert.equal((await promises()).length, 0);
  await Customer.updateOne({ _id: c._id }, { $set: { stage: "sourcing" } });

  const [p] = await promises();
  assert.equal((await promises(ali)).length, 0, "not Ali's");
  assert.equal((await promises(sara)).length, 1);
  assert.equal((await call(`/team/promises/${p.id}/done`, "POST", undefined, ali)).status, 404);
  assert.equal((await call(`/team/promises/${p.id}/done`, "POST", undefined, sara)).status, 200);
  assert.equal((await call(`/team/promises/${p.id}/done`, "POST", undefined, sara)).status, 404);
  assert.equal((await promises()).length, 0);
  await reply("checking again, will let you know", 0);
  assert.equal((await promises()).length, 1, "a new promise");
});

test("working, idle and quiet", async () => {
  await checkedIn(120);
  await reply("Hello, 500 AED", 25);
  let w = await row();
  assert.equal(w.state, "quiet", "nobody waits for her");
  assert.equal(w.replies, 1);
  assert.equal(w.customers, 1);

  await customer([24, 20, 15], { lastContactAt: ago(22) });
  w = await row();
  assert.equal(w.state, "idle");
  assert.equal(w.unread, 2, "what came after our last contact");
  assert.equal(w.waiting, 1);
  assert.ok(Math.abs(+new Date(w.waitingSince) - +ago(20)) < 5000);

  // she opened a chat from the Hub
  assert.equal((await call("/team/me/opened", "POST", { name: "Omar" }, sara)).status, 200);
  w = await row();
  assert.equal(w.state, "working");
  assert.equal(w.lastOpenedName, "Omar");
  await User.updateOne({ _id: saraId }, { $set: { watiOpenedAt: null } });

  // on the phone for the last 20 minutes
  const c = await Call.create({ userId: bossId, direction: "out", agent: "Sara", answeredAt: ago(20), status: "active", createdAt: ago(21) } as any);
  assert.equal((await row()).state, "working");
  await Call.deleteOne({ _id: c._id });
  // another number of minutes
  await TeamSettings.create({ userId: bossId, idleAfterMin: 30 });
  assert.equal((await row()).state, "working");
});

test("nobody is called inactive without knowing", async () => {
  await customer([20]);
  await checkedIn(5);
  assert.equal((await row()).state, "working", "just came in");
  await Attendance.deleteMany({});
  assert.equal((await row()).state, null, "not checked in");
  await checkedIn(60);
  assert.equal((await row()).state, "unlinked", "no reply of hers was ever seen");
  await noteReply(uid(), { waId: PHONE, operator: "Shop Phone", text: "hi", at: ago(50) });
  let w = await row();
  assert.deepEqual(w.board.strangers.map((x: any) => x.name), ["Shop Phone"]);
  await reply("500 AED", 50);
  assert.equal((await row()).state, "idle");
  await WatiSettings.updateOne({}, { $set: { lastReplyAt: null } });
  w = await row();
  assert.equal(w.state, "unknown", "WATI doesn't report replies");
  assert.equal(w.board.connected, false);
});

test("a login's email address decides before its name", async () => {
  await noteReply(uid(), { waId: PHONE, operator: "Agent 7", email: "Sara@x.test", text: "will let you know", at: ago(1) });
  assert.equal((await promises())[0].by, "Sara");
});

test("check-in remembers the device; the settings are saved; members don't see the board", async () => {
  await TeamSettings.create({ userId: bossId, morning: { start: "00:00", end: "16:00" }, evening: { start: "16:00", end: "00:00" } });
  const shift = (Date.now() / 3600_000 + 5) % 24 < 16 ? "morning" : "evening";
  await User.updateOne({ _id: saraId }, { shift });
  const r = await call("/team/me/check-in", "POST", undefined, sara, { "User-Agent": "Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537.36" });
  assert.equal(r.json.periods[0].device, "phone");
  const times = { morning: { start: "09:00", end: "17:00" }, evening: { start: "17:00", end: "02:00" }, lateAfterMin: 10 };
  assert.equal((await call("/team/settings", "PUT", { ...times, idleAfterMin: 15, promiseAfterHours: 6 })).status, 200);
  assert.equal((await call("/team/settings", "PUT", times)).status, 200, "an open page from before");
  const { json } = await call("/team");
  assert.equal(json.idleAfterMin, 15);
  assert.equal(json.promiseAfterHours, 6);
  assert.equal(JSON.stringify(json).includes('"record"'), false);
  assert.equal((await call("/team", "GET", undefined, sara)).status, 403);
  assert.equal((await call("/team?day=2026-12-01")).json.wati, null);
});

test("a code word at the end of a message, as people really type it", () => {
  const is = (text: string, code = "AT") => signature(text, [code])?.code === code;
  for (const t of ["500 AED AT", "500 AED At", "500 AED\nat", "Available. at", "Yes -AT", "yes - at", "500 AED A.T", "500 AED A T", "500 AED AT.", "*500 AED* AT 🙏", "AT", "ہاں دستیاب ہے AT", "price 500 (AT)"]) assert.ok(is(t), t);
  for (const t of ["what are you looking at", "the FORMAT", "WHAT", "500 AED", "", "AT 500 AED", "AT&T phone", "that's a t"]) assert.ok(!is(t), t);
  assert.ok(is("500 aed bk", "BK"), "no word: small letters are fine");
  assert.equal(signature("Thank you AT", ["BK", "AT"])?.rest, "Thank you");
  for (const c of ["A", "12", "OK", "pm", "-", "abcdefghijklm"]) assert.ok(codeProblem(c), c);
  for (const c of ["AT", "A.T", "ATA", "BK1"]) assert.equal(codeProblem(c), "", c);
});

test("two people on one WATI login: the code word decides who is active", async () => {
  const people = (await call("/users")).json.users;
  const aliId = people.find((u: any) => u.name === "Ali").id;
  const set = (id: string, codes: string[]) => call(`/users/${id}`, "PATCH", { codes });
  const aliRow = async () => (await call("/team")).json.shifts.flatMap((s: any) => s.people).find((p: any) => p.id === aliId)?.wati;
  await User.updateOne({ _id: aliId }, { $set: { shift: "morning", shiftSince: ago(60 * 24 * 90) } });
  await customer([400]);
  await checkedIn(120);
  // sent before anybody had a code: read again once they have one
  await reply("500 AED AL", 30);
  await reply("available SR", 90);
  assert.equal((await set(aliId, ["AL"])).status, 200);
  assert.equal((await row()).replies, 1, "Ali's is no longer Sara's");
  assert.equal((await set(saraId, ["SR"])).status, 200);
  assert.equal((await set(saraId, ["al"])).status, 409, "taken");
  assert.equal((await set(saraId, ["OK"])).status, 400);
  let w = await row();
  assert.equal(w.state, "idle", "Ali's reply on her login isn't hers");
  assert.ok(Math.abs(+new Date(w.lastReplyAt) - +ago(90)) < 5000);
  assert.ok(Math.abs(+new Date((await aliRow()).lastReplyAt) - +ago(30)) < 5000);
  // nobody signed: it counts for nobody, and the admin sees it
  await reply("sorry not available", 3);
  await noteReply(uid(), { waId: PHONE, operator: "Sara", text: "", type: "image", at: ago(2) });
  w = await row();
  assert.equal(w.state, "idle");
  assert.deepEqual(w.board.unsigned, [{ name: "Sara", count: 1 }]);
  // a promise is the signer's, and only they can close it
  await reply("We will let you know. AL", 1);
  const [p] = await promises();
  assert.equal(p.by, "Ali");
  assert.equal(p.memberId, aliId);
  assert.equal((await call(`/team/promises/${p.id}/done`, "POST", {}, sara)).status, 404);
  assert.equal((await call(`/team/promises/${p.id}/done`, "POST", {}, ali)).status, 200);
  await reply("200 AED SR", 1);
  assert.equal((await row()).state, "working");
  // through the webhook: the customer's log names the signer too
  await call("/wati/webhook/k1", "POST", { eventType: "sessionMessageSent", waId: PHONE, operatorName: "Sara", text: "sent the invoice AL", timestamp: String(Math.floor(Date.now() / 1000)) });
  let by: string[] = [];
  for (let i = 0; i < 40 && !by.includes("Ali"); i++) {
    await new Promise((ok) => setTimeout(ok, 50));
    by = ((await Customer.findOne({ phoneKey: PHONE }).lean()) as any).activities.map((a: any) => a.by);
  }
  assert.ok(by.includes("Ali") && !by.includes("Sara"), by.join());
  await set(aliId, []);
  await set(saraId, []);
  await User.updateOne({ _id: aliId }, { $set: { shift: null } });
});
