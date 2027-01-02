/** Shifts and attendance: working days across midnight, checking in and out, and what admins and members see. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { AUTH_COOKIE, signSession } from "../src/middleware/auth";
import { User } from "../src/models/User";
import { Attendance, TeamSettings } from "../src/team/models";
import { DEFAULT_TIMES, isWorking, minutesLate, minutesWorked, shiftNow, shiftOn, statusOf } from "../src/team/shifts";

/** a time in Pakistan */
const pk = (s: string) => new Date(`${s.replace(" ", "T")}:00+05:00`);
const M = DEFAULT_TIMES.morning;
const E = DEFAULT_TIMES.evening;

test("1 AM belongs to the evening shift that started the day before", () => {
  const at = (s: string, t = E) => shiftNow(pk(s), t).day;
  assert.equal(at("2026-12-31 17:00"), "2026-12-31");
  assert.equal(at("2027-01-01 01:59"), "2026-12-31");
  assert.equal(at("2027-01-01 03:30"), "2026-12-31", "overtime");
  assert.equal(at("2027-01-01 09:29"), "2026-12-31");
  assert.equal(at("2027-01-01 09:30"), "2027-01-01", "early for the next one");
  assert.equal(at("2026-12-31 08:40", M), "2026-12-31");
  assert.equal(at("2027-01-01 00:59", M), "2026-12-31");
  assert.equal(at("2027-01-01 01:00", M), "2027-01-01");
  // a shift that starts just after midnight can be prepared for the evening before
  assert.equal(at("2026-12-31 23:30", { start: "00:30", end: "08:00" }), "2027-01-01");
  const o = shiftOn("2026-12-31", E);
  assert.deepEqual([o.startsAt, o.endsAt], [pk("2026-12-31 17:00"), pk("2027-01-01 02:00")]);
});

test("status without a check-in follows the clock", () => {
  const o = shiftOn("2026-12-31", E);
  const st = (s: string, since?: Date) => statusOf(o, null, pk(s), 10, since);
  assert.equal(st("2026-12-31 16:59"), "upcoming");
  assert.equal(st("2026-12-31 17:10"), "due");
  assert.equal(st("2026-12-31 17:11"), "late");
  assert.equal(st("2027-01-01 02:00"), "missed");
  assert.equal(st("2026-12-31 20:05", pk("2026-12-31 20:00")), "due", "put in the shift five minutes ago");
  assert.equal(st("2027-01-01 02:10", pk("2027-01-01 02:05")), "upcoming", "put in after it was over");
  assert.equal(minutesLate(o, pk("2026-12-31 17:25"), 10), 25);
  assert.equal(minutesLate(o, pk("2026-12-31 16:40"), 10), 0);
  assert.equal(minutesLate(o, pk("2027-01-01 03:00"), 10, pk("2027-01-01 02:30")), 0, "put in after it was over");
});

test("a forgotten check-out stops counting as active, overtime doesn't", () => {
  const o = shiftOn("2026-12-31", E);
  const a = { ...o, openSince: pk("2026-12-31 17:00"), lastSeenAt: pk("2027-01-01 01:50"), periods: [{ in: pk("2026-12-31 17:00"), out: null }] };
  assert.equal(statusOf(o, a, pk("2027-01-01 03:59"), 10), "active");
  assert.equal(statusOf(o, a, pk("2027-01-01 04:01"), 10), "no_checkout");
  assert.equal(minutesWorked(a, pk("2027-01-01 04:01")), 0);
  assert.equal(isWorking({ ...a, lastSeenAt: pk("2027-01-01 04:20") }, pk("2027-01-01 04:30")), true);
  assert.equal(isWorking({ ...a, lastSeenAt: pk("2027-01-01 09:29") }, pk("2027-01-01 09:31")), false, "the next day has begun");
});

// ------------------------------------------------------------------ over HTTP
let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let boss = "";
let sara = "";
let other = "";
let saraId = "";
const call = async (p: string, method = "GET", body?: unknown, as = boss) => {
  const res = await fetch(base + p, { method, headers: { cookie: as, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
};
/** "HH:MM" in Pakistan, some hours from now */
const clock = (hours: number) => new Date(Date.now() + (5 + hours) * 3600_000).toISOString().slice(11, 16);
const shiftFrom = (hours: number) => call("/team/settings", "PUT", { morning: { start: clock(hours), end: clock(hours + 8) }, evening: { start: "17:00", end: "02:00" }, lateAfterMin: 10 });
const row = async () => (await call("/team")).json.shifts[0].people.find((p: any) => p.id === saraId);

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
  const [bossId, b] = await login({ email: "boss@x.test", name: "Boss" });
  boss = b;
  [saraId, sara] = await login({ email: "sara@x.test", name: "Sara", ownerId: bossId, role: "wati" });
  other = (await login({ email: "else@x.test", name: "Else" }))[1];
});
after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("only an admin places people, and only their own", async () => {
  const b = (await call("/team")).json;
  assert.deepEqual(b.shifts.map((s: any) => [s.key, s.start, s.end, s.people.length]), [["morning", "09:00", "17:00", 0], ["evening", "17:00", "02:00", 0]]);
  assert.deepEqual(b.unplaced.map((p: any) => p.name), ["Boss", "Sara"]);
  assert.deepEqual((await call("/team/me", "GET", undefined, sara)).json, { codes: [], shift: null });
  assert.equal((await call("/team/me/check-in", "POST", {}, sara)).status, 400);
  assert.equal((await call(`/team/members/${saraId}`, "PUT", { shift: "morning" }, sara)).status, 403);
  assert.equal((await call("/team", "GET", undefined, sara)).status, 403);
  assert.equal((await call(`/team/members/${saraId}`, "PUT", { shift: "morning" }, other)).status, 404);
  assert.equal((await call(`/team/members/${saraId}`, "PUT", { shift: "night" })).status, 400);
  assert.equal((await call(`/team/members/${saraId}`, "PUT", { shift: "morning" })).status, 200);
  assert.deepEqual((await call("/team")).json.unplaced.map((p: any) => p.name), ["Boss"]);
});

test("checking in, a second click, going out and coming back", async () => {
  assert.equal((await shiftFrom(-1)).status, 200);
  await User.updateOne({ _id: saraId }, { shiftSince: new Date(Date.now() - 30 * 24 * 3600_000) });
  assert.equal((await row()).status, "late");
  const both = await Promise.all([1, 2, 3].map(() => call("/team/me/check-in", "POST", {}, sara)));
  assert.deepEqual(both.map((x) => [x.status, x.json.status]), [[200, "active"], [200, "active"], [200, "active"]]);
  assert.equal((await Attendance.find()).length, 1);
  let p = await row();
  assert.equal(p.periods.length, 1);
  assert.ok(p.lateMin >= 59 && p.lateMin <= 61, `late ${p.lateMin}`);
  assert.equal(p.checkOutAt, null);

  await Attendance.updateOne({}, { lastSeenAt: new Date(0) });
  assert.equal((await call("/team/me/seen", "POST", {}, sara)).status, 200);
  assert.ok(Date.now() - Date.parse((await row()).lastSeenAt) < 5000);

  assert.equal((await call("/team/me/check-out", "POST", {}, sara)).json.status, "out");
  assert.equal((await call("/team/me/check-out", "POST", {}, sara)).json.status, "out", "twice changes nothing");
  assert.ok((await row()).checkOutAt);
  assert.equal((await call("/team/me/check-in", "POST", {}, sara)).json.status, "active");
  p = await row();
  assert.deepEqual([p.periods.length, !!p.periods[0].out, p.periods[1].out], [2, true, null]);
});

const HOURS = 3600_000;
const ago = (h: number) => new Date(Date.now() - h * HOURS);
const post = (what: string) => call(`/team/me/${what}`, "POST", {}, sara);

test("back after a forgotten check-out: the time away isn't counted, and nothing revives the old check-in", async () => {
  await Attendance.deleteMany({});
  // a shift that ended three hours ago, checked in ten hours ago and never out
  await shiftFrom(-11);
  const s0 = (await call("/team")).json.shifts[0];
  await Attendance.create({ userId: (await User.findOne({ name: "Boss" }))!._id, memberId: saraId, day: s0.day, shift: "morning", startsAt: s0.startsAt, endsAt: s0.endsAt, closesAt: new Date(Date.now() + 5 * HOURS), periods: [{ in: ago(10) }], openSince: ago(10), lastSeenAt: ago(4) });
  assert.equal((await row()).status, "no_checkout");
  await post("seen");
  assert.equal((await row()).status, "no_checkout", "a page left open doesn't bring it back");
  const out = (await post("check-out")).json;
  assert.deepEqual([out.closedAt, out.status], [null, "no_checkout"]);
  await Promise.all([post("check-in"), post("check-in"), post("check-in")]);
  const p = await row();
  assert.deepEqual([p.status, p.periods.length, p.periods[0].out, p.workedMin], ["active", 2, null, 0]);
  assert.ok((await post("check-out")).json.closedAt);
  const after = await row();
  assert.deepEqual([after.status, after.periods[0].out, !!after.periods[1].out, after.workedMin], ["out", null, true, 0]);
});

test("moved while working to a shift that is running, they go on in it", async () => {
  await Attendance.deleteMany({});
  const run = { start: clock(-1), end: clock(7) };
  await call("/team/settings", "PUT", { morning: { start: clock(-10), end: clock(-2) }, evening: run, lateAfterMin: 10 });
  await post("check-in"); // two hours after the morning shift
  await call(`/team/members/${saraId}`, "PUT", { shift: "evening" });
  const evening = async () => (await call("/team")).json.shifts[1].people[0];
  assert.deepEqual([(await evening()).status, (await evening()).lateMin, (await evening()).periods.length], ["active", 0, 1]);
  assert.equal((await Attendance.countDocuments({ openSince: { $ne: null } })), 1);
  assert.equal((await post("check-out")).json.status, "out");
  await call(`/team/members/${saraId}`, "PUT", { shift: "morning" });
  await Attendance.deleteMany({});
  await shiftFrom(-1);
  await post("check-in");
});

test("moved in advance: once the old shift is over they can check out, or go on in the new one", async () => {
  const setup = async () => {
    await Attendance.deleteMany({});
    await call("/team/settings", "PUT", { morning: { start: clock(-9), end: clock(-1) }, evening: { start: clock(-1), end: clock(7) }, lateAfterMin: 10 });
    await User.updateOne({ _id: saraId }, { $set: { shift: "morning", shiftSince: ago(200) } });
    await post("check-in");
    await User.updateOne({ _id: saraId }, { $set: { shift: "evening", shiftSince: ago(3) } }); // the move, made before the evening began
  };
  await setup();
  const me = (await call("/team/me", "GET", undefined, sara)).json;
  assert.deepEqual([me.status, me.shift.key, me.next], ["active", "morning", "evening"]);
  assert.ok((await post("check-out")).json.closedAt, "going home");
  await setup();
  const on = (await post("check-in")).json;
  assert.deepEqual([on.status, on.shift.key, on.next], ["active", "evening", null]);
  assert.equal(await Attendance.countDocuments({ shift: "morning", openSince: null, "periods.out": { $ne: null } }), 1);
  await User.updateOne({ _id: saraId }, { $set: { shift: "morning", shiftSince: ago(200) } });
  await Attendance.deleteMany({});
  await shiftFrom(-1);
  await post("check-in");
});

test("many clicks at once on 'check in again' make one more check-in", async () => {
  for (let i = 0; i < 5; i++) {
    await post("check-out");
    await Promise.all(Array.from({ length: 6 }, () => post("check-in")));
    assert.equal((await row()).periods.length, i + 2);
  }
});

test("moved to a shift that isn't running or out of any while working, they stay in and can check out", async () => {
  const later = { start: clock(4), end: clock(12) };
  await call("/team/settings", "PUT", { morning: { start: clock(-1), end: clock(7) }, evening: later, lateAfterMin: 10 });
  await call(`/team/members/${saraId}`, "PUT", { shift: null });
  assert.equal((await call("/team/me", "GET", undefined, sara)).json.status, "active");
  await call(`/team/members/${saraId}`, "PUT", { shift: "evening" });
  assert.equal((await call("/team")).json.shifts[1].people[0].status, "active");
  assert.equal((await call("/team/me/check-in", "POST", {}, sara)).json.shift.key, "morning", "still the one they are in");
  assert.equal((await Attendance.find()).length, 1);
  await call("/team/me/check-out", "POST", {}, sara);
  assert.equal((await Attendance.countDocuments({ openSince: null })), 1);
  await call(`/team/members/${saraId}`, "PUT", { shift: "morning" });
  assert.equal((await row()).status, "out");
  await User.updateOne({ _id: saraId }, { $set: { shiftSince: new Date() }, $unset: { shiftHistory: 1 } });
});

test("past days keep their times; a day before they joined the shift isn't held against them", async () => {
  const today = (await call("/team")).json.shifts[0].day;
  const before = (d: string, n: number) => new Date(Date.parse(d) - n * 24 * 3600_000).toISOString().slice(0, 10);
  const on = async (d: string) => (await call(`/team?day=${d}`)).json.shifts[0].people.map((p: any) => p.status);
  assert.deepEqual(await on(today), ["out"]);
  assert.deepEqual(await on(before(today, 2)), []);
  await User.updateOne({ _id: saraId }, { shiftSince: new Date(Date.now() - 30 * 24 * 3600_000) });
  assert.deepEqual(await on(before(today, 2)), ["missed"]);
  const since = async () => +(await User.findById(saraId).lean())!.shiftSince!;
  const was = await since();
  await call(`/team/members/${saraId}`, "PUT", { shift: "evening" });
  assert.deepEqual(await on(before(today, 2)), ["missed"], "a move keeps earlier absences");
  await call(`/team/members/${saraId}`, "PUT", { shift: "morning" });
  assert.equal(await since(), was, "a wrong click put right changes nothing");
  await call("/team/settings", "PUT", { morning: { start: "03:00", end: "05:00" }, evening: E, lateAfterMin: 10 });
  assert.notEqual((await call(`/team?day=${today}`)).json.shifts[0].startsAt, new Date(`${today}T03:00:00+05:00`).toISOString(), "a past day keeps its shift times");
  assert.equal((await call("/team?day=2026-13-45")).status, 400);
  assert.equal((await call("/team/settings", "PUT", { morning: { start: "09:00", end: "09:00" }, evening: E, lateAfterMin: 10 })).status, 400);
  assert.equal((await call(`/team?day=${today}`, "GET", undefined, other)).json.shifts[0].people.length, 0, "another business sees nothing");
});

test("a login that is turned off leaves the board", async () => {
  await call(`/users/${saraId}`, "PATCH", { active: false });
  const b = (await call("/team")).json;
  assert.deepEqual([b.shifts[0].people.length, b.unplaced.map((p: any) => p.name)], [0, ["Boss"]]);
  await call(`/users/${saraId}`, "PATCH", { active: true });
  const u = (await User.findById(saraId).lean())!;
  assert.ok(Date.now() - +u.shiftSince! < 5000 && u.shiftHistory!.some((x) => x.shift === "morning"), "no absences while it was off");
  await call(`/team/members/${saraId}`, "PUT", { shift: "evening" });
  await call(`/team/members/${saraId}`, "PUT", { shift: null });
  await call(`/team/members/${saraId}`, "PUT", { shift: "morning" });
  assert.ok(+(await User.findById(saraId).lean())!.shiftSince! >= +u.onSince!, "putting them back doesn't reach past the time it was off");
});

test("the location of phone and computer while checked in, and not after", async () => {
  await TeamSettings.updateOne({ userId: (await User.findOne({ ownerId: { $exists: false } }))!._id }, { $set: { morning: { start: "00:00", end: "16:00" }, evening: { start: "16:00", end: "00:00" } } }, { upsert: true });
  await Attendance.deleteMany({ memberId: saraId });
  const shift = (Date.now() / 3600_000 + 5) % 24 < 16 ? "morning" : "evening";
  await User.updateOne({ _id: saraId }, { $set: { shift, active: true, sessionVersion: 0, shiftSince: new Date(0) }, $unset: { places: "" } });
  const send = (body: object, ua: string) => fetch(`${base}/team/me/location`, { method: "POST", headers: { cookie: sara, "Content-Type": "application/json", "User-Agent": ua }, body: JSON.stringify(body) });
  const PHONE = "PartsBazar360Hub/1.1 (Android; Mobile)", PC = "Mozilla/5.0 (Windows NT 10.0) Chrome/140";
  assert.equal((await send({ lat: 1, lng: 2, accuracy: 5 }, PC)).status, 409, "not checked in");
  await call("/team/me/check-in", "POST", undefined, sara);
  assert.equal((await send({ lat: 24.8, lng: 67, accuracy: 2000 }, PC)).status, 200);
  assert.equal((await send({ lat: 24.9, lng: 67.1, accuracy: 12 }, PHONE)).status, 200);
  assert.equal((await send({ lat: 200, lng: 67.1, accuracy: 12 }, PHONE)).status, 400);
  const places = async () => (await call("/team")).json.shifts.flatMap((s: any) => s.people).find((p: any) => p.id === saraId).places;
  let p = await places();
  assert.deepEqual([p.phone.lat, p.computer.lat], [24.9, 24.8]);
  // location turned off: the last place stays, with the reason; found again: the reason goes
  await send({ error: "denied" }, PHONE);
  p = await places();
  assert.deepEqual([p.phone.lat, p.phone.error, !!p.phone.errorAt, p.computer.error], [24.9, "denied", true, undefined]);
  await send({ lat: 25, lng: 67.1, accuracy: 12 }, PHONE);
  p = await places();
  assert.deepEqual([p.phone.lat, p.phone.error], [25, undefined]);
  await call("/team/me/check-out", "POST", undefined, sara);
  assert.equal((await send({ lat: 1, lng: 2, accuracy: 5 }, PHONE)).status, 409);
  assert.equal((await places()).phone.lat, 25, "the last one while at work");
});
