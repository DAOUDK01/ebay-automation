/** A connection eBay refuses: recognised, recorded on the store, shown as "Reconnect eBay", cleared by reconnecting. */
process.env.JWT_SECRET = "test-secret";
process.env.ALLOW_REGISTRATION = "true";
process.env.ENCRYPTION_KEY = "test-key";
process.env.EBAY_CLIENT_ID = "APP-1";
process.env.EBAY_CLIENT_SECRET = "CERT-1";
process.env.EBAY_RUNAME = "RU-1";

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import { ConnectionRejected, USER_SCOPES, userAccessToken } from "../src/lib/ebay/auth";
import { clientsFor } from "../src/lib/ebay/sell";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { defaultDeps } from "../src/services/pipeline";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
const realFetch = globalThis.fetch;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

const INVALID_GRANT = { error: "invalid_grant", error_description: "the provided authorization refresh token is invalid or was issued to another client" };

/** Stub eBay: the token endpoint answers `token(body)`; every other eBay call is counted. Our own API passes through. */
function fakeEbay(token: (form: URLSearchParams) => { status: number; body: unknown }, tradingUser = "seller_one") {
  const calls = { token: 0, api: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(url, init);
    if (u.includes("/identity/v1/oauth2/token")) {
      calls.token++;
      const r = token(new URLSearchParams(String(init?.body ?? "")));
      return new Response(JSON.stringify(r.body), { status: r.status });
    }
    calls.api++;
    if (u.includes("/ws/api.dll")) {
      const name = init?.headers?.["X-EBAY-API-CALL-NAME"] ?? "X";
      const user = name === "GetUser" ? `<User><UserID>${tradingUser}</UserID></User>` : "";
      return new Response(`<?xml version="1.0"?><${name}Response><Ack>Success</Ack>${user}</${name}Response>`, { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  return calls;
}

let n = 0;
const makeStore = (over: Record<string, unknown> = {}) =>
  Store.create({
    userId: new mongoose.Types.ObjectId(),
    ebayUserId: `seller_${++n}`,
    name: `seller_${n}`,
    auth: { refreshTokenEnc: encrypt(`rt-${n}`), scopes: USER_SCOPES },
    settings: structuredClone(DEFAULT_SETTINGS),
    ...over,
  }) as Promise<StoreDocument>;

test("invalid_grant / invalid_scope mean 'reconnect'; wrong app keys (invalid_client) keep eBay's own message", async () => {
  fakeEbay(() => ({ status: 400, body: INVALID_GRANT }));
  await assert.rejects(userAccessToken("k-grant", "rt", USER_SCOPES), (e: any) => e instanceof ConnectionRejected && /reconnect it/.test(e.message));

  fakeEbay(() => ({ status: 400, body: { error: "invalid_scope", error_description: "The requested scope is invalid" } }));
  await assert.rejects(userAccessToken("k-scope", "rt", USER_SCOPES), (e: any) => e instanceof ConnectionRejected);

  fakeEbay(() => ({ status: 401, body: { error: "invalid_client", error_description: "client authentication failed" } }));
  await assert.rejects(
    userAccessToken("k-client", "rt", USER_SCOPES),
    (e: any) => !(e instanceof ConnectionRejected) && /invalid_client/.test(e.message) && !/reconnect/.test(e.message),
  );
});

test("a refused connection fails at once (not a 'network error', not retried), never calls eBay, and marks the store", async () => {
  const store = await makeStore();
  const calls = fakeEbay(() => ({ status: 400, body: INVALID_GRANT }));
  await assert.rejects(clientsFor(store).sell.get("/sell/fulfillment/v1/order"), (e: any) => {
    assert.doesNotMatch(e.message, /network error/);
    assert.match(e.message, /rejected this account's connection/);
    return true;
  });
  assert.equal(calls.token, 1, "asked eBay for a token once, no retries");
  assert.equal(calls.api, 0, "the API call itself was never sent");
  const saved = await Store.findById(store._id).lean();
  assert.ok(saved?.auth.rejectedAt, "store marked");
  assert.match(saved!.auth.rejectedError!, /invalid_grant/);

  // the optimizer's client (Trading) marks it the same way - and the first time seen is kept
  const first = saved!.auth.rejectedAt!.getTime();
  await assert.rejects(defaultDeps(store).trading.getItem("123"), /rejected this account's connection/);
  assert.equal((await Store.findById(store._id).lean())!.auth.rejectedAt!.getTime(), first);
});

test("a job still holding the old token can't flag a store that was reconnected meanwhile", async () => {
  const store = await makeStore();
  const stale = await Store.findById(store._id); // loaded by a job before the reconnect
  await Store.updateOne({ _id: store._id }, { $set: { "auth.refreshTokenEnc": encrypt("rt-new") } }); // reconnected
  fakeEbay(() => ({ status: 400, body: INVALID_GRANT }));
  await assert.rejects(clientsFor(stale as StoreDocument).postOrder.get("/post-order/v2/return/search"));
  assert.equal((await Store.findById(store._id).lean())!.auth.rejectedAt ?? null, null);
});

test("a token that works again clears the mark", async () => {
  const store = await makeStore({ auth: { refreshTokenEnc: encrypt("rt-ok"), scopes: USER_SCOPES, rejectedAt: new Date(), rejectedError: "x" } });
  fakeEbay(() => ({ status: 200, body: { access_token: "at", expires_in: 7200 } }));
  await clientsFor(store).sell.get("/sell/fulfillment/v1/order");
  assert.equal((await Store.findById(store._id).lean())!.auth.rejectedAt ?? null, null);
});

test("the store API shows it; reconnecting clears it and the optimizer's error, and keeps settings", async () => {
  const reg = await realFetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `c${Date.now()}@x.test`, password: "password-123", name: "U" }),
  });
  const cookie = reg.headers.get("set-cookie")!.split(";")[0];
  const me = await (await realFetch(`${base}/auth/me`, { headers: { cookie } })).json();
  const userId = me.user.id ?? me.user._id;
  const settings = { ...structuredClone(DEFAULT_SETTINGS), mode: "auto" };
  const store = await makeStore({
    userId,
    ebayUserId: "liberty_parts",
    settings,
    runner: { enabled: true, lastError: "eBay rejected this account's connection - reconnect it (Reconnect eBay on the store page). x" },
    auth: { refreshTokenEnc: encrypt("rt-old"), scopes: USER_SCOPES, rejectedAt: new Date("2026-11-24T10:00:00Z"), rejectedError: "invalid_grant" },
  });

  const detail = await (await realFetch(`${base}/stores/${store._id}`, { headers: { cookie } })).json();
  assert.equal(detail.store.connectionRejectedAt, "2026-11-24T10:00:00.000Z");
  const list = await (await realFetch(`${base}/stores`, { headers: { cookie } })).json();
  assert.equal(list.stores.find((s: any) => s.id === String(store._id)).connectionRejectedAt, "2026-11-24T10:00:00.000Z");

  // eBay sends the browser back with a code; same eBay account -> the same store is updated
  fakeEbay(
    (form) =>
      form.get("grant_type") === "authorization_code"
        ? { status: 200, body: { access_token: "at-new", expires_in: 7200, refresh_token: "rt-new", refresh_token_expires_in: 47304000 } }
        : { status: 400, body: INVALID_GRANT },
    "liberty_parts",
  );
  const state = jwt.sign({ uid: userId }, "test-secret", { expiresIn: "20m" });
  const res = await realFetch(`${base}/ebay/callback?code=abc&state=${state}`, { redirect: "manual", headers: { cookie } });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location")!, new RegExp(`/stores/${store._id}\\?connected=1`));

  const saved = await Store.findById(store._id).lean();
  assert.equal(saved!.auth.rejectedAt ?? null, null);
  assert.equal(saved!.auth.rejectedError ?? null, null);
  assert.equal(saved!.runner.lastError, "");
  assert.equal(saved!.runner.enabled, true);
  assert.equal((saved!.settings as any).mode, "auto", "settings kept");
  assert.equal(await Store.countDocuments({ userId }), 1, "no second store");
  const after = await (await realFetch(`${base}/stores/${store._id}`, { headers: { cookie } })).json();
  assert.equal(after.store.connectionRejectedAt, null);
});
