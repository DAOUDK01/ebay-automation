/** Dialer: the phone line's settings, who a number belongs to, and calls in the customer's log and the team's day. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { phonesIn } from "../src/calls/contacts";
import { Call, PhoneSettings } from "../src/calls/models";
import { dialString } from "../src/calls/routes";
import { Customer } from "../src/customers/models";
import { Vendor, VendorSheet } from "../src/master/models";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let other = "";
let userId = "";

const call = async (path: string, method = "GET", body?: unknown, as = cookie) => {
  const res = await fetch(base + path, { method, headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, headers: res.headers, json: (await res.json()) as any };
};
const register = async (email: string) => {
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123", name: "Boss" }) });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: ((await res.json()) as any).user.id };
};
const start = async (number: string, o: object = {}) => (await call("/calls", "POST", { number, direction: "out", agent: "Taha", ...o })).json;
const customer = async (id: string) => (await call(`/customers/${id}`)).json.customer;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Customer.init();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const me = await register("calls@example.test");
  cookie = me.cookie;
  userId = me.id;
  other = (await register("calls2@example.test")).cookie;
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("numbers as the phone system wants them", () => {
  assert.deepEqual(["050 123 4567", "+971 50 123 4567", "04 333 1234"].map((n) => dialString(n, "plus")), ["+971501234567", "+971501234567", "+97143331234"]);
  assert.deepEqual(["+971 50 123 4567", "+966 50 111 2222", "04 333 1234"].map((n) => dialString(n, "local")), ["0501234567", "00966501112222", "043331234"]);
  assert.equal(dialString("0501234567", "zeros"), "00971501234567");
  assert.deepEqual(["800 1234567", "999", "+971 800 1234"].map((n) => dialString(n, "local")), ["8001234567", "999", "8001234"]);
});

test("phone numbers are found in a vendor's contact text", () => {
  assert.deepEqual(phonesIn("Ahmed 04 333 1234 / +971 50 111 2222, ahmed123456789@x.ae"), ["04 333 1234", "+971 50 111 2222"]);
  assert.deepEqual(phonesIn("050-111-2222, 0501112222"), ["050-111-2222"]);
  assert.deepEqual(phonesIn("rep: Ali, 3 days, sales@x.ae"), []);
});

test("the line's password is stored encrypted, never shown, and never follows to another server", async () => {
  const st = { server: "wss://pbx.example.test:8089/ws", domain: "pbx.example.test", callerNumber: "+971 4 333 0000", dialFormat: "local", lines: [{ agent: "Taha", user: "101", password: "s3cret-pass" }] };
  assert.equal((await call("/calls/settings", "PUT", { ...st, server: "ws://pbx.example.test" })).status, 400);
  assert.equal((await call("/calls/settings", "PUT", { ...st, lines: [...st.lines, { agent: "Sara", user: "101" }] })).status, 400);
  const saved = await call("/calls/settings", "PUT", st);
  assert.deepEqual(saved.json.settings.lines, [{ agent: "Taha", user: "101", hasPassword: true }]);
  assert.ok(!JSON.stringify(await PhoneSettings.find().lean()).includes("s3cret-pass"));
  const line = await call("/calls/line?agent=Taha");
  assert.deepEqual([line.json.line.password, line.headers.get("cache-control")], ["s3cret-pass", "no-store"]);
  assert.equal((await call("/calls/line?agent=Taha", "GET", undefined, other)).json.line, null, "another account");
  assert.equal((await call("/calls/line?agent=Sara")).json.line, null);
  const again = [{ agent: "Taha", user: "101" }];
  assert.equal((await call("/calls/settings", "PUT", { ...st, lines: again })).json.settings.lines[0].hasPassword, true, "kept when left empty");
  assert.equal((await call("/calls/settings", "PUT", { ...st, server: "wss://elsewhere.test/ws", lines: again })).json.settings.lines[0].hasPassword, false);
  await call("/calls/settings", "PUT", st);
});

test("a teammate called by extension is shown by name", async () => {
  const { call: c, dial } = await start("101", { agent: "Sara" });
  assert.deepEqual([c.contactName, c.contactId, dial], ["Taha", "", "101"]);
  await Call.deleteMany({ _id: c.id });
});

test("a call that is answered is a contact; one that isn't leaves them waiting", async () => {
  const { id } = (await call("/customers", "POST", { name: "Omar", phone: "+971 50 123 4567", lookingFor: "gearbox" })).json.customer;
  let r = await start("0501234567");
  assert.deepEqual([r.contact.name, r.dial, r.call.status], ["Omar", "0501234567", "active"]);
  await call(`/calls/${r.call.id}/ended`, "POST", { status: "no_answer" });
  let c = await customer(id);
  assert.deepEqual([c.stage, c.lastContactAt, c.activities.map((a: any) => [a.type, a.text])], ["new", null, [["note", "Called, no answer"]]]);

  r = await start("0501234567");
  await call(`/calls/${r.call.id}/answered`, "POST", {});
  await Call.updateOne({ _id: r.call.id }, { $set: { answeredAt: new Date(Date.now() - 125_000) } });
  const ends = await Promise.all([1, 2, 3].map(() => call(`/calls/${r.call.id}/ended`, "POST", { status: "answered" })));
  assert.ok(ends.every((e) => e.json.call.seconds === 125));
  await call(`/calls/${r.call.id}`, "PATCH", { outcome: "wants_price", note: "Left side", followUpOn: "2027-01-05", followUpNote: "send price" });
  c = await customer(id);
  assert.deepEqual([c.stage, c.assignee, c.followUpOn, c.followUpNote], ["contacted", "Taha", "2027-01-05", "send price"]);
  assert.deepEqual(c.activities.filter((a: any) => a.type === "call").map((a: any) => [a.text, a.by]), [["Called, talked 2 min 5 s. Wants a price. Left side", "Taha"]]);
  assert.equal((await call("/customers/report")).json.agents.find((a: any) => a.name === "Taha").contacts, 1);

  r = await start("+971501234567", { direction: "in" });
  await call(`/calls/${r.call.id}/ended`, "POST", { status: "missed" });
  const waiting = (await call("/customers/followups")).json.waiting;
  assert.deepEqual([waiting.count, waiting.rows[0].name], [1, "Omar"], "a missed call waits for us");
  const { agents } = (await call("/calls/day")).json;
  assert.deepEqual(agents, [{ agent: "Taha", made: 2, answered: 1, missed: 1, seconds: 125 }]);
  assert.equal((await call("/calls?show=missed")).json.total, 1);
});

test("a call that never went out isn't in the customer's log", async () => {
  const c = (await call("/customers", "POST", { name: "Lina", phone: "0507778888" })).json.customer;
  const r = await start("0507778888");
  await call(`/calls/${r.call.id}/ended`, "POST", { status: "failed", reason: "microphone blocked" });
  assert.equal((await customer(c.id)).activities.length, 0);
  assert.equal((await call("/calls")).json.calls[0].reason, "microphone blocked");
});

test("somebody who asked not to be called isn't dialled", async () => {
  const c = (await call("/customers", "POST", { name: "Noor", phone: "0509990000", doNotCall: true })).json.customer;
  const r = await call("/calls", "POST", { number: "050 999 0000", direction: "out" });
  assert.deepEqual([r.status, /Noor asked not to be called/.test(r.json.error)], [409, true]);
  assert.equal((await call("/calls", "POST", { number: "0509990000", direction: "in" })).status, 201, "they may call us");
  await call(`/customers/${c.id}`, "PATCH", { doNotCall: false });
  assert.equal((await call("/calls", "POST", { number: "0509990000", direction: "out" })).status, 201);
});

test("a missed call rings several agents but is noted once", async () => {
  const c = (await call("/customers", "POST", { name: "Huda", phone: "0502223333" })).json.customer;
  const ringing = await Promise.all(["Taha", "Sara", "Amar"].map((agent) => start("0502223333", { direction: "in", agent })));
  await Promise.all(ringing.map((r) => call(`/calls/${r.call.id}/ended`, "POST", { status: "missed" })));
  assert.deepEqual((await customer(c.id)).activities.map((a: any) => a.text), ["Missed call from them"]);
});

test("a new caller is saved with the call in their log", async () => {
  const r = await start("+966 55 000 1111", { direction: "in" });
  assert.equal(r.contact, null);
  await call(`/calls/${r.call.id}/answered`, "POST", {});
  await call(`/calls/${r.call.id}/ended`, "POST", { status: "answered" });
  const saved = await call(`/calls/${r.call.id}/customer`, "POST", { name: "Fahad" });
  assert.deepEqual([saved.status, saved.json.call.contactName], [201, "Fahad"]);
  const c = await customer(saved.json.call.contactId);
  assert.deepEqual([c.phone, c.source, c.stage, c.assignee, c.activities.filter((a: any) => a.type === "call").map((a: any) => a.text)], ["+966 55 000 1111", "phone", "contacted", "Taha", ["They called"]]);
  assert.equal((await call(`/calls/${r.call.id}/customer`, "POST", { name: "Fahad" })).status, 409);
});

test("vendors and their suppliers can be found and called", async () => {
  const v = await Vendor.create({ userId, name: "Gulf Parts", contact: "Ravi 04 333 1234, ravi@gulf.test" });
  await VendorSheet.create({ userId, vendorId: v._id, name: "Yard 7", contact: "+971 55 444 3333" });
  assert.deepEqual((await call("/calls/contacts")).json.contacts.map((c: any) => [c.name, c.detail, c.phoneKey]), [["Gulf Parts", "Vendor", "97143331234"], ["Yard 7", "Supplier of Gulf Parts", "971554443333"]]);
  assert.deepEqual((await call("/calls/contacts?q=055%20444")).json.contacts.map((c: any) => c.name), ["Yard 7"]);
  assert.deepEqual((await call("/calls/contacts?q=oma")).json.contacts.map((c: any) => c.name), ["Omar"]);
  const r = await start("043331234");
  assert.deepEqual([r.contact.type, r.contact.name], ["vendor", "Gulf Parts"]);
  await call(`/calls/${r.call.id}/ended`, "POST", { status: "busy" });
  assert.equal((await call(`/calls?vendorId=${v._id}`)).json.total, 1);
  assert.equal((await call("/calls", "GET", undefined, other)).json.total, 0);
  assert.equal((await call(`/calls/${r.call.id}/ended`, "POST", { status: "busy" }, other)).status, 404);
  for (const number of ["hello", "1", "12345678901234567"]) assert.equal((await call("/calls", "POST", { number, direction: "out" })).status, 400, number);
});
