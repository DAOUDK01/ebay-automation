/** New-message alerts (Notification API): address check, setup, signature, webhook. */
process.env.JWT_SECRET = "test-secret";
process.env.ALLOW_REGISTRATION = "true";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { encrypt } from "../src/lib/crypto";
import { LEGACY_SCOPES, USER_SCOPES } from "../src/lib/ebay/auth";
import { EbayApiError } from "../src/lib/ebay/sell";
import { DEFAULT_SETTINGS, Store } from "../src/models/Store";
import { MessageNotify } from "../src/modules/messages/notifications";
import { ensurePush, publicKey, pushUrl, subscribePush, verificationToken, pushProblem } from "../src/modules/messages/push";
import { notificationDeps } from "../src/routes/ebay";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
const saved = { publicApiUrl: env.publicApiUrl, alertEmail: env.ebay.alertEmail };

before(async () => {
  env.publicApiUrl = "https://app.example.com/api";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(async () => {
  env.publicApiUrl = saved.publicApiUrl;
  env.ebay.alertEmail = saved.alertEmail;
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

const makeStore = (ebayUserId: string, scopes = USER_SCOPES) =>
  Store.create({ userId: new mongoose.Types.ObjectId(), ebayUserId, name: ebayUserId, auth: { refreshTokenEnc: encrypt("rt"), scopes }, settings: structuredClone(DEFAULT_SETTINGS) });

/** eBay's Notification API in memory; `writes` lists everything that would change something there. */
function fakeEbay(o: { destinations?: any[]; subscriptions?: any[]; needsConfig?: boolean; deny?: boolean } = {}) {
  const s = { destinations: o.destinations ?? [], subscriptions: o.subscriptions ?? [], writes: [] as string[], email: "" };
  const p = (path: string) => path.replace("/commerce/notification/v1", "");
  const err = (status: number, id: number, message: string) => new EbayApiError(`eBay API ${status}: ${message} [${id}]`, status, { errors: [{ errorId: id, message }] });
  const api: any = {
    async get(path: string) {
      if (p(path) === "/destination") return { destinations: s.destinations };
      if (p(path) === "/subscription") return { subscriptions: s.subscriptions };
      if (p(path) === "/topic/NEW_MESSAGE") return { supportedPayloads: [{ schemaVersion: "0.9", deprecated: true, deliveryProtocol: "HTTPS" }, { schemaVersion: "1.0", deprecated: false, deliveryProtocol: "HTTPS", format: ["JSON"] }] };
      throw new Error(`unexpected GET ${path}`);
    },
    async post(path: string, body: any) {
      s.writes.push(`POST ${p(path)}`);
      if (p(path) === "/destination") {
        if (o.needsConfig && !s.email) throw err(409, 195003, "Please provide configurations required for notifications");
        s.destinations.push({ destinationId: "d-ours", ...body });
      } else if (p(path) === "/subscription") {
        if (o.deny) throw err(403, 195011, "Not authorized for this topic.");
        s.subscriptions.push({ subscriptionId: "s-ours", ...body });
      } else if (p(path).endsWith("/enable")) s.subscriptions.forEach((x) => p(path).includes(x.subscriptionId) && (x.status = "ENABLED"));
      return null;
    },
    async put(path: string, body: any) {
      s.writes.push(`PUT ${p(path)}`);
      if (p(path) === "/config") s.email = body.alertEmail;
      else Object.assign(s.destinations.find((d) => p(path).endsWith(d.destinationId)), body);
      return null;
    },
  };
  return { api, s };
}

test("address check: eBay's challenge is answered with sha256(code + token + address)", async () => {
  assert.match(verificationToken(), /^[A-Za-z0-9_-]{32,80}$/);
  const r = await fetch(`${base}/ebay/message-events?challenge_code=abc123`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /application\/json/);
  const want = createHash("sha256").update(`abc123${verificationToken()}https://app.example.com/api/ebay/message-events`).digest("hex");
  assert.deepEqual(await r.json(), { challengeResponse: want });
  assert.equal((await fetch(`${base}/ebay/message-events`)).status, 400);
});

test("setup: creates ours once, leaves another app's alone, repairs a disabled one", async () => {
  const store = await makeStore("push_setup");
  const other = { destinationId: "d-other", status: "ENABLED", deliveryConfig: { endpoint: "https://other.example.com/x" } };
  const { api, s } = fakeEbay({ destinations: [other], subscriptions: [{ subscriptionId: "s-x", topicId: "BUYER_QUESTION", destinationId: "d-other", status: "ENABLED" }] });
  assert.deepEqual(await subscribePush(store._id, api, api), { ok: true, error: "" });
  assert.deepEqual(s.writes, ["POST /destination", "POST /subscription"]);
  assert.equal(s.destinations[1].deliveryConfig.endpoint, pushUrl());
  const { subscriptionId: _, ...sub } = s.subscriptions[1];
  assert.deepEqual(sub, { topicId: "NEW_MESSAGE", status: "ENABLED", destinationId: "d-ours", payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: "1.0" } });
  const st = await MessageNotify.findOne({ storeId: store._id }).lean();
  assert.ok(st?.pushEnabledAt);

  s.writes.length = 0;
  await subscribePush(store._id, api, api);
  assert.deepEqual(s.writes, [], "already right: nothing changes on eBay");
  assert.deepEqual((await MessageNotify.findOne({ storeId: store._id }).lean())?.pushEnabledAt, st?.pushEnabledAt);

  s.destinations[1].status = "MARKED_DOWN";
  s.subscriptions[1].status = "DISABLED";
  await subscribePush(store._id, api, api);
  assert.deepEqual(s.writes, ["PUT /destination/d-ours", "POST /subscription/s-ours/enable"]);
});

test("setup: failures are saved; alert email only when eBay has none; never takes over another app's alerts", async () => {
  const store = await makeStore("push_fail");
  const denied = fakeEbay({ deny: true });
  assert.match((await subscribePush(store._id, denied.api, denied.api)).error, /Not authorized for this topic/);
  assert.match((await MessageNotify.findOne({ storeId: store._id }).lean())?.pushError ?? "", /Not authorized/);

  env.ebay.alertEmail = "";
  const noMail = fakeEbay({ needsConfig: true });
  assert.match((await subscribePush(store._id, noMail.api, noMail.api)).error, /EBAY_ALERT_EMAIL/);
  env.ebay.alertEmail = "alerts@example.com";
  assert.equal((await subscribePush(store._id, noMail.api, noMail.api)).ok, true);
  assert.equal(noMail.s.email, "alerts@example.com");

  const taken = fakeEbay({ subscriptions: [{ subscriptionId: "s-x", topicId: "NEW_MESSAGE", destinationId: "d-other", status: "ENABLED" }] });
  assert.match((await subscribePush(store._id, taken.api, taken.api)).error, /Another app/);
  assert.deepEqual(taken.s.writes, ["POST /destination"]);
});

test("ensurePush: waits for the new permissions, then once a day / restart / address change", async () => {
  const { api, s } = fakeEbay();
  const old = await makeStore("push_old", LEGACY_SCOPES);
  assert.equal(await ensurePush(old, api, api), null);
  assert.equal(await MessageNotify.countDocuments({ storeId: old._id }), 0);

  const store = await makeStore("push_new");
  const started = Date.now() - 1000;
  assert.equal((await ensurePush(store, api, api, started))?.ok, true);
  assert.equal(await ensurePush(store, api, api, started), null);
  assert.ok(await ensurePush(store, api, api, Date.now() + 1000), "after a restart");
  await MessageNotify.updateOne({ storeId: store._id }, { $set: { pushCheckedAt: new Date(Date.now() - 25 * 3600_000) } });
  assert.ok(await ensurePush(store, api, api, 0), "a day later");
  assert.equal(s.subscriptions.length, 1);

  env.publicApiUrl = "http://localhost:3100/api";
  try {
    assert.equal(await ensurePush(store, api, api, Date.now() + 1000), null, "eBay only calls public https addresses");
  } finally {
    env.publicApiUrl = "https://app.example.com/api";
  }
});

const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PEM = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const sign = (body: unknown, kid = "key-1") =>
  Buffer.from(JSON.stringify({ alg: "ecdsa", kid, digest: "SHA1", signature: createSign("sha1").update(typeof body === "string" ? body : JSON.stringify(body)).sign(pair.privateKey, "base64") })).toString("base64");
const alert = (data: object) => ({
  metadata: { topic: "NEW_MESSAGE", schemaVersion: "1.0", deprecated: false },
  notification: { notificationId: "n-1", eventDate: "2026-12-18T10:00:00.000Z", publishDate: "2026-12-18T10:00:01.000Z", publishAttemptCount: 1, data: { messageId: "1", conversationType: "FROM_MEMBERS", messageBody: "Passt das? ä/é", senderUsername: "buyer", ...data } },
});

test("signature: eBay's one-line key works, forged/garbage fail, key reads are cached and capped", async () => {
  const body = alert({ recipientUsername: "x" });
  let reads = 0;
  // eBay returns the key with its markers on the same line as the data
  const app: any = { get: async () => (reads++, { key: PEM.replace(/\n/g, "") }) };
  const now = Date.now();
  const get = (kid: string) => publicKey(kid, app, now);
  const verifyPush = async (h: string, b: unknown, k: (kid: string) => Promise<any>) => !(await pushProblem(h, undefined, b, k));
  assert.equal(await verifyPush(sign(body), body, get), true);
  assert.equal(await verifyPush(sign(body), body, get), true);
  assert.equal(reads, 1);
  assert.equal(await verifyPush(sign(body), alert({ recipientUsername: "y" }), get), false, "changed after signing");
  for (const h of ["", "not base64 json", Buffer.from("null").toString("base64"), sign(body, "../config")]) assert.equal(await verifyPush(h, body, get), false);
  assert.equal(await verifyPush(sign(body, "gone"), body, async () => { throw new EbayApiError("x", 404, null); }), false);
  await assert.rejects(verifyPush(sign(body, "k"), body, async () => { throw new Error("eBay down"); }));
  // eBay escapes characters that JSON.stringify writes plainly: only the received bytes match then
  const raw = JSON.stringify(body).replace("ä", "\\u00e4").replace("ä/", "ä\\/");
  assert.notEqual(raw, JSON.stringify(JSON.parse(raw)));
  assert.equal(await pushProblem(sign(raw), Buffer.from(raw), JSON.parse(raw), get), "");
  const why = await pushProblem(sign(raw), Buffer.from(raw + " "), JSON.parse(raw), get);
  assert.match(why, /doesn't match \(sha1, \d+ bytes received, \d+ rebuilt, different\)/);
  assert.doesNotMatch(why, /Passt/);
  for (let i = 0; i < 9; i++) await publicKey(`made-up-${i}`, app, now);
  await assert.rejects(publicKey("made-up-10", app, now), /too many/);
});

test("signature: eBay's own published sample (event-notification-nodejs-sdk, test/test.json)", async () => {
  const header =
    "eyJhbGciOiJlY2RzYSIsImtpZCI6Ijk5MzYyNjFhLTdkN2ItNDYyMS1hMGYxLTk2Y2NiNDI4YWY0OSIsInNpZ25hdHVyZSI6Ik1FWUNJUUNmeGZJV3V4bVdjSUJRSjljNS9YN2lHREpxczJSQ0dzQkVhQWppbnlycmZBSWhBSVY2d0djVGlCdVY1S0pVaWYyaG9reXJMK1E5c3NIa2FkK214Mm5FRTI1dyIsImRpZ2VzdCI6IlNIQTEifQ==";
  const body = {
    metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION", schemaVersion: "1.0", deprecated: false },
    notification: {
      notificationId: "49feeaeb-4982-42d9-a377-9645b8479411_33f7e043-fed8-442b-9d44-791923bd9a6d",
      eventDate: "2021-03-19T20:43:59.462Z",
      publishDate: "2021-03-19T20:43:59.679Z",
      publishAttemptCount: 1,
      data: { username: "test_user", userId: "ma8vp1jySJC", eiasToken: "nY+sHZ2PrBmdj6wVnY+sEZ2PrA2dj6wJnY+gAZGEpwmdj6x9nY+seQ==" },
    },
  };
  const app: any = {
    get: async () => ({ key: "-----BEGIN PUBLIC KEY-----MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZhhxXKtR+TOvtDbgTPCkSof02qgBB7IsYOyf76ilExJ/upAa/vKIKheOoCyOpcLmi4t0b4uepb7LLjmMr90FUg==-----END PUBLIC KEY-----", algorithm: "ECDSA", digest: "SHA1" }),
  };
  const get = (kid: string) => publicKey(kid, app, Date.now() + 120_000);
  assert.equal(await pushProblem(header, undefined, body, get), "");
  body.notification.publishAttemptCount = 2;
  assert.match(await pushProblem(header, undefined, body, get), /doesn't match/);
});

test("webhook: a signed alert syncs the right account; forged, eBay's own and unreadable ones don't", async () => {
  await MessageNotify.deleteMany({});
  const store = await makeStore("Hook_Seller");
  const second = await makeStore("second_seller");
  await MessageNotify.create({ storeId: second._id, pushEnabledAt: new Date() });
  const synced: string[] = [];
  const real = { ...notificationDeps };
  notificationDeps.syncNow = async (id: string) => void synced.push(id);
  notificationDeps.publicKey = async () => ({ pem: PEM, digest: "sha1" });
  const post = (body: unknown, signature = sign(body)) =>
    fetch(`${base}/ebay/message-events`, { method: "POST", headers: { "Content-Type": "application/json", "X-EBAY-SIGNATURE": signature }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const settle = () => new Promise((r) => setTimeout(r, 150));
  try {
    assert.equal((await post(alert({ recipientUsername: "hook_seller" }))).status, 204);
    await settle();
    assert.deepEqual(synced, [String(store._id)]);
    assert.equal((await MessageNotify.findOne({ storeId: store._id }).lean())?.notifications, 1);

    // as eBay may really send it: escaped characters and spaces, signed as sent
    const raw = JSON.stringify(alert({ recipientUsername: "hook_seller" }), null, 1).replace("ä", "\\u00e4");
    assert.equal((await post(raw)).status, 204);

    await settle();
    synced.length = 0;
    assert.equal((await post(alert({ recipientUsername: "hook_seller" }), "forged")).status, 412);
    assert.equal((await post(alert({ recipientUsername: "hook_seller", conversationType: "FROM_EBAY" }))).status, 204);
    await settle();
    assert.deepEqual(synced, []);

    // eBay sent an account id instead of the username
    assert.equal((await post(alert({ recipientUsername: "immutable-id-1" }))).status, 204);
    await settle();
    assert.deepEqual(synced, [String(second._id)], "accounts with alerts on are checked");
    assert.equal((await MessageNotify.findOne({ storeId: second._id }).lean())?.notifications, 0, "not counted as delivered to it");

    notificationDeps.publicKey = async () => { throw new Error("eBay down"); };
    assert.equal((await post(alert({ recipientUsername: "hook_seller" }))).status, 503, "eBay should send it again");
  } finally {
    Object.assign(notificationDeps, real);
  }
});
