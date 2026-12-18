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
  assert.deepEqual([r.json.customer.stage, r.json.customer.followUpNote, r.json.customer.activities.find((a: any) => a.type === "call").by], ["contacted", "Send price", "Ali"]);
  assert.ok(r.json.customer.lastContactAt);
  const due = await call("/customers?due=1");
  assert.deepEqual([due.json.due, due.json.total], [1, 1]);
  await call(`/customers/${id}`, "PATCH", { followUpOn: "2099-01-01" });
  assert.equal((await call("/customers?due=1")).json.total, 0);
  const del = await call(`/customers/${id}/activities/${note.json.customer.activities[0].id}`, "DELETE");
  assert.deepEqual(del.json.customer.activities.map((a: any) => a.type).sort(), ["call", "stage", "stage", "stage", "stage"].slice(0, del.json.customer.activities.length));
  assert.ok(!del.json.customer.activities.some((a: any) => a.type === "note"));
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
  assert.equal((await call(`/customers/${c.id}`)).json.customer.stage, "quoted", "a buyer who asks again is a new deal");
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

test("team progress: leads given to agents, deals close to winning, the day's work per agent", async () => {
  const me = await register("boss@example.test");
  const as = me.cookie;
  const get = async (p = "") => (await call(`/customers/report${p}`, "GET", undefined, as)).json;
  const agent = (r: any, name: string) => r.agents.find((a: any) => a.name === name);
  await call("/leads/settings", "PUT", { team: ["Ali", "Sara", "Idle"] }, as);
  const lead = (waId: string, o: object = {}) => Lead.create({ userId: me.id, waId, name: waId, partDescription: "door", ...o });
  const [l1, l1b, l2, l3] = [await lead("971500000011"), await lead("971500000011"), await lead("971500000012"), await lead("971500000013")];

  let r = await get();
  assert.deepEqual([r.unassigned.count, r.agents.map((a: any) => a.name).sort()], [4, ["Ali", "Idle", "Sara"]]);
  assert.equal((await call("/customers/assign-leads", "POST", { leadIds: [String(l1._id)], assignee: "" }, as)).status, 400);
  assert.equal((await call("/customers/assign-leads", "POST", { leadIds: [l1, l1b, l2].map((l) => String(l._id)), assignee: "Ali" }, as)).json.assigned, 3);
  // another user can't take them
  assert.equal((await call("/customers/assign-leads", "POST", { leadIds: [String(l3._id)], assignee: "X" }, other)).json.assigned, 0);
  // assigning in Leads works the same
  await call(`/leads/${l3._id}`, "PATCH", { assignee: "Sara" }, as);
  r = await get();
  assert.deepEqual([r.unassigned.count, agent(r, "Ali").open, agent(r, "Ali").added, agent(r, "Sara").open], [0, 2, 2, 1], "two leads of one person are one customer");

  const list = (await call("/customers", "GET", undefined, as)).json.customers;
  const id = (key: string) => list.find((c: any) => c.waNumber === key).id;
  const [a1, a2, s1] = [id("971500000011"), id("971500000012"), id("971500000013")];
  await call(`/customers/${a1}`, "PATCH", { stage: "closing", dealValue: 1500, closeOn: today() }, as);
  await call("/quotes", "POST", { customerId: a2, vatMode: "none", items: [{ description: "Door", qty: 1, unitPrice: 800 }] }, as);
  await call(`/customers/${a2}`, "PATCH", { stage: "closing" }, as);
  await call(`/customers/${a2}/activities`, "POST", { type: "call", text: "Will pay tonight" }, as);
  await call(`/customers/${s1}/activities`, "POST", { type: "note", text: "not a contact" }, as);
  r = await get();
  assert.deepEqual([r.totals.closing, r.totals.closingValue], [2, { AED: 2300 }], "entered value, else the quotation");
  assert.deepEqual(r.deals.map((d: any) => [d.id, d.assignee]), [[a1, "Ali"], [a2, "Ali"]]);
  assert.deepEqual([agent(r, "Ali").contacts, agent(r, "Ali").toClosing, agent(r, "Sara").contacts, agent(r, "Idle").contacts], [1, 2, 0, 0]);

  // won on the board: the lead is won too; moved and moved back isn't progress
  await call(`/customers/${a1}`, "PATCH", { stage: "customer" }, as);
  assert.equal((await Lead.findById(l1b._id).lean())!.status, "won");
  await call(`/customers/${s1}`, "PATCH", { stage: "lost" }, as);
  await call(`/customers/${s1}`, "PATCH", { stage: "new" }, as);
  r = await get();
  assert.deepEqual([agent(r, "Ali").won, agent(r, "Ali").wonValue, r.totals.closing, r.totals.lost], [1, { AED: 1500 }, 1, 0]);
  assert.ok(r.events.some((e: any) => e.type === "stage" && e.to === "customer" && e.by === "Ali"));

  // another day has none of it, but shows the deals as they stand
  const old = await get("?day=2020-01-01");
  assert.deepEqual([old.day, old.totals.won, old.totals.contacts, old.totals.closing, old.events.length], ["2020-01-01", 0, 0, 1, 0]);

  // a won customer who asks again is an open deal again; losing a lead in Leads loses the deal
  const again = await lead("971500000011", { partDescription: "mirror" });
  await call("/customers/assign-leads", "POST", { leadIds: [String(again._id)], assignee: "Sara" }, as);
  assert.deepEqual([(await call(`/customers/${a1}`, "GET", undefined, as)).json.customer.stage, agent(await get(), "Sara").open], ["new", 2]);
  await call(`/leads/${l3._id}`, "PATCH", { status: "lost" }, as);
  assert.equal((await call(`/customers/${s1}`, "GET", undefined, as)).json.customer.stage, "lost");
  // a quotation made straight from a lead nobody saved joins the board
  const fresh = await lead("971500000014");
  await call("/quotes", "POST", { leadId: String(fresh._id) }, as);
  r = await get();
  assert.deepEqual([r.totals.quoted, r.unassigned.count], [1, 1]);
});
