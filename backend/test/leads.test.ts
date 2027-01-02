/** WhatsApp leads: WATI webhook -> lead records, AI reads car/parts/numbers, inventory match, colours. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";
process.env.MASTER_CLAUDE_BUDGET_USD = "1";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import { EXTRACT_PROMPT, findPartNumbers, findVins } from "../src/leads/extract";
import { MATCH_PROMPT, modelWord } from "../src/leads/match";
import { Lead, LeadMessage } from "../src/leads/models";
import { analyzeDueLeads } from "../src/leads/process";
import { ListingPart, Vendor, VendorItem } from "../src/master/models";
import { claudeConfig, researchDeps } from "../src/master/research";
import { DEFAULT_SETTINGS, Store } from "../src/models/Store";
import { searchDeps } from "../src/master/search";
import { vinDeps } from "../src/master/vin";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let otherCookie = "";
let userId = "";
let hookUrl = "";
const ids: Record<string, string> = {};

const call = async (path: string, method = "GET", body?: unknown, as = cookie) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
};
const register = async (email: string) => {
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123" }) });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: ((await res.json()) as any).user.id };
};
/** what WATI posts for a customer's message */
const wati = (o: { id: string; waId: string; text: string; owner?: boolean; eventType?: string; name?: string }) => ({
  id: o.id, created: new Date().toISOString(), whatsappMessageId: `wamid.${o.id}`, conversationId: `conv-${o.waId}`, ticketId: "t1",
  text: o.text, type: "text", data: null, timestamp: String(Math.floor(Date.now() / 1000)), owner: o.owner ?? false,
  eventType: o.eventType ?? "message", statusString: "SENT", waId: o.waId, senderName: o.name ?? "Bob", channelPhoneNumber: "15550001111",
});
const post = async (body: unknown, url = hookUrl) => (await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
/** the webhook answers first and stores after: wait until the stored messages stop changing */
const settle = async () => {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const n = await LeadMessage.countDocuments();
    if (n === last) return;
    last = n;
  }
};
/** the customer stopped typing: let the worker analyse now */
const analyzeNow = async () => {
  await settle();
  await Lead.updateMany({ analyzeAfter: { $ne: null } }, { $set: { analyzeAfter: new Date(Date.now() - 1000) } });
  await analyzeDueLeads();
};

/** fake Claude: extraction answers by message text; the match step returns what `matchAnswer` decides */
type Extract = { make?: string; model?: string; year?: string; vin?: string; partDescription?: string; searchTerms?: string[]; partNumbers?: string[] };
let extractAnswer: (text: string) => Extract = () => ({});
let matchAnswer: (candidates: any[]) => { summary: string; matches: { id: string; confidence: string; reason: string }[] } = () => ({ summary: "", matches: [] });
const calls = { extract: 0, match: 0, lastCandidates: [] as any[] };

before(async () => {
  // no eBay or NHTSA calls from tests unless a test turns them on
  searchDeps.onDemand = false;
  vinDeps.fetch = (async () => {
    throw new Error("offline");
  }) as any;
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const me = await register("parts@example.test");
  cookie = me.cookie;
  userId = me.id;
  otherCookie = (await register("other@example.test")).cookie;
  const store = await Store.create({
    userId, ebayUserId: "superior_parts", name: "Superior Parts", auth: { refreshTokenEnc: encrypt("rt"), scopes: [] }, settings: structuredClone(DEFAULT_SETTINGS),
  });
  const civic = await ListingPart.create({
    userId, storeId: store._id, itemId: "111", title: "2016-2018 Honda Civic Front Left Headlight OEM 33100-TBA-A01", price: 189, quantity: 2, status: "active",
    partNumbers: ["33100TBAA01"], url: "https://www.ebay.com/itm/111", compat: [{ Year: "2017", Make: "Honda", Model: "Civic", Trim: "EX" }], compatCount: 1, detailsAt: new Date(),
  });
  const gearbox = await ListingPart.create({
    userId, storeId: store._id, itemId: "222", title: "Nissan Sunny Automatic Gearbox Transmission 1.5L", price: 650, quantity: 1, status: "active",
    compat: [{ Year: "2014", Make: "Nissan", Model: "Sunny" }, { Year: "2015", Make: "Nissan", Model: "Sunny" }], compatCount: 2, detailsAt: new Date(),
  });
  await ListingPart.create({ userId, storeId: store._id, itemId: "333", title: "Nissan Sunny Front Right Headlight", price: 120, quantity: 3, status: "active", compat: [] });
  const v = await Vendor.create({ userId, name: "LKQ North", leadTimeDays: 3 });
  const coil = await VendorItem.create({ userId, vendorId: v._id, key: "pn:9091902240|", partNumber: "90919-02240", partNumbers: ["9091902240"], title: "Ignition coil", quantity: 6 });
  ids.civic = `L:${store._id}:${civic.itemId}`;
  ids.gearbox = `L:${store._id}:${gearbox.itemId}`;
  ids.coil = `V:${coil._id}`;

  researchDeps.ask = (async (opts: any) => {
    if (opts.system === EXTRACT_PROMPT) {
      calls.extract++;
      const x = extractAnswer(opts.payload.customer_messages);
      return { data: { make: "", model: "", year: "", vin: "", partDescription: "", searchTerms: [], partNumbers: [], ...x }, costUsd: 0.001 };
    }
    if (opts.system === MATCH_PROMPT) {
      calls.match++;
      calls.lastCandidates = opts.payload.candidates;
      return { data: matchAnswer(opts.payload.candidates), costUsd: 0.002 };
    }
    throw new Error("unexpected Claude call");
  }) as any;
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("part numbers and VINs read from chat text", () => {
  assert.deepEqual(findPartNumbers("Hi do u have 33100-TBA-A01 for my civic? also 8K0941029AA"), ["33100-TBA-A01", "8K0941029AA"]);
  assert.deepEqual(findPartNumbers("price for 9091902240 pls"), ["9091902240"]);
  assert.deepEqual(findPartNumbers("my car is a 2017 honda, call me at 12:30, budget 150.00, years 2016-2018"), []);
  assert.deepEqual(findVins("vin WATAGDFESFD001525 thanks"), ["WATAGDFESFD001525"]);
  assert.deepEqual(findPartNumbers("vin WATAGDFESFD001525"), [], "a VIN isn't a part number");
  assert.deepEqual(findPartNumbers("Hi PartsBazar360! I need a headlight"), [], "the shop's name isn't a part number");
  assert.deepEqual(findPartNumbers("55401-48150-C0 and HO2502165"), ["55401-48150-C0", "HO2502165"]);
  assert.equal(modelWord("Golf 7"), "Golf");
  assert.equal(modelWord("Civic EX"), "Civic");
  assert.equal(modelWord("Land Cruiser 200"), "Land Cruiser");
  assert.equal(modelWord("RAV4"), "RAV4");
});

test("settings: webhook address per user, WATI account for chat links, team", async () => {
  const s = await call("/leads/settings");
  assert.equal(s.status, 200);
  assert.match(s.json.settings.webhookUrl, /\/api\/wati\/webhook\/[0-9a-f]{48}$/);
  const saved = await call("/leads/settings", "PUT", { watiAccount: "10253005", team: ["Ali", "Sara", "Ali"], unavailableAssignee: "Sara" });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.settings.watiAccount, "10253005");
  assert.deepEqual(saved.json.settings.team, ["Ali", "Sara"]);
  assert.equal((await call("/leads/settings", "PUT", { watiAccount: "https://evil.example" })).status, 400);
  // the AI model: Sonnet until another is chosen, and only ones we know the price of
  assert.equal(saved.json.settings.aiModel, "claude-sonnet-5-6");
  assert.deepEqual(await claudeConfig(userId), { model: "claude-sonnet-5-6", effort: "low", inputPricePerMtok: 2, outputPricePerMtok: 10 });
  assert.equal((await call("/leads/settings", "PUT", { aiModel: "claude-made-up" })).status, 400);
  assert.equal((await call("/leads/settings", "PUT", { aiModel: "claude-haiku-5-5" })).json.settings.aiModel, "claude-haiku-5-5");
  assert.deepEqual(await claudeConfig(userId), { model: "claude-haiku-5-5", effort: "low", inputPricePerMtok: 0.1, outputPricePerMtok: 0.5 });
  hookUrl = saved.json.settings.webhookUrl.replace(/^.*\/api/, base);
});

test("webhook: messages stored at once, analysed once the customer pauses; duplicates and our own messages ignored", async () => {
  assert.equal(await post(wati({ id: "x", waId: "1", text: "hi" }), hookUrl.replace(/[0-9a-f]{48}$/, "0".repeat(48))), 404, "unknown key");
  extractAnswer = (t) => (t.includes("33100") ? { make: "Honda", model: "Civic", year: "2017", partDescription: "front left headlight", searchTerms: ["headlight"] } : {});
  matchAnswer = (c) => ({ summary: "We have it: 2 on Superior Parts at $189.", matches: c.filter((x) => x.id === ids.civic).map((x) => ({ id: x.id, confidence: "high", reason: "same part number" })) });
  await post(wati({ id: "m1", waId: "15551234567", name: "Bob", text: "Hello" }));
  await post(wati({ id: "m2", waId: "15551234567", text: "Do you have 33100-TBA-A01 for 2017 Honda Civic?" }));
  await post(wati({ id: "m2", waId: "15551234567", text: "Do you have 33100-TBA-A01 for 2017 Honda Civic?" })); // WATI retried
  await post(wati({ id: "m3", waId: "15551234567", text: "our agent's reply", owner: true }));
  await post(wati({ id: "m4", waId: "15551234567", text: "x", eventType: "sentMessageDELIVERED" }));
  await settle();
  let l: any = await Lead.findOne({ waId: "15551234567" }).lean();
  assert.ok(l.analyzeAfter, "waiting for the customer to finish");
  assert.equal(l.availability, "unknown");
  assert.equal(await LeadMessage.countDocuments({ leadId: l._id }), 2, "Hello + the question, once each");

  await analyzeNow();
  l = await Lead.findById(l._id).lean();
  assert.equal(calls.extract, 1, "one analysis for the whole burst");
  assert.deepEqual(l.partNumbers, ["33100-TBA-A01"]);
  assert.deepEqual(l.car, { make: "Honda", model: "Civic", year: "2017", vin: "" });
  assert.equal(l.availability, "in_stock");
  assert.equal(l.ai.summary, "We have it: 2 on Superior Parts at $189.");
  assert.equal(l.ai.matches[0].where, "Superior Parts");
  assert.equal(l.analyzeAfter, null);

  const detail = await call(`/leads/${l._id}`);
  assert.equal(detail.json.lead.watiLink, "https://live.wati.io/10253005/teamInbox/conv-15551234567");
  assert.equal(detail.json.messages.length, 2);
  assert.equal(detail.json.reply, undefined, "no reply box: the chat stays in WATI");
  assert.equal((await call(`/leads/${l._id}`, "GET", undefined, otherCookie)).status, 404, "other users can't see it");
  assert.equal((await call(`/leads/${l._id}/reply`, "POST", { text: "hi" })).status, 404, "no sending from the tool");
});

test("described part (no number): this car's listings with the part's words, Claude picks the right one", async () => {
  extractAnswer = () => ({ make: "Nissan", model: "Sunny", year: "2015", partDescription: "gearbox", searchTerms: ["gearbox", "transmission"] });
  matchAnswer = (c) => ({ summary: "Gearbox for a 2015 Sunny: 1 in stock, $650.", matches: c.map((x) => ({ id: x.id, confidence: "high", reason: "fits 2014-2015 Sunny" })) });
  await post(wati({ id: "g1", waId: "15550000009", name: "handsome", text: "nissan sunny gearbox 2015" }));
  await analyzeNow();
  const l: any = await Lead.findOne({ waId: "15550000009" }).lean();
  assert.deepEqual(calls.lastCandidates.map((c: any) => c.id), [ids.gearbox], "the headlight isn't a candidate");
  assert.equal(calls.lastCandidates[0].fits_year, true);
  assert.equal(l.vehicle, "2015 Nissan Sunny");
  assert.equal(l.partDescription, "gearbox");
  assert.equal(l.availability, "in_stock");
  assert.match(l.ai.summary, /\$650/);
});

test("vendor only = yellow; unsure = blue; nothing = red, assigned to procurement without asking Claude to match", async () => {
  extractAnswer = (t) =>
    t.includes("coil") ? { partDescription: "ignition coil", searchTerms: ["ignition coil"], partNumbers: ["90919-02240"] }
    : t.includes("headlight") ? { make: "Nissan", model: "Sunny", partDescription: "headlight", searchTerms: ["headlight"] }
    : { make: "Kia", model: "Pegas", year: "2026", partDescription: "front right headlight", searchTerms: ["headlight"] };
  matchAnswer = (c) => ({ summary: "", matches: c.map((x) => ({ id: x.id, confidence: x.id === ids.coil ? "high" : "medium", reason: "side not given" })) });
  await post(wati({ id: "v1", waId: "15550000001", text: "need ignition coil 90919-02240" }));
  await post(wati({ id: "p1", waId: "15550000002", text: "sunny headlight" }));
  await post(wati({ id: "r1", waId: "15550000003", text: "فانوس امامي يمين بيجاس ٢٠٢٦" }));
  const before = calls.match;
  await analyzeNow();
  const yellow: any = await Lead.findOne({ waId: "15550000001" }).lean();
  assert.equal(yellow.availability, "vendor");
  assert.equal(yellow.ai.matches[0].where, "LKQ North");
  const blue: any = await Lead.findOne({ waId: "15550000002" }).lean();
  assert.equal(blue.availability, "possible", "Claude wasn't sure (side not given)");
  const red: any = await Lead.findOne({ waId: "15550000003" }).lean();
  assert.equal(red.availability, "not_found");
  assert.match(red.ai.summary, /Nothing in our eBay listings or vendor sheets matches front right headlight for a 2026 Kia Pegas/);
  assert.equal(red.assignee, "Sara");
  assert.equal(red.status, "sourcing");
  assert.equal(calls.match - before, 2, "no Claude match call when there are no candidates");

  const list = await call("/leads?status=open");
  assert.deepEqual(list.json.open, { in_stock: 2, vendor: 1, possible: 1, not_found: 1 });
  assert.equal((await call("/leads?availability=possible")).json.leads[0].id, String(blue._id));
});

test("team corrections stay: edited fields are checked again and not overwritten by the AI", async () => {
  const red: any = await Lead.findOne({ waId: "15550000003" }).lean();
  matchAnswer = (c) => ({ summary: "Found it.", matches: c.map((x) => ({ id: x.id, confidence: "high", reason: "right side" })) });
  const fixed = await call(`/leads/${red._id}`, "PATCH", { make: "Nissan", model: "Sunny", year: "", partDescription: "headlight", assignee: "Ali" });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.json));
  assert.equal(fixed.json.lead.availability, "in_stock");
  assert.equal(fixed.json.lead.assignee, "Ali");
  // the next customer message is read again, but the corrected car stays
  await post(wati({ id: "r2", waId: "15550000003", text: "please quick" }));
  await analyzeNow();
  const after: any = await Lead.findById(red._id).lean();
  assert.equal(after.car.make, "Nissan");
  assert.equal(after.car.model, "Sunny");
  assert.deepEqual(after.edited.sort(), ["make", "model", "partDescription", "year"]);
});

test("customers' model names: 'Golf 7' finds 'Volkswagen Golf' listings; a part without a car is grey, not red", async () => {
  extractAnswer = (t) => (t.includes("golf") ? { make: "Volkswagen", model: "Golf 7", year: "2016", partDescription: "headlight", searchTerms: ["headlight"] } : { partDescription: "gearbox", searchTerms: ["gearbox"] });
  matchAnswer = (c) => ({ summary: "", matches: c.map((x) => ({ id: x.id, confidence: "medium", reason: "year?" })) });
  const store = await Store.findOne({ userId });
  await ListingPart.create({ userId, storeId: store!._id, itemId: "444", title: "2017-2018 Volkswagen Golf Alltrack Headlight Assembly 5H1941036", price: 300, quantity: 1, status: "active", compat: [] });
  await post(wati({ id: "golf1", waId: "15550000020", text: "headlight for my golf 7 2016" }));
  await post(wati({ id: "gb1", waId: "15550000021", text: "gearbox please" }));
  await analyzeNow();
  const golf: any = await Lead.findOne({ waId: "15550000020" }).lean();
  assert.equal(golf.availability, "possible");
  assert.match(golf.ai.matches[0].title, /Golf Alltrack Headlight/);
  const gb: any = await Lead.findOne({ waId: "15550000021" }).lean();
  assert.equal(gb.availability, "unknown");
  assert.match(gb.ai.summary, /not for which car/);
});

test("Claude off: part numbers still matched exactly; greetings stay grey; manual leads analysed at once", async () => {
  await call("/leads/settings", "PUT", { useClaude: false });
  const before = calls.extract;
  const m = await call("/leads", "POST", { name: "Walk-in", text: "need 90919-02240" });
  assert.equal(m.status, 201, JSON.stringify(m.json));
  assert.equal(m.json.lead.availability, "vendor");
  await post(wati({ id: "h1", waId: "15550000004", text: "hello" }));
  await analyzeNow();
  assert.equal((await Lead.findOne({ waId: "15550000004" }).lean())!.availability, "unknown");
  assert.equal(calls.extract, before, "Claude not used");
  await call("/leads/settings", "PUT", { useClaude: true });
});

test("a won/lost lead is closed: the customer's next message starts a new lead; delete removes messages", async () => {
  const lead: any = await Lead.findOne({ waId: "15550000002" }).lean();
  await call(`/leads/${lead._id}`, "PATCH", { status: "won" });
  await post(wati({ id: "n1", waId: "15550000002", text: "thanks, also need 90919-02240" }));
  await settle();
  assert.equal(await Lead.countDocuments({ waId: "15550000002" }), 2);
  assert.equal((await call(`/leads/${lead._id}`, "DELETE")).status, 200);
  assert.equal(await LeadMessage.countDocuments({ leadId: lead._id }), 0);
});

test("wrong side is never the part; a model without a make is still searched; a VIN fills in the car", async () => {
  // asked for the LEFT headlight, we only have the right one: Claude's "high" is overruled
  extractAnswer = () => ({ model: "Sunny", partDescription: "left headlight", searchTerms: ["headlight"] });
  matchAnswer = (c) => ({ summary: "", matches: c.map((x) => ({ id: x.id, confidence: "high", reason: "Sunny headlight" })) });
  await post(wati({ id: "side1", waId: "15550000090", text: "sunny left headlight" }));
  await analyzeNow();
  const side: any = await Lead.findOne({ waId: "15550000090" }).lean();
  assert.equal(calls.lastCandidates.length, 1, "found with the model alone");
  assert.equal(calls.lastCandidates[0].position_conflict, "asked for left, this is right");
  assert.equal(side.ai.matches[0].confidence, "low");
  assert.notEqual(side.availability, "in_stock");

  // only a VIN: NHTSA's answer fills make / model / year
  vinDeps.fetch = (async () => ({ ok: true, json: async () => ({ Results: [{ Make: "HONDA", Model: "Civic", ModelYear: "2017", DisplacementL: "2.0" }] }) })) as any;
  extractAnswer = (t) => ({ vin: "2HGFC2F59HH000000", partNumbers: t.includes("33100") ? ["33100-TBA-A01"] : [] });
  matchAnswer = (c) => ({ summary: "", matches: c.filter((x) => x.id === ids.civic).map((x) => ({ id: x.id, confidence: "high", reason: "same number" })) });
  await post(wati({ id: "vin1", waId: "15550000091", text: "33100-TBA-A01 for vin 2HGFC2F59HH000000" }));
  await analyzeNow();
  const v: any = await Lead.findOne({ waId: "15550000091" }).lean();
  assert.deepEqual([v.car.make, v.car.model, v.car.year], ["Honda", "Civic", "2017"]);
  assert.equal(v.vehicle, "2017 Honda Civic");
  vinDeps.fetch = (async () => {
    throw new Error("offline");
  }) as any;
});
