/** Quotations: VAT modes, totals, amount in words, numbering, from a lead, invoice + paid, settings. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { Lead } from "../src/leads/models";
import { amountInWords, computeTotals, numberToWords } from "../src/quotes/totals";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let other = "";
let userId = "";

const call = async (path: string, method = "GET", body?: unknown, as = cookie) => {
  const res = await fetch(base + path, { method, headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: (await res.json()) as any };
};
const register = async (email: string) => {
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123", name: "Ibrahim" }) });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: ((await res.json()) as any).user.id };
};

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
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

test("totals: VAT on top, VAT included, no VAT; discount and shipping follow the same mode", () => {
  const add = computeTotals([{ qty: 1, unitPrice: 1000 }], { vatMode: "add", vatRate: 5 });
  assert.deepEqual([add.itemsNet, add.vat, add.total], [1000, 50, 1050]);
  const inc = computeTotals([{ qty: 1, unitPrice: 1050 }], { vatMode: "included", vatRate: 5 });
  assert.deepEqual([inc.itemsNet, inc.vat, inc.total], [1000, 50, 1050]);
  const none = computeTotals([{ qty: 2, unitPrice: 300 }], { vatMode: "none", vatRate: 5 });
  assert.deepEqual([none.vat, none.total], [0, 600]);
  const mix = computeTotals([{ qty: 2, unitPrice: 500 }, { qty: 1, unitPrice: 200 }], { vatMode: "add", vatRate: 5, discount: 100, shipping: 50 });
  assert.deepEqual([mix.itemsNet, mix.discountNet, mix.shippingNet, mix.taxable, mix.vat, mix.total], [1200, 100, 50, 1150, 57.5, 1207.5]);
  assert.deepEqual(mix.lines[0], { net: 1000, vat: 50, gross: 1050 });
  const tooMuch = computeTotals([{ qty: 1, unitPrice: 100 }], { vatMode: "add", vatRate: 5, discount: 500 });
  assert.equal(tooMuch.total, 0, "discount can't make it negative");
});

test("amount in words, per currency", () => {
  assert.equal(numberToWords(1050), "one thousand fifty");
  assert.equal(numberToWords(1207), "one thousand two hundred seven");
  assert.equal(amountInWords(1050, "AED"), "One Thousand Fifty UAE Dirhams Only");
  assert.equal(amountInWords(1207.5, "AED"), "One Thousand Two Hundred Seven UAE Dirhams and Fifty Fils Only");
  assert.equal(amountInWords(12.345, "KWD"), "Twelve Kuwaiti Dinars and Three Hundred Forty-Five Fils Only");
  assert.equal(amountInWords(99, "XYZ"), "Ninety-Nine XYZ Only");
});

test("settings: PartsBazar360 / Black Line details by default, editable", async () => {
  const s = await call("/quotes/settings");
  assert.equal(s.status, 200);
  assert.equal(s.json.settings.brand, "PartsBazar360");
  assert.equal(s.json.settings.legalName, "BLACK LINE USED AUTO SPARE PARTS TR. L.L.C");
  assert.equal(s.json.settings.phone, "+971 56 497 4989");
  assert.equal(s.json.settings.trn, "104067750000003");
  assert.equal(s.json.settings.currency, "AED");
  const u = await call("/quotes/settings", "PUT", { numberCode: "ibi", bank: { bankName: "Test Bank" } });
  assert.equal(u.status, 200, JSON.stringify(u.json));
  assert.equal(u.json.settings.numberCode, "ibi");
  assert.equal(u.json.settings.bank.bankName, "Test Bank");
  assert.equal(u.json.settings.bank.accountName, "BLACK LINE USED AUTO SPARE PARTS TR. L.L.C", "other bank fields kept");
  assert.equal((await call("/quotes/settings", "PUT", { numberCode: "a-b" })).status, 400);
});

test("quotation: numbers per day, totals stored, search, other users can't see it", async () => {
  const a = await call("/quotes", "POST", {
    customer: { name: "Bob Smith", phone: "+971 50 111 2222" },
    vehicle: { make: "Toyota", model: "Corolla", year: "2018" },
    items: [{ description: "Front brake pads", partNumber: "04465-02220", condition: "New", conditionType: "New Genuine", warranty: "6 months", qty: 2, unitPrice: 150 }],
    delivery: { method: "ship", cost: 30 },
  });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  assert.match(a.json.quote.number, /^QT-IBI-\d{6}-01$/);
  assert.equal(a.json.quote.createdBy, "Ibrahim");
  assert.equal(a.json.quote.totals.total, 346.5, "(2 x 150 + 30 shipping) + 5% VAT");
  assert.equal(a.json.quote.totals.inWords, "Three Hundred Forty-Six UAE Dirhams and Fifty Fils Only");
  const b = await call("/quotes", "POST", {});
  assert.match(b.json.quote.number, /-02$/);

  const found = await call("/quotes?q=04465");
  assert.deepEqual(found.json.quotes.map((x: any) => x.number), [a.json.quote.number]);
  assert.equal(found.json.quotes[0].total, 346.5);
  assert.equal((await call(`/quotes/${a.json.quote.id}`, "GET", undefined, other)).status, 404);

  // pickup: no shipping charged even if a cost was typed
  const p = await call(`/quotes/${a.json.quote.id}`, "PATCH", { delivery: { method: "pickup" }, payment: { method: "pickup" } });
  assert.equal(p.json.quote.totals.total, 315);
  const sent = await call(`/quotes/${a.json.quote.id}`, "PATCH", { status: "sent" });
  assert.ok(sent.json.quote.sentAt);
});

test("from a WhatsApp lead: customer, car and the parts we found are filled in", async () => {
  const lead = await Lead.create({
    userId, waId: "971501234567", name: "Ahmed", car: { make: "Honda", model: "Civic", year: "2017" }, partDescription: "front left headlight",
    ai: { matches: [{ title: "2016-2018 Honda Civic Front Left Headlight", partNumbers: ["33100-TBA-A01"], price: 189, inStock: true, confidence: "high", condition: "Used", where: "Superior Parts" }] },
  });
  const q = await call("/quotes", "POST", { leadId: String(lead._id) });
  assert.equal(q.status, 201, JSON.stringify(q.json));
  assert.equal(q.json.quote.customer.name, "Ahmed");
  assert.equal(q.json.quote.customer.phone, "+971501234567");
  assert.deepEqual(q.json.quote.vehicle, { make: "Honda", model: "Civic", year: "2017", vin: "" });
  assert.equal(q.json.quote.items[0].partNumber, "33100-TBA-A01");
  assert.equal(q.json.quote.items[0].unitPrice, 189);
  assert.equal(q.json.quote.leadId, String(lead._id));
});

test("invoice, paid, duplicate; an invoiced quotation can't be deleted", async () => {
  const q = (await call("/quotes", "POST", { customer: { name: "Sara" }, items: [{ description: "Mirror", qty: 1, unitPrice: 100 }] })).json.quote;
  assert.equal((await call("/quotes/" + (await call("/quotes", "POST", {})).json.quote.id + "/invoice", "POST", {})).status, 400, "no parts: no invoice");
  const inv = await call(`/quotes/${q.id}/invoice`, "POST", {});
  assert.match(inv.json.quote.invoiceNumber, /^INV-IBI-\d{6}-01$/);
  assert.equal(inv.json.quote.status, "invoiced");
  const again = await call(`/quotes/${q.id}/invoice`, "POST", {});
  assert.equal(again.json.quote.invoiceNumber, inv.json.quote.invoiceNumber, "same number the second time");
  const paid = await call(`/quotes/${q.id}/paid`, "POST", { how: "warehouse" });
  assert.equal(paid.json.quote.status, "paid");
  assert.equal(paid.json.quote.paidHow, "warehouse");
  const unpaid = await call(`/quotes/${q.id}/paid`, "POST", { how: "" });
  assert.equal(unpaid.json.quote.status, "invoiced");
  assert.equal((await call(`/quotes/${q.id}`, "DELETE")).status, 400);
  const dup = await call(`/quotes/${q.id}/duplicate`, "POST", {});
  assert.equal(dup.status, 201);
  assert.equal(dup.json.quote.status, "draft");
  assert.equal(dup.json.quote.invoiceNumber, "");
  assert.equal(dup.json.quote.items[0].description, "Mirror");
  assert.equal((await call(`/quotes/${dup.json.quote.id}`, "DELETE")).status, 200);
});
