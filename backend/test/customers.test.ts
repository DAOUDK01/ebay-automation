/** Customers: one per phone number, search, follow-ups, log, links with leads and quotations, export, ownership. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { phoneKey, today } from "../src/customers/link";
import { Customer } from "../src/customers/models";
import { Lead } from "../src/leads/models";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let other = "";
let userId = "";

const call = async (path: string, method = "GET", body?: unknown, as = cookie) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
};
const register = async (email: string) => {
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123", name: "Ibrahim" }) });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: ((await res.json()) as any).user.id };
};

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Customer.init();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const me = await register("sales@example.test");
  cookie = me.cookie;
  userId = me.id;
  other = (await register("other@example.test")).cookie;
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("phone numbers: one form however typed; other countries stay apart", () => {
  for (const p of ["+971 56 497 4989", "00971564974989", "056 497 4989", "564974989", "971-56-4974989", "+971 (0)56 497 4989"]) assert.equal(phoneKey(p), "971564974989", p);
  assert.equal(phoneKey("+966 56 497 4989"), "966564974989");
  assert.equal(phoneKey(""), "");
});

test("add, find and edit; the same number twice is refused; needs something to call them by", async () => {
  assert.equal((await call("/customers", "POST", {})).status, 400);
  const a = await call("/customers", "POST", {
    name: "Sara Khan", phone: "+971 50 111 2222", type: "workshop", city: "Sharjah", tags: ["VIP"],
    vehicles: [{ make: "Nissan", model: "Sunny", year: "2016", vin: "jn1bv7ar0gm000000" }],
  });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  assert.equal(a.json.customer.vehicles[0].vin, "JN1BV7AR0GM000000");
  const dup = await call("/customers", "POST", { name: "Sarah", phone: "050 111 2222" });
  assert.equal(dup.status, 409);
  assert.match(dup.json.error, /Sara Khan/);
  for (const q of ["sara", "sunny", "vip", "050 111", "1112222"]) assert.equal((await call(`/customers?q=${encodeURIComponent(q)}`)).json.total, 1, q);
  assert.equal((await call("/customers/lookup?phone=0501112222")).json.customer.name, "Sara Khan");
  const id = a.json.customer.id;
  assert.equal((await call(`/customers/${id}`, "PATCH", { name: "", phone: "", company: "" })).status, 400);
  assert.equal((await call(`/customers/${id}`, "PATCH", { stage: "lost", lostReason: "price" })).json.customer.lostReason, "price");
  assert.equal((await call(`/customers/${id}`, "PATCH", { stage: "new" })).json.customer.lostReason, "");
  // no phone: several are fine
  assert.equal((await call("/customers", "POST", { name: "Walk-in A" })).status, 201);
  assert.equal((await call("/customers", "POST", { name: "Walk-in B" })).status, 201);
});

test("log and follow-ups: a contact moves 'new' to 'contacted'; due ones listed", async () => {
  const id = (await call("/customers?q=sara")).json.customers[0].id;
  const note = await call(`/customers/${id}/activities`, "POST", { type: "note", text: "Prefers Arabic" });
  assert.equal(note.json.customer.stage, "new", "a note isn't a contact");
  const r = await call(`/customers/${id}/activities`, "POST", { type: "call", text: "Wants a price", by: "Ali", followUpOn: today(), followUpNote: "Send price" });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.customer.stage, r.json.customer.followUpNote, r.json.customer.activities[0].by], ["contacted", "Send price", "Ali"]);
  assert.ok(r.json.customer.lastContactAt);
  const due = await call("/customers?due=1");
  assert.deepEqual([due.json.due, due.json.total], [1, 1]);
  await call(`/customers/${id}`, "PATCH", { followUpOn: "2099-01-01" });
  assert.equal((await call("/customers?due=1")).json.total, 0);
  const del = await call(`/customers/${id}/activities/${note.json.customer.activities[0].id}`, "DELETE");
  assert.equal(del.json.customer.activities.length, 1);
});

test("from a WhatsApp lead: saved once, then its new car and request are added", async () => {
  const lead = (o: object) => Lead.create({ userId, waId: "971559998888", name: "Omar", ...o });
  const l1 = await lead({ car: { make: "Kia", model: "Cerato", year: "2018", vin: "" }, partDescription: "bumper", status: "lost" });
  const a = await call("/customers/from-lead", "POST", { leadId: String(l1._id) });
  assert.deepEqual([a.status, a.json.created, a.json.customer.phone, a.json.customer.lookingFor], [201, true, "+971559998888", "bumper"]);
  await call("/customers/from-lead", "POST", { leadId: String(l1._id) });
  const l2 = await lead({ car: { make: "Nissan", model: "Patrol", year: "2020", vin: "" }, partDescription: "headlight" });
  const b = await call("/customers/from-lead", "POST", { leadId: String(l2._id) });
  assert.deepEqual([b.status, b.json.created, b.json.customer.id], [200, false, a.json.customer.id]);
  assert.deepEqual(b.json.customer.vehicles.map((v: any) => v.model), ["Cerato", "Patrol"]);
  assert.equal(b.json.customer.lookingFor, "bumper\nheadlight");
  assert.equal((await call(`/customers/${b.json.customer.id}`)).json.leads.length, 2);
});

test("quotations: filled from the customer, listed on their page, and move the stage", async () => {
  const c = (await call("/customers?q=omar")).json.customers[0];
  const q = await call("/quotes", "POST", { customerId: c.id, items: [{ description: "Bumper", qty: 1, unitPrice: 100 }] });
  assert.equal(q.status, 201, JSON.stringify(q.json));
  assert.deepEqual([q.json.quote.customer.name, q.json.quote.vehicle.model, q.json.quote.customerId], ["Omar", "Cerato", c.id]);
  // typed by hand with the same number, and one for somebody else in another country
  await call("/quotes", "POST", { customer: { name: "Omar", phone: "055 999 8888" } });
  await call("/quotes", "POST", { customer: { name: "Not him", phone: "+966 55 999 8888" } });
  let d = await call(`/customers/${c.id}`);
  assert.equal(d.json.quotes.length, 2);
  assert.equal(d.json.customer.stage, "quoted");
  await call(`/quotes/${q.json.quote.id}/paid`, "POST", { how: "cod" });
  d = await call(`/customers/${c.id}`);
  assert.equal(d.json.customer.stage, "customer");
  assert.deepEqual(d.json.bought, { AED: 105 });
  await call("/quotes", "POST", { customerId: c.id });
  assert.equal((await call(`/customers/${c.id}`)).json.customer.stage, "customer", "a new quote doesn't move a buyer back");
});

test("export is safe in Excel; other users see nothing; delete keeps the leads", async () => {
  await call("/customers", "POST", { name: "=HYPERLINK(1)", company: 'A "B", C' });
  const csv = await (await fetch(`${base}/customers/export.csv`, { headers: { cookie } })).text();
  assert.ok(csv.includes("'=HYPERLINK(1)") && csv.includes('"A ""B"", C"') && csv.includes("+971559998888"), csv);
  const c = (await call("/customers?q=omar")).json.customers[0];
  assert.equal((await call("/customers", "GET", undefined, other)).json.total, 0);
  const tries: [string, string, unknown][] = [["GET", "", undefined], ["PATCH", "", { name: "x" }], ["DELETE", "", undefined], ["POST", "/activities", { type: "note", text: "x" }]];
  for (const [m, p, b] of tries) assert.equal((await call(`/customers/${c.id}${p}`, m, b, other)).status, 404, m);
  assert.equal((await call("/quotes", "POST", { customerId: c.id }, other)).status, 404);
  assert.equal((await call(`/customers/${c.id}`, "DELETE")).status, 200);
  assert.equal(await Lead.countDocuments({ waId: "971559998888" }), 2);
});
