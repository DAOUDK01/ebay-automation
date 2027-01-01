/** Customer Service accounts: connecting, what they sync, their cards, opening listings, and the chat assistant. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.EBAY_CLIENT_ID = "APP-1";
process.env.EBAY_CLIENT_SECRET = "CERT-1";
process.env.EBAY_RUNAME = "RU-1";

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import { USER_SCOPES } from "../src/lib/ebay/auth";
import { ListingPart, Vendor, VendorItem } from "../src/master/models";
import { AUTH_COOKIE, signSession } from "../src/middleware/auth";
import { Listing } from "../src/models/Listing";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { Usage } from "../src/models/Usage";
import { User } from "../src/models/User";
import { assistDeps } from "../src/modules/messages/assist";
import { Message } from "../src/modules/messages/model";
import { MessageNotify } from "../src/modules/messages/notifications";
import { threadIdOf, threadKeyOf } from "../src/modules/messages/model";
import { Order } from "../src/modules/orders/model";
import inventory from "../src/modules/inventory";
import { runAccountSync, syncableModules } from "../src/services/accountSync";
import { fakeTrading } from "./fakeTrading";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
const realFetch = globalThis.fetch;
/** what connecting starts in the background must not reach the real eBay */
const noOutside = (async () => {
  throw new Error("no outside requests in tests");
}) as unknown as typeof fetch;
globalThis.fetch = noOutside;
const realCreate = assistDeps.create;
const OWNER = String(new mongoose.Types.ObjectId());
const OTHER = String(new mongoose.Types.ObjectId());

const call = async (path: string, method = "GET", body?: unknown, uid = OWNER) => {
  const r = await realFetch(base + path, {
    method,
    redirect: "manual",
    headers: { cookie: `${AUTH_COOKIE}=${signSession(uid)}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* a redirect */
  }
  return { status: r.status, json, location: decodeURIComponent(r.headers.get("location") ?? "") };
};
const makeStore = (name: string, o: Record<string, unknown> = {}) =>
  Store.create({ userId: OWNER, ebayUserId: name, name, auth: { refreshTokenEnc: encrypt("rt"), scopes: USER_SCOPES }, settings: structuredClone(DEFAULT_SETTINGS), ...o }) as Promise<StoreDocument>;
const message = (store: StoreDocument, n: number, o: Record<string, unknown> = {}) =>
  Message.create({
    storeId: store._id, key: `M-${store.name}-${n}`, messageId: String(n), source: "my_messages", threadKey: threadKeyOf("bob", "256100000001"), direction: "in",
    sender: "bob", buyer: "bob", itemId: "256100000001", body: "Do you have a left headlight for my 2018 Camry?", bodyFetched: true, read: false, receivedAt: new Date(), ...o,
  });

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await User.create([OWNER, OTHER].map((id) => ({ _id: id, email: `${id}@x.test`, passwordHash: "-" })));
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(() => {
  globalThis.fetch = noOutside;
  assistDeps.create = realCreate;
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

function fakeEbay(user: string) {
  globalThis.fetch = (async (url: any) =>
    String(url).includes("/oauth2/token")
      ? new Response(JSON.stringify({ access_token: "at", expires_in: 7200, refresh_token: "rt" }))
      : new Response(`<?xml version="1.0"?><GetUserResponse><Ack>Success</Ack><User><UserID>${user}</UserID></User></GetUserResponse>`)) as typeof fetch;
}
const connect = async (user: string, query: string) => {
  const url = new URL((await call(`/ebay/connect-url${query}`)).json.url);
  fakeEbay(user);
  const r = await call(`/ebay/callback?code=abc&state=${url.searchParams.get("state")}`);
  globalThis.fetch = noOutside;
  return { url, r, store: (await Store.findOne({ userId: OWNER, ebayUserId: user }).lean()) as any };
};

test("connecting: from Customer Service it is a service account, from All stores a full one", async () => {
  const a = await connect("salvage_one", "?service=1");
  assert.equal(a.url.searchParams.get("prompt"), "login", "eBay asks which account, every time");
  assert.match(a.r.location, /\/service\?connected=salvage_one$/);
  assert.equal(a.store.purpose, "service");
  assert.equal(a.store.runner.enabled, false);
  assert.equal(a.store.settings.claude.monthlyBudgetUsd, 20);

  const b = await connect("prime", "");
  assert.equal(b.url.searchParams.get("prompt"), null);
  assert.match(b.r.location, /\/stores\/[0-9a-f]{24}\?connected=1$/);
  assert.equal(b.store.purpose, "full");
  assert.equal(b.store.settings.claude.monthlyBudgetUsd, DEFAULT_SETTINGS.claude.monthlyBudgetUsd);

  // connecting the full store from Customer Service only shows it there too
  const again = await connect("prime", "?service=1");
  assert.equal(again.store.purpose, "full");
  assert.equal(again.store.inService, true);
  assert.equal(again.store.settings.claude.monthlyBudgetUsd, DEFAULT_SETTINGS.claude.monthlyBudgetUsd);
  assert.equal(await Store.countDocuments({ userId: OWNER }), 2);
  await Store.deleteMany({});
});

test("cards: unread and to ship per account; other stores only when asked; nobody else's", async () => {
  const one = await makeStore("one", { purpose: "service" });
  const prime = await makeStore("prime");
  await makeStore("foreign", { userId: OTHER, purpose: "service" });
  await message(one, 1);
  await message(one, 2);
  await message(one, 3, { read: true });
  await message(one, 4, { direction: "out" });
  await message(prime, 5);
  const now = new Date();
  await Order.create([
    { storeId: one._id, orderId: "1", status: "awaiting_shipment", creationDate: now, lastModifiedDate: now },
    { storeId: one._id, orderId: "2", status: "shipped", creationDate: now, lastModifiedDate: now },
  ]);
  let r = (await call("/service")).json;
  assert.deepEqual(r.accounts.map((a: any) => [a.name, a.unread, a.toShip]), [["one", 2, 1]]);
  assert.equal(r.unread, 2);
  assert.deepEqual(r.others.map((o: any) => o.name), ["prime"]);
  assert.equal((await call(`/service/${prime._id}`, "PATCH", { shown: true })).status, 200);
  r = (await call("/service")).json;
  assert.deepEqual(r.accounts.map((a: any) => [a.name, a.unread, a.serviceOnly]), [["one", 2, true], ["prime", 1, false]]);
  assert.equal((await call(`/service/${prime._id}`, "PATCH", { shown: false }, OTHER)).status, 404);
});

test("sync: only what customer service needs, and messages less often", async () => {
  const one = (await Store.findOne({ name: "one" })) as StoreDocument;
  const prime = (await Store.findOne({ name: "prime" })) as StoreDocument;
  assert.deepEqual(syncableModules(one).map((m) => m.module.key).sort(), ["catalog", "inventory", "messages", "orders", "returns"]);
  assert.ok(syncableModules(prime).some((m) => m.module.key === "finances"));

  let runs = 0;
  const messages: any = { key: "messages", label: "Messages", ready: true, sync: async () => (runs++, {}) };
  const go = (store: StoreDocument, opts = {}) => runAccountSync(store, undefined, {} as any, [messages], opts);
  await go(one);
  await go(one);
  assert.equal(runs, 1, "not again within 30 minutes");
  await go(one, { alert: true });
  assert.equal(runs, 2, "eBay said there is a new one");
  const ago = (min: number) => mongoose.connection.collection("syncstates").updateOne({ storeId: one._id, module: "messages" }, { $set: { lastSuccessAt: new Date(Date.now() - min * 60_000) } });
  await ago(31);
  await go(one);
  assert.equal(runs, 3);
  await MessageNotify.create({ storeId: one._id, pushEnabledAt: new Date(), pushError: "" });
  await ago(31);
  await go(one);
  assert.equal(runs, 3, "alerts are on: an hour");
  await ago(61);
  await go(one);
  assert.equal(runs, 4);
  await go(prime);
  await go(prime);
  assert.equal(runs, 6, "a full store: every time, as before");
});

test("listings: a service account's stock fills the listing pages; the optimizer's data of a full store is untouched", async () => {
  const item = (id: string) =>
    `<Item><ItemID>${id}</ItemID><Title>Part ${id}</Title><Quantity>2</Quantity><QuantityAvailable>2</QuantityAvailable><SellingStatus><CurrentPrice currencyID="USD">19.99</CurrentPrice><QuantitySold>0</QuantitySold></SellingStatus><ListingType>FixedPriceItem</ListingType></Item>`;
  let ids = ["11", "12"];
  const ebay = () =>
    fakeTrading({
      GetMyeBaySelling: (xml) => {
        const pages = `<PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages><TotalNumberOfEntries>${ids.length}</TotalNumberOfEntries></PaginationResult>`;
        return xml.includes("<ActiveList>") ? `<ActiveList><ItemArray>${ids.map(item).join("")}</ItemArray>${pages}</ActiveList>` : "";
      },
    });
  const one = (await Store.findOne({ name: "one" })) as StoreDocument;
  const prime = (await Store.findOne({ name: "prime" })) as StoreDocument;
  const read = async (s: StoreDocument) => {
    const [r] = await runAccountSync(s, ["inventory"], { trading: ebay() } as any, [inventory], { force: true });
    assert.equal(r.ok, true, r.summary);
  };
  await read(one);
  await read(prime);
  assert.deepEqual((await Listing.find({ storeId: one._id }).sort({ itemId: 1 }).lean()).map((l) => [l.itemId, l.title, l.price, l.active]), [["11", "Part 11", 19.99, true], ["12", "Part 12", 19.99, true]]);
  assert.equal(await Listing.countDocuments({ storeId: prime._id }), 0);
  await Listing.updateOne({ storeId: one._id, itemId: "11" }, { $set: { cost: 5 } });
  ids = ["11"];
  await new Promise((r) => setTimeout(r, 5));
  await read(one);
  const first = await Listing.findOne({ storeId: one._id, itemId: "11" }).lean();
  assert.deepEqual([first!.cost, first!.active], [5, true], "the cost typed in stays");
});

const usage = { input_tokens: 1000, output_tokens: 100 };
test("assistant: searches all stores and vendors, answers the team, counts the cost, sends nothing", async () => {
  const one = (await Store.findOne({ name: "one" })) as StoreDocument;
  const prime = (await Store.findOne({ name: "prime" })) as StoreDocument;
  const foreign = (await Store.findOne({ name: "foreign" })) as StoreDocument;
  for (const [s, id] of [[prime, "901"], [foreign, "902"]] as const)
    await ListingPart.create({ userId: s.userId, storeId: s._id, itemId: id, title: "Left Headlight Toyota Camry", status: "active", quantity: 1, price: 120, partNumbers: ["8115006C20"], detailsAt: new Date() });
  const vendor = await Vendor.create({ userId: OWNER, name: "Yard" });
  await VendorItem.create({ userId: OWNER, vendorId: vendor._id, key: "pn:1", partNumber: "81150-06C20", partNumbers: ["8115006C20"], title: "Headlamp", quantity: 2 });

  const requests: any[] = [];
  const first = [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "tool_use", id: "t1", name: "search_stock", input: { query: "81150-06C20" } },
    { type: "tool_use", id: "t2", name: "search_stock", input: { query: "" } },
  ];
  assistDeps.create = async (r) => {
    requests.push(structuredClone(r));
    return requests.length === 1 ? { stop_reason: "tool_use", content: first, usage } : { stop_reason: "end_turn", content: [{ type: "text", text: "Yes: prime has one for $120." }], usage };
  };
  const url = `/stores/${one._id}/messages/threads/${threadIdOf(threadKeyOf("bob", "256100000001"))}/assist`;
  const before = await Message.countDocuments({});
  const r = await call(url, "POST", { question: "Do we have it?", history: [{ from: "team", text: "Summarize" }, { from: "assistant", text: "Bob wants a headlight." }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.text, "Yes: prime has one for $120.");
  assert.equal(await Message.countDocuments({}), before);

  const [a, b] = requests;
  assert.deepEqual(a.messages.map((m: any) => m.role), ["user", "assistant", "user"]);
  assert.match(a.messages[0].content[0].text, /left headlight for my 2018 Camry/);
  assert.deepEqual(b.messages[3].content, first, "Claude's turn goes back unchanged");
  const [found, bad] = b.messages[4].content;
  assert.equal(found.tool_use_id, "t1");
  const stock = JSON.parse(found.content);
  assert.deepEqual(stock.our_listings.map((l: any) => [l.store, l.item_number, l.quantity]), [["prime", "901", 1]], "every store of ours, nobody else's");
  assert.equal(stock.vendors[0].part_number, "81150-06C20");
  assert.equal(bad.is_error, true);
  assert.equal((await Usage.findOne({ storeId: one._id }).lean())!.calls, 1);
  assert.ok((await Usage.findOne({ storeId: one._id }).lean())!.usd > 0);
});

test("assistant: stops searching at some point, says why it failed, and respects the budget", async () => {
  const one = (await Store.findOne({ name: "one" })) as StoreDocument;
  const url = `/stores/${one._id}/messages/threads/${threadIdOf(threadKeyOf("bob", "256100000001"))}/assist`;
  let n = 0;
  assistDeps.create = async (r) => {
    n++;
    return r.tool_choice.type === "none"
      ? { stop_reason: "end_turn", content: [{ type: "text", text: "Nothing found." }], usage }
      : { stop_reason: "tool_use", content: [{ type: "tool_use", id: `t${n}`, name: "parts_for_vehicle", input: { make: "Toyota" } }], usage };
  };
  assert.equal((await call(url, "POST", { question: "Any Toyota part?" })).json.text, "Nothing found.");
  assert.equal(n, 6);
  const usd = async () => (await Usage.findOne({ storeId: one._id }).lean())!.usd;
  const spent = await usd();
  assistDeps.create = async () => ({ stop_reason: "refusal", content: [], usage });
  const no = await call(url, "POST", { question: "Something" });
  assert.equal(no.status, 422);
  assert.match(no.json.error, /declined/);
  assert.ok((await usd()) > spent, "what it cost is counted anyway");
  assert.equal((await call(url, "POST", { question: "" })).status, 400);
  assert.equal((await call(url, "POST", { question: "Mine?" }, OTHER)).status, 404);
  await Usage.updateOne({ storeId: one._id }, { $set: { usd: 1000 } });
  assert.equal((await call(url, "POST", { question: "Again?" })).status, 402);
});
