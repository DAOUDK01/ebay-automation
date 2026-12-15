/** WhatsApp lead inbox: WATI webhook, part numbers from messages, stock check, assignment, replies. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";
process.env.MASTER_CLAUDE_BUDGET_USD = "1";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import { findPartNumbers, findVehicle } from "../src/leads/extract";
import { Lead, LeadMessage, WatiSettings } from "../src/leads/models";
import { watiDeps } from "../src/leads/wati";
import { ListingPart, Vendor, VendorItem } from "../src/master/models";
import { researchDeps } from "../src/master/research";
import { DEFAULT_SETTINGS, Store } from "../src/models/Store";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let otherCookie = "";
let userId = "";
let hookUrl = "";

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
const wati = (o: { id: string; waId: string; text: string; owner?: boolean; eventType?: string; name?: string; timestamp?: number }) => ({
  id: o.id, created: new Date().toISOString(), whatsappMessageId: `wamid.${o.id}`, conversationId: "c1", ticketId: "t1",
  text: o.text, type: "text", data: null, timestamp: String(o.timestamp ?? Math.floor(Date.now() / 1000)), owner: o.owner ?? false,
  eventType: o.eventType ?? "message", statusString: "SENT", waId: o.waId, senderName: o.name ?? "Bob", channelPhoneNumber: "15550001111",
});
const post = async (url: string, body: unknown) => {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return res.status;
};
/** the webhook answers first and works after: wait for the lead to show up */
const settle = () => new Promise((r) => setTimeout(r, 250));

before(async () => {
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
  await ListingPart.create({
    userId, storeId: store._id, itemId: "111", title: "2016-2018 Honda Civic Front Left Headlight OEM 33100-TBA-A01", price: 189, quantity: 2, status: "active",
    partNumbers: ["33100TBAA01"], url: "https://www.ebay.com/itm/111",
    compat: [{ Year: "2017", Make: "Honda", Model: "Civic", Trim: "EX" }], compatCount: 1, detailsAt: new Date(),
  });
  const v = await Vendor.create({ userId, name: "LKQ North", leadTimeDays: 3 });
  await VendorItem.create({ userId, vendorId: v._id, key: "pn:9091902240|", partNumber: "90919-02240", partNumbers: ["9091902240"], title: "Coil", quantity: 6 });
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("part numbers and vehicle read from chat text", () => {
  assert.deepEqual(findPartNumbers("Hi do u have 33100-TBA-A01 for my civic? also 8K0941029AA"), ["33100-TBA-A01", "8K0941029AA"]);
  assert.deepEqual(findPartNumbers("price for 9091902240 pls"), ["9091902240"]);
  assert.deepEqual(findPartNumbers("my car is a 2017 honda, call me at 12:30, budget 150.00, years 2016-2018"), []);
  assert.deepEqual(findPartNumbers("need headlight"), []);
  assert.equal(findVehicle("need headlight for my 2017 honda civic ex please"), "2017 honda civic ex");
  assert.equal(findVehicle("2015 Toyota Camry front bumper"), "2015 Toyota Camry");
  assert.equal(findVehicle("no year here"), "");
});

test("settings: webhook address per user, token kept secret, endpoint cleaned", async () => {
  const s = await call("/leads/settings");
  assert.equal(s.status, 200);
  assert.equal(s.json.settings.connected, false);
  assert.match(s.json.settings.webhookUrl, /\/api\/wati\/webhook\/[0-9a-f]{48}$/);
  const saved = await call("/leads/settings", "PUT", {
    endpoint: "https://live-mt-server.wati.io/12345/api/v1/", token: "Bearer secret-token", team: ["Ali", "Sara", "Ali"], unavailableAssignee: "Sara",
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.settings.endpoint, "https://live-mt-server.wati.io/12345");
  assert.equal(saved.json.settings.connected, true);
  assert.deepEqual(saved.json.settings.team, ["Ali", "Sara"]);
  assert.equal(JSON.stringify(saved.json).includes("secret-token"), false, "the token never comes back");
  assert.equal((await call("/leads/settings", "PUT", { endpoint: "http://insecure.example" })).status, 400);
  hookUrl = saved.json.settings.webhookUrl.replace(/^.*\/api/, base);
});

test("webhook: customer message -> lead, green when we have it on eBay, duplicates and our own messages ignored", async () => {
  assert.equal(await post(hookUrl.replace(/[0-9a-f]{48}$/, "0".repeat(48)), wati({ id: "x", waId: "1", text: "hi" })), 404, "unknown key");
  assert.equal(await post(hookUrl, wati({ id: "m1", waId: "15551234567", name: "Bob", text: "Do you have 33100-TBA-A01 for 2017 Honda Civic EX?" })), 200);
  await post(hookUrl, wati({ id: "m1", waId: "15551234567", text: "Do you have 33100-TBA-A01 for 2017 Honda Civic EX?" })); // WATI retried
  await post(hookUrl, wati({ id: "m2", waId: "15551234567", text: "our reply", owner: true }));
  await post(hookUrl, wati({ id: "m3", waId: "15551234567", text: "x", eventType: "sentMessageDELIVERED" }));
  await settle();
  const leads = await Lead.find({ userId }).lean();
  assert.equal(leads.length, 1);
  const l: any = leads[0];
  assert.equal(l.name, "Bob");
  assert.deepEqual(l.partNumbers, ["33100-TBA-A01"]);
  assert.equal(l.vehicle, "2017 Honda Civic EX");
  assert.equal(l.availability, "in_stock");
  assert.equal(l.checks[0].ebayQuantity, 2);
  assert.equal(l.checks[0].fits, "yes");
  assert.equal(await LeadMessage.countDocuments({ leadId: l._id }), 1, "stored once");

  const detail = await call(`/leads/${l._id}`);
  assert.equal(detail.json.canReply, true);
  assert.match(detail.json.reply, /Yes, we have 33100-TBA-A01 in stock: .*\$189\.00\. It fits your 2017 Honda Civic EX\./);
  assert.equal((await call(`/leads/${l._id}`, "GET", undefined, otherCookie)).status, 404, "other users can't see it");

  // a follow-up from the same customer joins the same lead and adds the number
  await post(hookUrl, wati({ id: "m4", waId: "15551234567", text: "and the coil 90919-02240?" }));
  await settle();
  const again: any = await Lead.findById(l._id).lean();
  assert.deepEqual(again.partNumbers, ["33100-TBA-A01", "90919-02240"]);
  assert.equal(again.availability, "in_stock");
  assert.equal(await Lead.countDocuments({ userId }), 1);
});

test("yellow when only a vendor has it; red goes to procurement automatically", async () => {
  await post(hookUrl, wati({ id: "v1", waId: "15550000001", text: "need 90919-02240" }));
  await post(hookUrl, wati({ id: "r1", waId: "15550000002", text: "looking for 52119-AB123 asap" }));
  await settle();
  const yellow: any = await Lead.findOne({ waId: "15550000001" }).lean();
  assert.equal(yellow.availability, "vendor");
  assert.equal(yellow.checks[0].vendor.vendorName, "LKQ North");
  const red: any = await Lead.findOne({ waId: "15550000002" }).lean();
  assert.equal(red.availability, "not_found");
  assert.equal(red.assignee, "Sara", "the procurement person from settings");
  assert.equal(red.status, "sourcing");

  const list = await call("/leads?status=open");
  assert.equal(list.json.total, 3);
  assert.deepEqual(list.json.open, { in_stock: 1, vendor: 1, not_found: 1 });
  assert.equal((await call("/leads?availability=not_found")).json.leads[0].id, String(red._id));
  assert.equal((await call("/leads?assignee=Sara")).json.total, 1);

  // the team fixes a number: checked again
  const fixed = await call(`/leads/${red._id}`, "PATCH", { partNumbers: ["90919-02240"], assignee: "Ali" });
  assert.equal(fixed.json.lead.availability, "vendor");
  assert.equal(fixed.json.lead.assignee, "Ali");
});

test("no part number: Claude reads the request (numbers it invents are dropped); without words it isn't asked", async () => {
  let asked = 0;
  const real = researchDeps.ask;
  researchDeps.ask = (async () => {
    asked++;
    return { data: { partNumbers: ["33100 TBA A01", "99999-ZZ999"], vehicle: "2017 Honda Civic", partDescription: "front left headlight" }, costUsd: 0.01 };
  }) as any;
  try {
    const m = await call("/leads", "POST", { name: "Walk-in", text: "the light on the front left of my 2017 civic, old one says 33100 TBA A01" });
    assert.equal(m.status, 201, JSON.stringify(m.json));
    assert.equal(asked, 1);
    assert.deepEqual(m.json.lead.partNumbers, ["33100 TBA A01"], "only numbers really in the message");
    assert.equal(m.json.lead.partDescription, "front left headlight");
    assert.equal(m.json.lead.availability, "in_stock");
    assert.equal(m.json.lead.source, "manual");

    await post(hookUrl, wati({ id: "h1", waId: "15550000003", text: "hello" }));
    await settle();
    assert.equal(asked, 1, "a greeting isn't sent to Claude");
    const hello: any = await Lead.findOne({ waId: "15550000003" }).lean();
    assert.equal(hello.availability, "unknown");
    assert.match((await call(`/leads/${hello._id}`)).json.reply, /part number and your vehicle/);
  } finally {
    researchDeps.ask = real;
  }
});

test("reply: sent through WATI within 24 hours, refused after", async () => {
  const sent: string[] = [];
  const real = watiDeps.fetch;
  watiDeps.fetch = (async (url: string, init: any) => {
    sent.push(`${url} ${init.headers.Authorization}`);
    return new Response(JSON.stringify({ ok: true, result: "success", message: { id: "out1", text: "x", type: "text" } }), { status: 200 });
  }) as any;
  try {
    const lead: any = await Lead.findOne({ waId: "15550000001" }).lean();
    const r = await call(`/leads/${lead._id}/reply`, "POST", { text: "We can get it in 3 days" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(sent, ["https://live-mt-server.wati.io/12345/api/v1/sendSessionMessage/15550000001?messageText=We%20can%20get%20it%20in%203%20days Bearer secret-token"]);
    assert.equal(r.json.lead.status, "quoted");
    const msgs = (await call(`/leads/${lead._id}`)).json.messages;
    assert.deepEqual(msgs.map((m: any) => [m.direction, m.by]), [["in", ""], ["out", "parts@example.test"]]);

    await Lead.updateOne({ _id: lead._id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 3600_000) } });
    const late = await call(`/leads/${lead._id}/reply`, "POST", { text: "hello?" });
    assert.equal(late.status, 400);
    assert.match(late.json.error, /24 hours/);
    assert.equal(sent.length, 1);

    // WATI refusing the token is reported, not hidden
    await Lead.updateOne({ _id: lead._id }, { $set: { lastInboundAt: new Date() } });
    watiDeps.fetch = (async () => new Response("{}", { status: 401 })) as any;
    const denied = await call(`/leads/${lead._id}/reply`, "POST", { text: "hi" });
    assert.equal(denied.status, 400);
    assert.match(denied.json.error, /access token/);
  } finally {
    watiDeps.fetch = real;
  }
});

test("a won/lost lead is closed: the customer's next message starts a new lead; delete removes messages", async () => {
  const lead: any = await Lead.findOne({ waId: "15550000002" }).lean();
  await call(`/leads/${lead._id}`, "PATCH", { status: "won" });
  await post(hookUrl, wati({ id: "n1", waId: "15550000002", text: "thanks, also need 90919-02240" }));
  await settle();
  assert.equal(await Lead.countDocuments({ waId: "15550000002" }), 2);
  assert.equal((await call(`/leads/${lead._id}`, "DELETE")).status, 200);
  assert.equal(await LeadMessage.countDocuments({ leadId: lead._id }), 0);
  assert.equal(await WatiSettings.countDocuments({ userId: new Types.ObjectId(userId) }), 1);
});
