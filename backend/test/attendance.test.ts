/** What is made of the check-ins: location, days off, alerts, the summary (also in words) and the dashboard. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { Call } from "../src/calls/models";
import { Customer } from "../src/customers/models";
import { today as uaeToday } from "../src/customers/link";
import { Lead } from "../src/leads/models";
import { AUTH_COOKIE, signSession } from "../src/middleware/auth";
import { User } from "../src/models/User";
import { Attendance, TeamSettings } from "../src/team/models";
import { alertsOf, daysOffOn, entriesOf, isOff, settingsOf, summaryOf, verdictOf } from "../src/team/roster";
import { DEFAULT_TIMES, dayOf, shiftOn } from "../src/team/shifts";
import { writeDeps } from "../src/team/write";

const pk = (s: string) => new Date(`${s.replace(" ", "T")}:00+05:00`);

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let bossId = "";
let boss = "";
let saraId = "";
let sara = "";
let aliId = "";
const call = async (p: string, method = "GET", body?: unknown, as = boss) => {
  const res = await fetch(base + p, { method, headers: { cookie: as, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
};
/** "HH:MM" in Pakistan, some hours from now */
const clock = (hours: number) => new Date(Date.now() + (5 + hours) * 3600_000).toISOString().slice(11, 16);
const LONG_AGO = pk("2026-01-01 00:00");

/** a finished shift: in and out as "HH:MM", "" = forgot to check out */
const came = (memberId: string, day: string, inAt: string, outAt = "17:00", lateMin = 0, more: object = {}) => {
  const o = shiftOn(day, DEFAULT_TIMES.morning);
  const at = pk(`${day} ${inAt}`);
  return Attendance.create({ userId: bossId, memberId, shift: "morning", ...o, lateMin, periods: [{ in: at, out: outAt ? pk(`${day} ${outAt}`) : null, ...more }], openSince: outAt ? null : at, lastSeenAt: at } as any);
};
const entries = async (id: string, from: string, to: string, now: Date) => {
  const u = await User.findById(id);
  return (await entriesOf(bossId, [u], await settingsOf(bossId), from, to, now)).get(id)!;
};

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Attendance.init();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const login = async (d: object) => {
    const u = await User.create({ passwordHash: "-", ...d } as any);
    return [String(u._id), `${AUTH_COOKIE}=${signSession(String(u._id))}`];
  };
  [bossId, boss] = await login({ email: "boss@x.test", name: "Boss" });
  [saraId, sara] = await login({ email: "sara@x.test", name: "Sara", ownerId: bossId, role: "wati" });
  [aliId] = await login({ email: "ali@x.test", name: "Ali", ownerId: bossId, role: "wati" });
});
beforeEach(async () => {
  await Promise.all([Attendance.deleteMany({}), TeamSettings.deleteMany({})]);
  await User.updateMany({ _id: { $in: [saraId, aliId] } }, { $set: { shift: "morning", shiftSince: LONG_AGO }, $unset: { offDays: "", shiftHistory: "" } });
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("days off: from a day on, and the first ones also for the time before", () => {
  const u = { offDays: [{ from: "2026-12-10", days: [0] }, { from: "2026-12-20", days: [5] }] };
  assert.deepEqual(daysOffOn({}, "2026-12-10"), []);
  assert.equal(isOff(u, "2026-12-06"), true, "a Sunday before");
  assert.equal(isOff(u, "2026-12-13"), true);
  assert.equal(isOff(u, "2026-12-18"), false, "a Friday before the change");
  assert.equal(isOff(u, "2026-12-25"), true);
  assert.equal(isOff(u, "2026-12-27"), false);
});

test("the summary counts days on time, late, missed and off", async () => {
  // Monday to Sunday
  await User.updateOne({ _id: saraId }, { offDays: [{ from: "2026-12-14", days: [0] }] });
  await came(saraId, "2026-12-14", "08:55");
  await came(saraId, "2026-12-15", "09:05", "17:30");
  await came(saraId, "2026-12-16", "09:40", "17:00", 40, { placeError: "denied" });
  await came(saraId, "2026-12-18", "08:58", "");
  const now = pk("2026-12-21 10:00");
  const s = summaryOf(await entries(saraId, "2026-12-14", "2026-12-21", now), now);
  assert.deepEqual(s.days.map((d) => d.result), ["on_time", "on_time", "late", "missed", "on_time", "missed", "off"], "today isn't over: it says nothing yet");
  assert.deepEqual([s.expected, s.present, s.onTime, s.late, s.missed, s.avgLateMin, s.noCheckout, s.noPlace], [6, 4, 3, 1, 2, 40, 1, 1]);
  assert.equal(s.usualArrival, "08:58");
  assert.equal(s.workedMin, 485 + 505 + 440, "a forgotten check-out counts for nothing");
  assert.equal(s.verdict, "absent");
});

test("the usual arrival of the evening shift can be after midnight", async () => {
  const o = shiftOn("2026-12-14", DEFAULT_TIMES.evening);
  await Attendance.create({ userId: bossId, memberId: saraId, shift: "evening", ...o, lateMin: 450, periods: [{ in: pk("2026-12-15 00:30"), out: pk("2026-12-15 02:00") }] } as any);
  const now = pk("2026-12-15 12:00");
  const s = summaryOf(await entries(saraId, "2026-12-14", "2026-12-14", now), now);
  assert.equal(s.usualArrival, "00:30");
  assert.equal(s.expected, 1, "one day, though they belong to the other shift too");
});

test("put in a shift that is already running: not expected that day, expected the next", async () => {
  await User.updateOne({ _id: saraId }, { shiftSince: pk("2026-12-15 16:00") });
  const now = pk("2026-12-16 18:00");
  assert.deepEqual((await entries(saraId, "2026-12-14", "2026-12-16", now)).map((e) => [e.day, e.status]), [["2026-12-16", "missed"]]);
  await came(saraId, "2026-12-15", "16:05", "17:00", 5);
  assert.deepEqual((await entries(saraId, "2026-12-14", "2026-12-16", now)).map((e) => e.day), ["2026-12-15", "2026-12-16"], "coming anyway counts");
});

test("new shift times apply to whoever hasn't come yet; past days keep theirs", async () => {
  await came(aliId, "2026-12-16", "09:00");
  await TeamSettings.create({ userId: bossId, morning: { start: "12:00", end: "20:00" }, evening: DEFAULT_TIMES.evening, lateAfterMin: 10 } as any);
  const start = async (now: string) => (await entries(saraId, "2026-12-16", "2026-12-16", pk(now)))[0];
  assert.deepEqual([(await start("2026-12-16 11:00")).status, (await start("2026-12-16 11:00")).o.startsAt], ["upcoming", pk("2026-12-16 12:00")]);
  assert.deepEqual((await start("2026-12-17 12:00")).o.startsAt, pk("2026-12-16 09:00"));
});

test("a forgotten check-out shows even after checking in again", async () => {
  const a = await came(saraId, "2026-12-16", "09:00", "");
  await Attendance.updateOne({ _id: a._id }, { $push: { periods: { in: pk("2026-12-16 20:00"), out: pk("2026-12-16 20:30") } }, openSince: null });
  const now = pk("2026-12-17 10:00");
  const s = summaryOf(await entries(saraId, "2026-12-16", "2026-12-16", now), now);
  assert.deepEqual([s.workedMin, s.noCheckout], [30, 1]);
});

test("a verdict needs a few shifts", () => {
  assert.equal(verdictOf({ expected: 2, late: 2, missed: 0 }), "early");
  assert.equal(verdictOf({ expected: 10, late: 1, missed: 0 }), "good");
  assert.equal(verdictOf({ expected: 10, late: 2, missed: 1 }), "fair");
  assert.equal(verdictOf({ expected: 10, late: 4, missed: 0 }), "late");
  assert.equal(verdictOf({ expected: 10, late: 2, missed: 3 }), "absent");
});

test("alerts follow the clock: not in yet, came late, didn't come; none on a day off", async () => {
  const s = await settingsOf(bossId);
  const at = async (time: string) => {
    const now = pk(time);
    const people = [await User.findById(saraId)];
    return alertsOf(people, await entriesOf(bossId, people, s, "2026-12-16", "2026-12-16", now), s).map((a) => [a.kind, a.at.getTime()]);
  };
  assert.deepEqual(await at("2026-12-16 09:10"), []);
  assert.deepEqual(await at("2026-12-16 09:11"), [["not_in", pk("2026-12-16 09:11").getTime()]]);
  assert.deepEqual(await at("2026-12-16 17:00"), [["missed", pk("2026-12-16 09:11").getTime()]]);
  await came(saraId, "2026-12-16", "09:30", "17:00", 30);
  assert.deepEqual(await at("2026-12-16 09:31"), [["late_in", pk("2026-12-16 09:30").getTime()]]);
  await Attendance.deleteMany({});
  await User.updateOne({ _id: saraId }, { offDays: [{ from: "2026-12-01", days: [3] }] });
  assert.deepEqual(await at("2026-12-16 12:00"), []);
});

test("checking in, the location after it, and the alert the admin reads", async () => {
  await call("/team/settings", "PUT", { morning: { start: clock(-1), end: clock(7) }, evening: { start: "17:00", end: "02:00" }, lateAfterMin: 10 });
  assert.equal((await call("/team/me/place", "POST", { lat: 24.86, lng: 67, accuracy: 30 }, sara)).status, 409, "not checked in");
  await call("/team/me/check-in", "POST", undefined, sara);
  assert.equal((await call("/team/me/place", "POST", { lat: 124, lng: 67, accuracy: 30 }, sara)).status, 400);
  let me = (await call("/team/me/place", "POST", { error: "denied" }, sara)).json;
  assert.equal(me.periods[0].placeError, "denied");
  me = (await call("/team/me/place", "POST", { lat: 24.86, lng: 67.01, accuracy: 30 }, sara)).json;
  assert.deepEqual([me.periods[0].place.lat, me.periods[0].place.lng, me.periods[0].placeError], [24.86, 67.01, undefined]);
  // it says where they checked in: a later one doesn't replace it, a later "no" doesn't either
  await call("/team/me/place", "POST", { lat: 1, lng: 1, accuracy: 5 }, sara);
  me = (await call("/team/me/place", "POST", { error: "unavailable" }, sara)).json;
  assert.deepEqual([me.periods[0].place.lat, me.periods[0].placeError], [24.86, undefined]);

  const list = (await call("/team/alerts")).json;
  const mine = list.alerts.find((a: any) => a.memberId === saraId && a.kind === "late_in");
  assert.equal(mine.place.lat, 24.86);
  assert.ok(list.unread >= 1);
  assert.equal((await call("/team/alerts/seen", "POST", { until: list.now })).status, 200);
  assert.equal((await call("/team/alerts")).json.unread, 0);
  assert.equal((await call("/team/alerts/seen", "POST", { until: "x" })).status, 400);
  for (const [p, m] of [["/team/alerts", "GET"], ["/team/summary?from=2026-12-01&to=2026-12-31", "GET"], ["/team/summary/write", "POST"], ["/team/alerts/seen", "POST"]]) assert.equal((await call(p, m, m === "GET" ? undefined : {}, sara)).status, 403, p);
});

test("nobody is late or missing on their day off", async () => {
  await call("/team/settings", "PUT", { morning: { start: clock(-1), end: clock(7) }, evening: { start: "17:00", end: "02:00" }, lateAfterMin: 10 });
  const day = (await call("/team")).json.shifts[0].day;
  const put = await call(`/team/members/${saraId}`, "PUT", { daysOff: [new Date(day).getUTCDay()] });
  assert.equal(put.status, 200);
  // set today; around midnight the shift's day may be the day before, which the first list covers
  const row = (await call("/team")).json.shifts[0].people.find((p: any) => p.id === saraId);
  assert.equal(row.status, "off");
  assert.equal(row.shift, "morning", "the shift is untouched");
  assert.equal((await call("/team/me", "GET", undefined, sara)).json.status, "off");
  const r = (await call("/team/me/check-in", "POST", {}, sara)).json;
  assert.deepEqual([r.status, r.lateMin], ["active", 0]);
  assert.equal((await call(`/team/members/${saraId}`, "PUT", {})).status, 400);
  assert.equal((await call(`/team/members/${saraId}`, "PUT", { daysOff: [7] })).status, 400);
});

test("the summary over HTTP, and in words: Claude gets names and numbers, no places or emails", async () => {
  await came(saraId, "2026-12-14", "09:40", "17:00", 40, { place: { lat: 24.8607, lng: 67.0011, accuracy: 20, at: new Date() } });
  const q = "from=2026-12-14&to=2026-12-14";
  const s = (await call(`/team/summary?${q}`)).json;
  assert.deepEqual(s.people.map((p: any) => [p.name, p.expected, p.late, p.missed]), [["Sara", 1, 1, 0], ["Ali", 1, 0, 1]]);
  assert.equal(s.people[0].days[0].place.lat, 24.8607);
  for (const bad of ["from=2026-12-14", "from=2026-12-14&to=2026-12-01", "from=2026-01-01&to=2026-12-01", "from=x&to=y"]) assert.equal((await call(`/team/summary?${bad}`)).status, 400, bad);

  const real = writeDeps.ask;
  let sent = "";
  try {
    writeDeps.ask = (async (o: any) => {
      sent = JSON.stringify(o.payload);
      return { data: { overall: "Fine.", people: [{ n: 1, text: "Late once." }, { n: 9, text: "nobody" }] }, costUsd: 0.01 };
    }) as any;
    const w = await call("/team/summary/write", "POST", { from: "2026-12-14", to: "2026-12-14" });
    assert.deepEqual(w.json, { overall: "Fine.", people: [{ id: saraId, text: "Late once." }] });
    assert.match(sent, /Sara/);
    assert.doesNotMatch(sent, /24\.8607|x\.test|place/);
    await User.updateOne({ _id: aliId }, { name: "" });
    await call("/team/summary/write", "POST", { from: "2026-12-14", to: "2026-12-14" });
    await User.updateOne({ _id: aliId }, { name: "Ali" });
    assert.match(sent, /Person \d/);
    assert.doesNotMatch(sent, /x\.test/, "no name: not the email instead");
    writeDeps.ask = (async () => { throw new Error("secret detail"); }) as any;
    const f = await call("/team/summary/write", "POST", { from: "2026-12-14", to: "2026-12-14" });
    assert.equal(f.status, 424, "5xx texts are hidden in production");
    assert.doesNotMatch(f.json.error, /secret/);
  } finally {
    writeDeps.ask = real;
  }
});

test("the dashboard: a member sees their own work, an admin everybody's", async () => {
  const day = uaeToday();
  const user = new mongoose.Types.ObjectId(bossId);
  const now = new Date();
  await Customer.create([
    { userId: user, name: "Huda", assignee: "Sara", stage: "quoted", followUpOn: "2026-01-01", activities: [{ type: "call", by: "Sara", at: now }, { type: "note", by: "Sara", at: now }] },
    { userId: user, name: "Omar", assignee: "Ali", stage: "closing", followUpOn: day, activities: [{ type: "call", by: "Ali", at: now }] },
    { userId: user, name: "Zed", assignee: "Sara", stage: "customer", stageAt: now },
  ] as any);
  await Lead.create([{ userId: user, assignee: "Sara", status: "new" }, { userId: user, assignee: "", status: "new" }] as any);
  await Call.create([
    { userId: user, agent: "Ali", direction: "in", status: "answered", answeredAt: now, number: "+971501" },
    { userId: user, agent: "Sara", direction: "in", status: "cancelled", number: "+971501" },
    { userId: user, agent: "Sara", direction: "out", status: "no_answer", number: "+971502" },
  ] as any);
  await came(saraId, dayOf(now), "00:00", "00:01");
  const s = (await call("/dashboard", "GET", undefined, sara)).json;
  assert.deepEqual([s.overdue, s.due, s.newLeads, s.unassigned, s.leadsToday, s.contactsToday, s.wonThisMonth, s.closing], [1, 0, 1, 1, 1, 1, 1, 0]);
  assert.deepEqual(s.next.map((c: any) => [c.name, c.why]), [["Huda", "overdue"]]);
  assert.equal(s.callsToday, 1, "a call a colleague took isn't theirs");
  assert.deepEqual(s.agents, []);
  assert.ok(s.attendance.present >= 1);
  const b = (await call("/dashboard")).json;
  assert.deepEqual([b.overdue, b.due, b.newLeads, b.leadsToday, b.contactsToday, b.closing], [1, 1, 2, 2, 2, 1]);
  assert.equal(b.callsToday, 2);
  assert.deepEqual(b.agents, [{ name: "Ali", contacts: 1 }, { name: "Sara", contacts: 1 }]);
  assert.equal(b.attendance, null, "the boss is in no shift");
});
