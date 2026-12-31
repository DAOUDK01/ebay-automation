/** Who may sign up, sign in and connect an eBay account, and that deleting a store leaves nothing behind. */
process.env.JWT_SECRET = "test-secret";
process.env.ALLOW_REGISTRATION = "false";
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
import { MAX_PER_ADDRESS, MAX_PER_EMAIL, clearAttempts, registerAttempt } from "../src/lib/loginLimit";
import { AUTH_COOKIE, signSession } from "../src/middleware/auth";
import { Store } from "../src/models/Store";
import { User } from "../src/models/User";
import { storeModels } from "../src/services/storeData";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
const realFetch = globalThis.fetch;
const ALICE = String(new mongoose.Types.ObjectId());
const MALLORY = String(new mongoose.Types.ObjectId());
const cookieOf = (uid: string) => `${AUTH_COOKIE}=${signSession(uid)}`;
const stateOf = (uid: string) => jwt.sign({ uid }, "test-secret", { expiresIn: "20m" });
const post = (path: string, body: unknown, cookie = "") =>
  realFetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) });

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

/** eBay accepts any code; returns how often a code was exchanged */
function fakeEbay(user: string) {
  const calls = { token: 0 };
  globalThis.fetch = (async (url: any) => {
    if (String(url).includes("/oauth2/token")) {
      calls.token++;
      return new Response(JSON.stringify({ access_token: "at", expires_in: 7200, refresh_token: "rt" }));
    }
    return new Response(`<?xml version="1.0"?><GetUserResponse><Ack>Success</Ack><User><UserID>${user}</UserID></User></GetUserResponse>`);
  }) as typeof fetch;
  return calls;
}

test("sign-up: first account only, unless ALLOW_REGISTRATION=true", async () => {
  const open = async () => (await (await realFetch(`${base}/auth/registration`)).json()).open;
  assert.equal(await open(), true);
  assert.equal((await post("/auth/register", { email: "owner@x.test", password: "password-123" })).status, 201);
  assert.equal(await open(), false);
  assert.equal((await post("/auth/register", { email: "stranger@x.test", password: "password-123" })).status, 403);
  assert.equal(await User.countDocuments({}), 1);
  process.env.ALLOW_REGISTRATION = "true";
  assert.equal((await post("/auth/register", { email: "staff@x.test", password: "password-123" })).status, 201);
  process.env.ALLOW_REGISTRATION = "false";
});

test("sign-in: repeated wrong passwords are blocked, even in parallel; other accounts still work", async () => {
  const guesses = await Promise.all(
    Array.from({ length: MAX_PER_ADDRESS + 3 }, () => post("/auth/login", { email: "Owner@x.test", password: "wrong" })),
  );
  assert.equal(guesses.filter((r) => r.status === 401).length, MAX_PER_ADDRESS);
  assert.equal(guesses.filter((r) => r.status === 429).length, 3);
  assert.equal((await post("/auth/login", { email: "owner@x.test", password: "password-123" })).status, 429);
  assert.equal((await post("/auth/login", { email: "staff@x.test", password: "password-123" })).status, 200);
});

test("login limit: expires, clears on success, and caps one email across addresses", () => {
  const t = Date.now();
  for (let i = 0; i < MAX_PER_ADDRESS; i++) assert.equal(registerAttempt("a", "1", t), 0);
  assert.ok(registerAttempt("a", "1", t) > 0);
  assert.equal(registerAttempt("a", "1", t + 15 * 60_000), 0, "allowed again after the window");
  clearAttempts("a", "1");
  for (let i = 0; i < MAX_PER_EMAIL; i++) assert.equal(registerAttempt("a", `ip${i}`, t), 0);
  assert.ok(registerAttempt("a", "new-ip", t) > 0);
});

test("eBay callback: someone else's link never connects the account", async () => {
  await User.create([ALICE, MALLORY].map((id) => ({ _id: id, email: `${id}@x.test`, passwordHash: "-" })));
  const ebay = fakeEbay("alice_parts");
  const r = await realFetch(`${base}/ebay/callback?code=abc&state=${stateOf(MALLORY)}`, { redirect: "manual", headers: { cookie: cookieOf(ALICE) } });
  assert.match(decodeURIComponent(r.headers.get("location")!), /ebayError=.*different user/);
  assert.equal(ebay.token, 0, "the code was not used");
  assert.equal(await Store.countDocuments({}), 0);
});

test("eBay callback without the website's cookie: the website finishes it, only for the user who started it", async () => {
  const ebay = fakeEbay("alice_parts");
  const r = await realFetch(`${base}/ebay/callback?code=a%2Bb%231&state=${stateOf(ALICE)}`, { redirect: "manual" });
  const to = new URL(r.headers.get("location")!);
  const body = { code: to.searchParams.get("ebayCode"), state: to.searchParams.get("ebayState") };
  assert.equal(body.code, "a+b#1");
  assert.equal(ebay.token, 0);
  assert.equal((await post("/ebay/exchange", body, cookieOf(MALLORY))).status, 403);
  assert.equal((await post("/ebay/exchange", { ...body, state: "junk" }, cookieOf(ALICE))).status, 400);
  const pasted = { redirectUrl: `https://x.test/cb?code=abc&state=${stateOf(MALLORY)}` };
  assert.equal((await post("/ebay/exchange", pasted, cookieOf(ALICE))).status, 403);
  assert.equal(ebay.token, 0);
  assert.equal((await post("/ebay/exchange", body, cookieOf(ALICE))).status, 200);
  assert.equal(await Store.countDocuments({ userId: ALICE }), 1);
});

test("an eBay connection link is not a session", async () => {
  const r = await realFetch(`${base}/stores`, { headers: { Authorization: `Bearer ${stateOf(ALICE)}` } });
  assert.equal(r.status, 401);
});

test("deleting a store removes its data from every collection, and nobody else's", async () => {
  const make = (name: string) => Store.create({ userId: ALICE, ebayUserId: name, name, auth: { refreshTokenEnc: encrypt("rt") } });
  const [gone, kept] = [await make("gone"), await make("kept")];
  const models = storeModels();
  for (const name of ["Order", "BuyerMessage", "PostOrderCase", "FinTransaction", "Feedback", "MessageNotify", "SyncState", "Usage", "Listing"]) {
    assert.ok(models.some((m) => m.modelName === name), name);
  }
  // written directly: only storeId matters here. The other required/unique fields get a distinct value.
  for (const m of models) {
    const filler = Object.fromEntries(m.schema.indexes().flatMap(([f]) => Object.keys(f)).filter((k) => k !== "storeId" && !k.includes(".")).map((k) => [k, `${k}-1`]));
    await m.collection.insertMany([gone, kept].map((s) => ({ ...filler, storeId: s._id })));
  }
  const r = await realFetch(`${base}/stores/${gone._id}`, { method: "DELETE", headers: { cookie: cookieOf(ALICE) } });
  assert.equal(r.status, 200);
  for (const m of models) {
    assert.equal(await m.collection.countDocuments({ storeId: gone._id }), 0, m.modelName);
    assert.equal(await m.collection.countDocuments({ storeId: kept._id }), 1, m.modelName);
  }
  assert.equal(await Store.exists({ _id: gone._id }), null);
  assert.ok(await Store.exists({ _id: kept._id }));
});
