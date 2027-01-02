/** Logins for the team: who can sign in, what a WATI member may open, and whose name work is saved under. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "false";

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { Lead } from "../src/leads/models";
import { Store } from "../src/models/Store";
import { User } from "../src/models/User";
import { MODULES } from "../src/modules";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let owner = "";
let ownerId = "";
let sara = "";
let saraId = "";
let leadId = "";

const call = async (p: string, method = "GET", body?: unknown, as = owner) => {
  const res = await fetch(base + p, { method, redirect: "manual", headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* a file or a redirect */
  }
  return { status: res.status, json, text, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "", location: res.headers.get("location") ?? "" };
};
const signIn = (email: string, password: string) => call("/auth/login", "POST", { email, password }, "");

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await User.init();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  // the account as it is in production today: written without any of the new fields
  const made = await User.collection.insertOne({ email: "boss@x.test", name: "Boss", passwordHash: await bcrypt.hash("password-123", 4) } as any);
  ownerId = String(made.insertedId);
  leadId = String((await Lead.create({ userId: ownerId, waId: "971501112233", name: "Omar", status: "new" }))._id);
  await Store.create({ userId: ownerId, ebayUserId: "shop", name: "Shop", auth: { refreshTokenEnc: "x" } });
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("the old account keeps working: its session from before this version, its login and its data", async () => {
  const old = `eo_token=${jwt.sign({ sub: ownerId }, "test-secret", { expiresIn: "7d" })}`; // as the last version signed it
  assert.equal((await call("/auth/me", "GET", undefined, old)).json.user.role, "admin");
  const r = await signIn("boss@x.test", "password-123");
  assert.equal(r.status, 200);
  owner = r.cookie;
  assert.equal((await call("/stores")).json.stores.length, 1);
  assert.equal((await call("/leads")).json.leads.length, 1);
});

test("an admin adds a member, who signs in and works with the same data", async () => {
  await call("/leads/settings", "PUT", { team: ["Sara", "Ali"] });
  assert.deepEqual((await call("/users")).json.names, ["Sara", "Ali"]);
  const r = await call("/users", "POST", { name: "sara", email: "Sara@X.test", password: "sara-pass-1", role: "wati" });
  assert.equal(r.status, 201);
  saraId = r.json.user.id;
  assert.equal(r.json.user.name, "Sara", "written as the team writes it");
  assert.equal(r.text.includes("asswordHash"), false);
  assert.equal((await call("/users", "POST", { name: "Other", email: "sara@x.test", password: "sara-pass-1", role: "wati" })).status, 409, "email taken");
  assert.equal((await call("/users", "POST", { name: "sara", email: "s2@x.test", password: "sara-pass-1", role: "wati" })).status, 409, "name taken");
  assert.equal((await call("/users", "POST", { name: "X", email: "s3@x.test", password: "short", role: "wati" })).status, 400);
  assert.equal((await call("/users", "POST", { name: "X", email: "s3@x.test", password: "long-enough", role: "owner" })).status, 400);

  assert.equal((await signIn("sara@x.test", "wrong-pass")).status, 401);
  const s = await signIn("sara@x.test", "sara-pass-1");
  assert.deepEqual([s.status, s.json.user.role, s.json.user.name], [200, "wati", "Sara"]);
  sara = s.cookie;
  assert.equal((await call("/auth/me", "GET", undefined, sara)).json.user.id, saraId);
  assert.equal((await call("/leads", "GET", undefined, sara)).json.leads[0].id, leadId);
});

test("versions from before roles can't let a member in as an owner", async () => {
  const u: any = await User.findById(saraId).lean();
  assert.equal(await bcrypt.compare("sara-pass-1", u.passwordHash), false);
});

// ------------------------------------------------------------------ every route there is
/** "GET /leads/:id" for every route in the source, so a new one can't be forgotten */
function allRoutes(): string[] {
  const src = path.resolve(__dirname, "../src");
  const mounts: [string, string][] = [
    ["routes/listings.ts", "/stores/:id/listings"],
    ["master/routes.ts", "/master"],
    ["leads/routes.ts", "/leads"],
    ["customers/routes.ts", "/customers"],
    ["calls/routes.ts", "/calls"],
    ["quotes/routes.ts", "/quotes"],
    ["team/routes.ts", "/team"],
    ["dashboard/routes.ts", "/dashboard"],
    ["service/routes.ts", "/service"],
    ["routes/stores.ts", "/stores"],
    ["routes/users.ts", "/users"],
    ...MODULES.filter((m) => m.router).flatMap((m) => readdirSync(path.join(src, "modules", m.key)).map((f) => [`modules/${m.key}/${f}`, `/stores/:id/${m.key}`] as [string, string])),
  ];
  const out = ["GET /modules", "GET /ebay/connect-url", "POST /ebay/exchange"];
  const add = (code: string, at: string) => {
    for (const m of code.matchAll(/\b(?:r|router)\.(get|post|put|patch|delete)\(\s*"(\/[^"]*)"/g)) out.push(`${m[1].toUpperCase()} ${(at + m[2]).replace(/:\w+/g, ":id").replace(/\/$/, "")}`);
  };
  for (const [file, at] of mounts) {
    let code = readFileSync(path.join(src, file), "utf8");
    if (file === "leads/routes.ts") code = code.slice(code.indexOf("export function leadsRouter")); // the webhook has its own key
    add(code, at);
  }
  const batches = readFileSync(path.join(src, "routes/batches.ts"), "utf8");
  for (const m of batches.matchAll(/\b(batchesRouter|proposalsRouter)\.(get|post|put|patch|delete)\(\s*"(\/[^"]*)"/g))
    out.push(`${m[2].toUpperCase()} ${`/stores/:id/${m[1].replace("Router", "")}${m[3]}`.replace(/:\w+/g, ":id").replace(/\/$/, "")}`);
  return [...new Set(out)].sort();
}

test("a member may use these routes and no others; without a login none", async () => {
  const id = String(new mongoose.Types.ObjectId()); // nothing has this id: allowed routes answer 400 or 404
  const routes = allRoutes();
  assert.ok(routes.length > 130, `only ${routes.length} routes found`);
  const open: string[] = [];
  for (const r of routes) {
    const [method, p] = r.split(" ");
    const at = p.replace(/:id\/details$/, "123456789012/details").replace(/:id/g, id); // an eBay item number
    const body = method === "GET" ? undefined : {};
    assert.equal((await call(at, method, body, "")).status, 401, `${r} without a login`);
    const { status } = await call(at, method, body, sara);
    if (status !== 403) open.push(r);
    assert.ok(status < 500, `${r}: ${status}`);
  }
  assert.deepEqual(open, [
    "GET /calls", "GET /calls/contacts", "GET /calls/line", "GET /calls/settings", "GET /calls/who",
    "GET /customers", "GET /customers/:id", "GET /customers/followups", "GET /customers/lookup", "GET /customers/pipeline",
    "GET /dashboard",
    "GET /leads", "GET /leads/:id", "GET /leads/settings",
    "GET /master/listings", "GET /master/search", "GET /master/summary", "GET /master/vehicle", "GET /master/vehicle/options",
    "GET /quotes", "GET /quotes/:id", "GET /quotes/settings",
    "GET /team/me", "GET /team/promises",
    "PATCH /calls/:id", "PATCH /customers/:id", "PATCH /leads/:id", "PATCH /quotes/:id",
    "POST /calls", "POST /calls/:id/answered", "POST /calls/:id/customer", "POST /calls/:id/ended",
    "POST /customers", "POST /customers/:id/activities", "POST /customers/from-lead",
    "POST /leads", "POST /leads/:id/recheck",
    "POST /master/bulk", "POST /master/listings/:id/:id/details", "POST /master/research",
    "POST /quotes", "POST /quotes/:id/duplicate", "POST /quotes/:id/invoice", "POST /quotes/:id/paid",
    "POST /team/me/check-in", "POST /team/me/check-out", "POST /team/me/location", "POST /team/me/opened", "POST /team/me/place", "POST /team/me/seen", "POST /team/promises/:id/done",
  ]);
  // the same page under another spelling
  for (const p of ["/customers/export.csv", "/Customers/Report", "/customers/report/", "/customers/%72eport", "//users", "/users/"]) {
    const { status } = await call(p, "GET", undefined, sara);
    assert.ok(status === 403 || status === 404, `${p}: ${status}`);
  }
});

test("a member never sees the webhook address or somebody else's phone password", async () => {
  assert.match((await call("/leads/settings")).json.settings.webhookUrl, /webhook\/\w+/);
  const st = await call("/leads/settings", "GET", undefined, sara);
  assert.equal(st.json.settings.webhookUrl, "");
  assert.deepEqual(st.json.settings.team, ["Sara", "Ali"]);
  const lines = [{ agent: "Sara", user: "101", password: "sara-line" }, { agent: "Ali", user: "102", password: "ali-line" }];
  assert.equal((await call("/calls/settings", "PUT", { server: "wss://pbx.x.test/ws", domain: "pbx.x.test", callerNumber: "", dialFormat: "plus", lines })).status, 200);
  assert.equal((await call("/calls/line?agent=Ali", "GET", undefined, sara)).json.line.password, "sara-line");
  assert.equal((await call("/calls/line?agent=Ali")).json.line.password, "ali-line", "an admin chooses, as before");
});

test("work is saved under the member's own name, whatever the browser says", async () => {
  const q = (await call("/quotes", "POST", { leadId }, sara)).json.quote;
  assert.equal(q.createdBy, "Sara");
  assert.ok((await call("/quotes")).json.quotes.some((x: any) => x.id === q.id), "the admin sees it");
  assert.equal((await call(`/quotes/${q.id}/duplicate`, "POST", {})).json.quote.createdBy, "Boss");
  const c = (await call("/customers", "POST", { name: "Huda", phone: "+971502223344" }, sara)).json.customer;
  assert.equal(c.createdBy, "Sara");
  const log = async (as: string) => (await call(`/customers/${c.id}/activities`, "POST", { type: "note", text: "hi", by: "Ali" }, as)).json.customer.activities[0].by;
  assert.equal(await log(sara), "Sara");
  assert.equal(await log(owner), "Ali");
  assert.equal((await call("/calls", "POST", { number: "+971502223344", direction: "out", agent: "Ali" }, sara)).json.call.agent, "Sara");
  assert.equal((await call("/calls", "POST", { number: "+971502223344", direction: "out", agent: "Ali" })).json.call.agent, "Ali");
});

test("a member can't finish an eBay connection; a second admin can", async () => {
  await call("/users", "POST", { name: "Nadia", email: "nadia@x.test", password: "nadia-pass", role: "admin" });
  const nadia = (await signIn("nadia@x.test", "nadia-pass")).cookie;
  assert.equal((await call("/stores", "GET", undefined, nadia)).json.stores.length, 1);
  const state = jwt.sign({ uid: ownerId }, "test-secret", { expiresIn: "20m" });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => (String(input).startsWith(base) ? real(input, init) : new Response("{}", { status: 400 }))) as typeof fetch;
  try {
    const go = async (as: string) => decodeURIComponent((await call(`/ebay/callback?code=abc&state=${state}`, "GET", undefined, as)).location);
    assert.match(await go(sara), /different user/);
    assert.doesNotMatch(await go(nadia), /different user/);
  } finally {
    globalThis.fetch = real;
  }
});

test("turning a login off, changing its role or its password works at once", async () => {
  const ok = async (as: string) => (await call("/leads", "GET", undefined, as)).status;
  assert.equal(await ok(sara), 200);
  assert.equal((await call(`/users/${saraId}`, "PATCH", { active: false })).json.user.active, false);
  assert.equal(await ok(sara), 401);
  assert.equal((await signIn("sara@x.test", "sara-pass-1")).status, 403);
  await call(`/users/${saraId}`, "PATCH", { active: true });
  assert.equal(await ok(sara), 401, "the old session stays ended");
  sara = (await signIn("sara@x.test", "sara-pass-1")).cookie;
  assert.equal(await ok(sara), 200);

  assert.equal((await call(`/users/${saraId}/password`, "POST", { password: "sara-pass-2" })).status, 200);
  assert.equal(await ok(sara), 401);
  assert.equal((await signIn("sara@x.test", "sara-pass-1")).status, 401);
  sara = (await signIn("sara@x.test", "sara-pass-2")).cookie;

  await call(`/users/${saraId}`, "PATCH", { role: "admin" });
  assert.equal((await call("/stores", "GET", undefined, sara)).status, 200);
  assert.equal((await call(`/users/${saraId}`, "PATCH", { role: "wati" }, sara)).status, 400, "not your own access");
  assert.equal((await call(`/users/${ownerId}`, "PATCH", { active: false }, sara)).status, 400, "not the main account");
  assert.equal((await call(`/users/${ownerId}/password`, "POST", { password: "taken-over-1" }, sara)).status, 403);
  await call(`/users/${saraId}`, "PATCH", { role: "wati" });
  assert.equal((await call("/stores", "GET", undefined, sara)).status, 403);
  assert.equal((await call("/leads/settings", "PUT", { aiModel: "claude-opus-5-5" }, sara)).status, 403, "only admins choose the AI model");
  assert.equal((await call(`/stores/${ownerId}`, "PATCH", { settings: {} }, sara)).status, 403);
});

test("changing the shared password ends every other session", async () => {
  const colleague = (await signIn("boss@x.test", "password-123")).cookie;
  assert.equal((await call(`/users/${ownerId}/password`, "POST", { password: "brand-new-1", current: "nope" })).status, 400);
  const r = await call(`/users/${ownerId}/password`, "POST", { password: "brand-new-1", current: "password-123" });
  assert.equal(r.status, 200);
  assert.equal((await call("/stores", "GET", undefined, colleague)).status, 401);
  assert.equal((await call("/stores", "GET", undefined, r.cookie)).status, 200, "this browser stays signed in");
  owner = r.cookie;
  assert.equal((await signIn("boss@x.test", "password-123")).status, 401);
});

test("another business can't touch these logins", async () => {
  const u = await User.create({ email: "else@x.test", name: "Else", passwordHash: await bcrypt.hash("password-123", 4) });
  const other = (await signIn("else@x.test", "password-123")).cookie;
  assert.deepEqual((await call("/users", "GET", undefined, other)).json.users.map((x: any) => x.id), [String(u._id)]);
  assert.equal((await call(`/users/${saraId}/password`, "POST", { password: "stolen-123" }, other)).status, 404);
  // a login without a known role gets nothing
  await User.updateOne({ _id: saraId }, { $unset: { role: 1 } });
  assert.equal((await call("/leads", "GET", undefined, sara)).status, 403);
});
