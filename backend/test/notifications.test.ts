/** Instant messages: subscribe request, signature check, webhook, throttled trigger, status API. */
process.env.JWT_SECRET = "test-secret";
process.env.ALLOW_REGISTRATION = "true";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { encrypt } from "../src/lib/crypto";
import { LEGACY_SCOPES, USER_SCOPES } from "../src/lib/ebay/auth";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import {
  buildSubscribeXml,
  checkIfDue,
  checkSubscription,
  ensureSubscribed,
  expectedSignature,
  logDropped,
  makeTrigger,
  MessageNotify,
  notificationUrl,
  parseNotification,
  subscribe,
  verifyNotification,
} from "../src/modules/messages/notifications";
import { deps } from "../src/modules/messages/router";
import { notificationDeps } from "../src/routes/ebay";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

const SELLER = "MotorSupply_Co";
const KEYS = { devId: "DEV-1", appId: "APP-1", certId: "CERT-1" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const makeStore = (userId = new mongoose.Types.ObjectId(), ebayUserId = SELLER) =>
  Store.create({
    userId,
    ebayUserId,
    name: ebayUserId,
    auth: { refreshTokenEnc: encrypt("rt"), scopes: USER_SCOPES },
    settings: structuredClone(DEFAULT_SETTINGS),
  }) as Promise<StoreDocument>;

/** What eBay POSTs (trimmed): SOAP envelope, signature in the header, event + recipient in the body. */
const envelope = (o: { event?: string; recipient?: string; timestamp?: string; signature?: string }) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
 <soapenv:Header>
  <ebl:RequesterCredentials soapenv:mustUnderstand="0" xmlns:ebl="urn:ebay:apis:eBLBaseComponents">
   <ebl:NotificationSignature xmlns:ebl="urn:ebay:apis:eBLBaseComponents">${o.signature ?? ""}</ebl:NotificationSignature>
  </ebl:RequesterCredentials>
 </soapenv:Header>
 <soapenv:Body>
  <GetMyMessagesResponse xmlns="urn:ebay:apis:eBLBaseComponents">
   <Timestamp>${o.timestamp ?? new Date().toISOString()}</Timestamp>
   <Ack>Success</Ack>
   <NotificationEventName>${o.event ?? "MyMessagesM2MMessage"}</NotificationEventName>
   <RecipientUserID>${o.recipient ?? SELLER}</RecipientUserID>
   <Messages><Message><Sender>buyer_bob</Sender><RecipientUserID>someone_else</RecipientUserID><Text>&lt;div&gt;hi&lt;/div&gt;</Text></Message></Messages>
  </GetMyMessagesResponse>
 </soapenv:Body>
</soapenv:Envelope>`;

/** appUrl: the keyset's main notification URL that GetNotificationPreferences reports ("" = none) */
function fakeTrading(fail?: string, appUrl = "https://other-app.example.com/hook") {
  const calls: { name: string; xml: string }[] = [];
  return {
    calls,
    async call(name: string, xml: string) {
      calls.push({ name, xml });
      if (fail) throw new Error(fail);
      if (name === "GetNotificationPreferences") return { Ack: "Success", ApplicationDeliveryPreferences: appUrl ? { ApplicationURL: appUrl } : {} };
      return { Ack: "Success" };
    },
    async getItem(): Promise<any> {
      throw new Error("no eBay in tests");
    },
  };
}

test("subscribe request: named delivery URL + both message events, never the app-wide URL", () => {
  const xml = buildSubscribeXml("https://app.example.com/api/ebay/notifications?a=1&b=2");
  assert.match(xml, /<ApplicationEnable>Enable<\/ApplicationEnable>/);
  assert.match(xml, /<DeliveryURLDetails><DeliveryURLName>listing_optimizer_messages<\/DeliveryURLName><DeliveryURL>https:\/\/app\.example\.com\/api\/ebay\/notifications\?a=1&amp;b=2<\/DeliveryURL><Status>Enable<\/Status><\/DeliveryURLDetails>/);
  assert.match(xml, /<\/ApplicationDeliveryPreferences><DeliveryURLName>listing_optimizer_messages<\/DeliveryURLName>/, "points this user at our URL");
  assert.match(xml, /<EventType>AskSellerQuestion<\/EventType><EventEnable>Enable<\/EventEnable>/);
  assert.match(xml, /<EventType>MyMessagesM2MMessage<\/EventType><EventEnable>Enable<\/EventEnable>/);
  assert.doesNotMatch(xml, /ApplicationURL/, "the keyset's main URL belongs to the other app");

  const withMain = buildSubscribeXml("https://app.example.com/api/ebay/notifications", true);
  assert.match(withMain, /<ApplicationDeliveryPreferences><ApplicationURL>https:\/\/app\.example\.com\/api\/ebay\/notifications<\/ApplicationURL>/);
});

test("notification parsing + signature: valid, wrong, stale, missing, unverified", () => {
  const timestamp = "2026-11-20T10:00:00.000Z";
  const now = Date.parse(timestamp) + 30_000;
  const signature = expectedSignature(timestamp, KEYS.devId, KEYS.appId, KEYS.certId);
  const n = parseNotification(envelope({ timestamp, signature, event: "AskSellerQuestion" }));
  assert.deepEqual(n, { event: "AskSellerQuestion", recipient: SELLER, timestamp, signature });

  assert.equal(verifyNotification(n, KEYS, now), "valid");
  assert.equal(verifyNotification({ ...n, signature: "forged==" }, KEYS, now), "invalid");
  assert.equal(verifyNotification(n, KEYS, now + 60 * 60_000), "invalid", "replayed an hour later");
  assert.equal(verifyNotification({ ...n, signature: "" }, KEYS, now), "invalid");
  assert.equal(verifyNotification({ ...n, signature: "forged==" }, { ...KEYS, devId: "" }, now), "unverified", "no Dev ID: can't check");
  assert.deepEqual(parseNotification("not xml"), { event: "", recipient: "", timestamp: "", signature: "" });
});

test("trigger: a burst of notifications becomes one sync now + one follow-up", async () => {
  const runs: string[] = [];
  const fire = makeTrigger(async (id) => {
    runs.push(id);
    await sleep(20);
  }, 80);
  for (let i = 0; i < 5; i++) void fire("a");
  void fire("b");
  await sleep(10);
  assert.deepEqual(runs.sort(), ["a", "b"], "first one runs at once, per account");
  await sleep(150);
  assert.deepEqual(runs.filter((x) => x === "a").length, 2, "the rest were folded into one follow-up");
  await sleep(150);
  assert.equal(runs.filter((x) => x === "a").length, 2, "nothing more after that");

  // a failing sync doesn't break later triggers
  let n = 0;
  const flaky = makeTrigger(async () => {
    n++;
    throw new Error("eBay down");
  }, 0);
  await flaky("x");
  await flaky("x");
  assert.equal(n, 2);
});

test("subscribe: keyset without a main URL gets ours (eBay error 21546 otherwise)", async () => {
  const store = await makeStore(undefined, "no_main_url_seller");
  const t = fakeTrading(undefined, "");
  assert.equal((await subscribe(store._id, t, "https://app.example.com/api/ebay/notifications")).ok, true);
  assert.match(t.calls[1].xml, /<ApplicationURL>https:\/\/app\.example\.com\/api\/ebay\/notifications<\/ApplicationURL>/);
  assert.match(t.calls[1].xml, /<DeliveryURLName>listing_optimizer_messages<\/DeliveryURLName><\/ApplicationDeliveryPreferences>|<\/ApplicationDeliveryPreferences><DeliveryURLName>/);
});

test("subscribe: settings unreadable + eBay error 21546 -> retried once with our main URL", async () => {
  const store = await makeStore(undefined, "unreadable_prefs_seller");
  const calls: { name: string; xml: string }[] = [];
  const t = {
    async call(name: string, xml: string) {
      calls.push({ name, xml });
      if (name === "GetNotificationPreferences") throw new Error("GetNotificationPreferences failed: [12345] no preferences");
      if (!/<ApplicationURL>/.test(xml)) throw new Error("SetNotificationPreferences failed: [21546] Preference DeliveryURL is required, please provide it in your request.");
      return { Ack: "Success" };
    },
  };
  assert.equal((await subscribe(store._id, t, "https://app.example.com/api/ebay/notifications")).ok, true);
  assert.deepEqual(calls.map((c) => c.name), ["GetNotificationPreferences", "SetNotificationPreferences", "SetNotificationPreferences"]);
  assert.doesNotMatch(calls[1].xml, /ApplicationURL/, "first try leaves the main URL alone");
  assert.match(calls[2].xml, /<ApplicationURL>https:\/\/app\.example\.com\/api\/ebay\/notifications<\/ApplicationURL>/);
  assert.equal((await MessageNotify.findOne({ storeId: store._id }).lean())?.error, "");

  // any other eBay error is not retried
  const other: string[] = [];
  const t2 = { async call(name: string) { other.push(name); throw new Error("SetNotificationPreferences failed: [999] nope"); } };
  assert.equal((await subscribe(store._id, t2, "https://app.example.com/api/ebay/notifications")).ok, false);
  assert.deepEqual(other, ["GetNotificationPreferences", "SetNotificationPreferences"]);
});

test("subscribe / ensureSubscribed: https only, saves outcome, resubscribes on URL change, retries errors daily", async () => {
  const store = await makeStore(undefined, "sub_test_seller");

  const t0 = fakeTrading();
  const r0 = await subscribe(store._id, t0, "http://localhost:3100/api/ebay/notifications");
  assert.equal(r0.ok, false);
  assert.match(r0.error, /https/);
  assert.equal(t0.calls.length, 0, "eBay refuses http, so don't even ask");

  const t1 = fakeTrading();
  const url = "https://app.example.com/api/ebay/notifications";
  assert.equal((await subscribe(store._id, t1, url)).ok, true);
  assert.deepEqual(t1.calls.map((c) => c.name), ["GetNotificationPreferences", "SetNotificationPreferences"]);
  assert.doesNotMatch(t1.calls[1].xml, /ApplicationURL/, "keyset already has a main URL: leave it alone");
  let st = await MessageNotify.findOne({ storeId: store._id }).lean();
  assert.ok(st?.enabledAt);
  assert.equal(st?.error, "");
  assert.equal(st?.url, url);

  // the live address = FRONTEND_URL/api unless PUBLIC_API_URL is set
  const saved = { publicApiUrl: env.publicApiUrl, frontendUrl: env.frontendUrl };
  try {
    env.publicApiUrl = "";
    env.frontendUrl = "https://app.example.com/";
    const t2 = fakeTrading();
    assert.equal(await ensureSubscribed(store._id, t2), null, "already on this address");
    assert.equal(t2.calls.length, 0);

    env.publicApiUrl = "https://api.example.com";
    const t3 = fakeTrading();
    assert.equal((await ensureSubscribed(store._id, t3))?.ok, true, "address moved: subscribe again");
    st = await MessageNotify.findOne({ storeId: store._id }).lean();
    assert.equal(st?.url, "https://api.example.com/ebay/notifications");

    // eBay error is saved and only retried a day later
    env.publicApiUrl = "https://api2.example.com";
    const t4 = fakeTrading("Notification preferences not allowed");
    const r4 = await ensureSubscribed(store._id, t4);
    assert.equal(r4?.ok, false);
    st = await MessageNotify.findOne({ storeId: store._id }).lean();
    assert.match(st?.error ?? "", /not allowed/);
    const t5 = fakeTrading();
    assert.equal(await ensureSubscribed(store._id, t5), null, "not again right away");
    await MessageNotify.updateOne({ storeId: store._id }, { $set: { lastAttemptAt: new Date(Date.now() - 25 * 3600_000) } });
    assert.equal((await ensureSubscribed(store._id, t5))?.ok, true, "retried after a day");

    // a failure from before a restart is retried at once by the new process
    const t6 = fakeTrading("still failing");
    assert.equal((await subscribe(store._id, t6, notificationUrl())).ok, false);
    const t7 = fakeTrading();
    assert.equal(await ensureSubscribed(store._id, t7), null, "same process: wait a day");
    assert.equal((await ensureSubscribed(store._id, t7, Date.now() + 1000))?.ok, true, "new process: try again now");
  } finally {
    Object.assign(env, saved);
  }
});

test("webhook: answers 200 at once, syncs the matching account, ignores forged ones", async () => {
  const store = await makeStore();
  const other = await makeStore(undefined, "another_seller");
  const synced: string[] = [];
  const real = notificationDeps.syncNow;
  notificationDeps.syncNow = async (id: string) => {
    synced.push(id);
  };
  const saved = { ...env.ebay };
  const post = (body: string) => fetch(`${base}/ebay/notifications`, { method: "POST", headers: { "Content-Type": "text/xml; charset=utf-8" }, body });
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 50 && !ok(); i++) await sleep(20);
  };
  try {
    // no Dev ID configured: accepted as a hint (case-insensitive user id)
    env.ebay.devId = "";
    const r = await post(envelope({ recipient: SELLER.toLowerCase() }));
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "OK");
    await until(() => synced.length > 0);
    assert.deepEqual(synced, [String(store._id)], "only the account it was sent to");
    const st = await MessageNotify.findOne({ storeId: store._id }).lean();
    assert.equal(st?.notifications, 1);
    assert.equal(st?.lastEvent, "MyMessagesM2MMessage");
    assert.ok(st?.lastNotificationAt);
    assert.equal(await MessageNotify.countDocuments({ storeId: other._id }), 0);

    // Dev ID configured: a bad signature is ignored, a good one triggers a sync
    Object.assign(env.ebay, { devId: KEYS.devId, clientId: KEYS.appId, clientSecret: KEYS.certId });
    synced.length = 0;
    const forged = await post(envelope({ signature: "forged==" }));
    assert.equal(forged.status, 200, "still 200 so eBay doesn't retry it");
    await sleep(150);
    assert.deepEqual(synced, []);

    const timestamp = new Date().toISOString();
    await post(envelope({ timestamp, signature: expectedSignature(timestamp, KEYS.devId, KEYS.appId, KEYS.certId) }));
    await until(() => synced.length > 0);
    assert.deepEqual(synced, [String(store._id)]);

    // unknown account / garbage: fine, nothing happens
    synced.length = 0;
    Object.assign(env.ebay, { devId: "" });
    assert.equal((await post(envelope({ recipient: "nobody_here" }))).status, 200);
    assert.equal((await post("garbage")).status, 200);
    await sleep(150);
    assert.deepEqual(synced, []);
  } finally {
    notificationDeps.syncNow = real;
    Object.assign(env.ebay, saved);
  }
});

test("subscription check: only reads, hides another app's address, each part fails alone, once per day/restart", async () => {
  const url = "https://app.example.com/api/ebay/notifications";
  const names: string[] = [];
  const t = {
    async call(name: string, xml: string): Promise<any> {
      names.push(name);
      if (name === "GetNotificationsUsage") throw new Error("[1] usage not available");
      if (/>Application</.test(xml))
        return { ApplicationDeliveryPreferences: { ApplicationEnable: "Enable", ApplicationURL: "https://other.example.com/hook?key=secret", DeliveryURLDetails: { DeliveryURLName: "listing_optimizer_messages", DeliveryURL: url, Status: "Enable" } } };
      return { UserDeliveryPreferenceArray: { NotificationEnable: [{ EventType: "AskSellerQuestion", EventEnable: "Enable" }] } };
    },
  };
  const c: any = await checkSubscription(t, url);
  assert.deepEqual(c.app, { enabled: "Enable", mainUrl: "other: other.example.com", named: [{ name: "listing_optimizer_messages", url: "ours", status: "Enable" }] });
  assert.deepEqual(c.user, { deliveryName: "", events: [{ event: "AskSellerQuestion", enable: "Enable" }] });
  assert.match(c.usage.error, /usage not available/);
  assert.doesNotMatch(JSON.stringify(c), /secret/);
  assert.ok(names.every((n) => n.startsWith("Get")), "nothing on eBay is changed");

  const store = await makeStore(undefined, "check_seller");
  names.length = 0;
  const started = Date.now() - 1000;
  assert.ok(await checkIfDue(store._id, t, started));
  assert.equal(names.length, 3);
  assert.equal(await checkIfDue(store._id, t, started), null, "not again the same day");
  assert.equal(names.length, 3);
  assert.ok(await checkIfDue(store._id, t, Date.now() + 1000), "again after a restart");
  assert.ok((await MessageNotify.findOne({ storeId: store._id }).lean())?.check);
});

test("dropped alerts are logged, at most once a minute per reason", () => {
  const now = Date.now();
  assert.equal(logDropped("test reason", "", now), true);
  assert.equal(logDropped("test reason", "", now + 1000), false);
  assert.equal(logDropped("another test reason", "", now + 1000), true);
  assert.equal(logDropped("test reason", "", now + 61_000), true);
});

test("status API + turn on button", async () => {
  const reg = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `n${Date.now()}@x.test`, password: "password-123", name: "U" }),
  });
  const cookie = reg.headers.get("set-cookie")!.split(";")[0];
  const me = await (await fetch(`${base}/auth/me`, { headers: { cookie } })).json();
  const store = await makeStore(me.user.id ?? me.user._id, "status_seller");
  const writes: string[] = [];
  const fakeRest = (fail = ""): any => {
    const dest: any[] = [];
    return {
      get: async (p: string) => (p.endsWith("/destination") ? { destinations: dest } : p.includes("/topic/") ? { supportedPayloads: [{ deliveryProtocol: "HTTPS", schemaVersion: "1.0" }] } : {}),
      post: async (p: string, b: any) => {
        if (fail) throw new Error(fail);
        writes.push(p.split("/").pop()!);
        if (p.endsWith("/destination")) dest.push({ destinationId: "d1", ...b });
      },
      put: async () => null,
    };
  };
  const real = { ...deps };
  const rest = fakeRest();
  deps.sell = deps.app = () => rest;
  const saved = { publicApiUrl: env.publicApiUrl };
  const req = (p: string, method = "GET") => fetch(`${base}/stores/${store._id}/messages${p}`, { method, headers: { cookie } });
  try {
    env.publicApiUrl = "https://api.example.com";
    let s = await (await req("/notifications")).json();
    assert.equal(s.enabled, false);
    assert.equal(s.url, "https://api.example.com/ebay/message-events");
    assert.equal(s.needsReconnect, false);

    const on = await req("/notifications/enable", "POST");
    assert.equal(on.status, 200);
    assert.deepEqual(writes, ["destination", "subscription"]);
    s = await (await req("/notifications")).json();
    assert.equal(s.enabled, true);
    assert.equal(s.notifications, 0);

    // eBay refuses: the error is shown and the button reports it
    const broken = fakeRest("Invalid delivery URL");
    deps.sell = deps.app = () => broken;
    const bad = await req("/notifications/enable", "POST");
    assert.equal(bad.status, 502);
    assert.match((await bad.json()).error, /Invalid delivery URL/);
    s = await (await req("/notifications")).json();
    assert.equal(s.enabled, false);
    assert.match(s.error, /Invalid delivery URL/);

    // connected before the messaging permissions existed
    await Store.updateOne({ _id: store._id }, { $set: { "auth.scopes": LEGACY_SCOPES } });
    s = await (await req("/notifications")).json();
    assert.equal(s.needsReconnect, true);
    assert.equal((await req("/notifications/enable", "POST")).status, 409);
  } finally {
    Object.assign(deps, real);
    Object.assign(env, saved);
  }
});
