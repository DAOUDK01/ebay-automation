/** Shifts and attendance: admins place people in a shift and see who is in, everybody checks in and out for themselves. */
import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { isAdmin } from "../lib/access";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { everyone, personOf } from "../routes/users";
import { Attendance, TeamSettings } from "./models";
import { alertsOf, daysBetween, daysOffOn, entriesOf, isOff, settingsOf, shiftOf, stintIn, summaryOf, type Settings } from "./roster";
import { SHIFTS, dayOf, isWorking, minutesLate, minutesLong, minutesWorked, shiftNow, shiftOn, statusOf, type Occurrence, type ShiftKey } from "./shifts";
import { markDone, owedTo, watiBoard } from "./wati";
import { writeSummary } from "./write";

/** how somebody is doing in this shift, for the board and for themselves */
function view(o: Occurrence, a: any, now: Date, s: Settings, since: Date | null | undefined, off: boolean) {
  return {
    status: !a && off ? ("off" as const) : statusOf(o, a, now, s.lateAfterMin, since),
    checkInAt: a?.periods[0]?.in ?? null,
    /** the last one; null while they are in */
    checkOutAt: a && !a.openSince ? (a.periods.at(-1)?.out ?? null) : null,
    periods: a?.periods ?? [],
    lateMin: a?.lateMin ?? 0,
    workedMin: a ? minutesWorked(a, now) : 0,
    lastSeenAt: a?.lastSeenAt ?? null,
  };
}

/**
 * Which of a person's records counts now: the one they are working on (also after a move to the other shift),
 * else the one of the shift it is time for.
 */
function pick(records: any[], shift: ShiftKey | null, o: Occurrence | null, now: Date) {
  const own = o ? records.find((a) => a.shift === shift && a.day === o.day) : undefined;
  const working = records.filter((a) => isWorking(a, now)).sort((a, b) => b.openSince - a.openSince)[0];
  return working ?? own ?? null;
}
/** still checked in to a shift that is over, while the one they were moved to has started */
const canGoOn = (a: any, shift: ShiftKey | null, o: Occurrence | null, now: Date) => !!(a && o && isWorking(a, now) && a.shift !== shift && now >= a.endsAt && now >= o.startsAt && now < o.endsAt);

const openOf = (memberId: unknown) => Attendance.find({ memberId: String(memberId), openSince: { $ne: null } }).lean<any[]>();
/** `at` null: they forgot, nobody knows when they left. Does nothing if another request was first. */
const close = (a: any, at: Date | null) =>
  at
    ? Attendance.updateOne({ _id: a._id, openSince: a.openSince }, { $set: { "periods.$[p].out": at, openSince: null, lastSeenAt: at } }, { arrayFilters: [{ "p.in": a.openSince }] })
    : Attendance.updateOne({ _id: a._id, openSince: a.openSince }, { $set: { openSince: null } });

/**
 * Starts work in this shift, and ends whatever was `open`. The caller reads that before deciding to start:
 * read here, a second click could end what the first has just begun.
 */
async function startWork(businessId: string, memberId: string, open: any[], shift: ShiftKey, o: Occurrence, now: Date, s: Settings, since: Date | null | undefined, off: boolean, device?: "phone" | "computer") {
  for (const a of open) await close(a, isWorking(a, now) ? now : null);
  try {
    // of two clicks at once the second finds it open, tries to insert, and stops at the unique index
    await Attendance.updateOne(
      { memberId, day: o.day, shift, openSince: null },
      {
        $setOnInsert: { userId: businessId, startsAt: o.startsAt, endsAt: o.endsAt, closesAt: o.closesAt, lateMin: off ? 0 : minutesLate(o, now, s.lateAfterMin, since) },
        $push: { periods: { in: now, out: null, ...(device ? { device } : {}) } },
        $set: { openSince: now, lastSeenAt: now },
      },
      { upsert: true },
    );
  } catch (e: any) {
    if (e?.code !== 11000) throw e;
  }
}

const deviceOf = (req: any): "phone" | "computer" => (/Mobi|Android|iPhone|iPad/i.test(req.get("user-agent") ?? "") ? "phone" : "computer");

/** what the browser found; the numbers are only shown, never trusted for anything */
const placeBody = z.union([
  z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000_000) }),
  z.object({ error: z.enum(["denied", "unavailable"]) }),
]);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), "use a date like 2026-12-31");
/** ?from=&to= of a summary: at most three months, nothing after today */
function period(q: any, now: Date) {
  const b = parseBody(z.object({ from: date, to: date }), { from: q?.from, to: q?.to });
  const to = b.to > dayOf(now) ? dayOf(now) : b.to;
  if (b.from > to) throw new HttpError(400, "from: must be before the end");
  if (daysBetween(b.from, to).length > 93) throw new HttpError(400, "Choose at most three months");
  return { from: b.from, to };
}
async function summary(businessId: string, q: any) {
  const now = new Date();
  const { from, to } = period(q, now);
  const [people, s] = await Promise.all([everyone(businessId), settingsOf(businessId)]);
  const entries = await entriesOf(businessId, people, s, from, to, now);
  const rows = people
    .map((u: any) => ({ id: String(u._id), name: u.name || u.email, on: u.active !== false, shift: shiftOf(u), daysOff: daysOffOn(u, to), ...summaryOf(entries.get(String(u._id))!, now) }))
    .filter((r) => r.days.length);
  return { from, to, lateAfterMin: s.lateAfterMin, people: rows };
}

export function teamRouter() {
  const r = Router();

  // ------------------------------------------------------------- everybody, about themselves
  async function mine(req: any) {
    const now = new Date();
    const [u, s] = await Promise.all([User.findById(req.member.id).select("shift shiftSince offDays watiCodes places").lean(), settingsOf(req.userId)]);
    const shift = shiftOf(u);
    const o = shift ? shiftNow(now, s[shift]) : null;
    // one query: read apart, a click in between could show the same record both open and closed
    const records = await Attendance.find({ memberId: req.member.id, $or: [{ openSince: { $ne: null } }, ...(o ? [{ day: o.day, shift: shift! }] : [])] }).lean<any[]>();
    const open = records.filter((x) => x.openSince);
    const a = pick(records, shift, o, now);
    const goOn = canGoOn(a, shift, o, now);
    // checked in, then taken out of the shift: they can still check out
    const at = a ? { key: a.shift, startsAt: a.startsAt, endsAt: a.endsAt } : o && { key: shift, startsAt: o.startsAt, endsAt: o.endsAt };
    return { now, s, u, shift, o, a, open, goOn, json: { codes: [...(u?.watiCodes ?? [])], shift: at, ...(at ? { ...view((a ?? o) as Occurrence, a, now, s, u?.shiftSince, isOff(u, (a ?? o)!.day)), next: goOn ? shift : null, places: u?.places ?? {} } : {}) } };
  }
  r.get("/me", async (req, res) => {
    res.json((await mine(req)).json);
  });

  r.post("/me/check-in", async (req, res) => {
    const { now, s, u, shift, o, a, open, goOn } = await mine(req);
    if (!shift || !o) throw new HttpError(400, "You aren't in a shift yet. Ask an admin to add you.");
    const device = deviceOf(req);
    if (goOn || !(a && isWorking(a, now))) await startWork(req.userId!, req.member!.id, open, shift, o, now, s, u?.shiftSince, isOff(u, o.day), device);
    res.json((await mine(req)).json);
  });

  r.post("/me/check-out", async (req, res) => {
    const now = new Date();
    const working = (await openOf(req.member!.id)).filter((a) => isWorking(a, now));
    for (const a of working) await close(a, now);
    res.json({ ...(await mine(req)).json, closedAt: working.length ? now : null });
  });

  /** the newest place of the device they use; kept only while they are at work */
  const keepPlace = (req: any, b: z.infer<typeof placeBody>, now: Date) => {
    const key = `places.${deviceOf(req)}`;
    return User.updateOne({ _id: req.member.id }, { $set: "error" in b ? { [`${key}.error`]: b.error, [`${key}.errorAt`]: now } : { [key]: { ...b, at: now } } });
  };

  /** Every few minutes while checked in, from the website and the app. 409 tells them to stop. */
  r.post("/me/location", async (req, res) => {
    const b = parseBody(placeBody, req.body);
    const now = new Date();
    if (!(await openOf(req.member!.id)).some((x) => isWorking(x, now))) throw new HttpError(409, "You aren't checked in");
    await keepPlace(req, b, now);
    res.json({ ok: true });
  });

  /** Sent just after a check-in, once the browser has found them. A place that is saved stays: it says where they checked in. */
  r.post("/me/place", async (req, res) => {
    const b = parseBody(placeBody, req.body);
    const now = new Date();
    const a = (await openOf(req.member!.id)).filter((x) => isWorking(x, now)).sort((x, y) => y.openSince - x.openSince)[0];
    if (!a) throw new HttpError(409, "You aren't checked in");
    const set = "error" in b ? { "periods.$[p].placeError": b.error } : { "periods.$[p].place": { ...b, at: now } };
    await Attendance.updateOne(
      { _id: a._id },
      { $set: set, ...("error" in b ? {} : { $unset: { "periods.$[p].placeError": "" } }) },
      { arrayFilters: [{ "p.in": a.openSince, "p.place": null }] },
    );
    await keepPlace(req, b, now);
    res.json((await mine(req)).json);
  });

  /** the page calls this at most once a minute, after mouse or keyboard use */
  r.post("/me/seen", async (req, res) => {
    const now = new Date();
    // a forgotten one must not come back to life
    const working = (await openOf(req.member!.id)).filter((a) => isWorking(a, now));
    if (working.length) await Attendance.updateMany({ _id: { $in: working.map((a) => a._id) }, openSince: { $ne: null } }, { $set: { lastSeenAt: now } });
    res.json({ ok: true });
  });

  /** they opened a customer's WATI chat from the Hub: WATI itself doesn't tell when somebody opens one */
  r.post("/me/opened", async (req, res) => {
    const { name } = parseBody(z.object({ name: z.string().trim().max(200).default("") }), req.body ?? {});
    await User.updateOne({ _id: req.member!.id }, { $set: { watiOpenedAt: new Date(), watiOpenedName: name.slice(0, 100) } });
    res.json({ ok: true });
  });

  /** customers who were promised an answer and are still waiting: a member's own, or everybody's for an admin */
  r.get("/promises", async (req, res) => {
    const now = new Date();
    const [people, s] = await Promise.all([everyone(req.userId!), settingsOf(req.userId!)]);
    const all = await owedTo(new Types.ObjectId(req.userId!), people, s.promiseAfterHours, now);
    const { id, admin } = req.member!;
    res.json({ now, afterHours: s.promiseAfterHours, promises: admin ? all : all.filter((p) => p.memberId === id) });
  });
  r.post("/promises/:id/done", async (req, res) => {
    const { id, name, admin } = req.member!;
    if (!(await markDone(new Types.ObjectId(req.userId!), String(req.params.id), name, await everyone(req.userId!), admin ? null : id))) throw new HttpError(404, "This promise is no longer open");
    res.json({ ok: true });
  });

  // ------------------------------------------------------------- admins (lib/access.ts keeps members out)
  /** both shifts as they are now, or as they were on ?day=2026-12-31 */
  r.get("/", async (req, res) => {
    const now = new Date();
    const day = date.optional().safeParse(req.query.day || undefined);
    if (!day.success) throw new HttpError(400, "day: use a date like 2026-12-31");
    const [people, s] = await Promise.all([everyone(req.userId!), settingsOf(req.userId!)]);
    const person = (u: any) => ({ id: String(u._id), name: u.name || u.email, email: u.email, codes: [...(u.watiCodes ?? [])], admin: isAdmin(u), on: u.active !== false, shift: shiftOf(u), daysOff: daysOffOn(u, dayOf(now)) });

    const occ = Object.fromEntries(SHIFTS.map((k) => [k, day.data ? shiftOn(day.data, s[k]) : shiftNow(now, s[k])])) as Record<ShiftKey, Occurrence>;
    const records: any[] = await Attendance.find({
      userId: req.userId,
      $or: [...SHIFTS.map((k) => ({ shift: k, day: occ[k].day })), ...(day.data ? [] : [{ openSince: { $ne: null }, closesAt: { $gt: now } }])],
    }).lean();
    // the times that applied that day, not the ones set since
    if (day.data)
      for (const k of SHIFTS) {
        const a = records.find((x) => x.shift === k);
        if (a) occ[k] = { day: a.day, startsAt: a.startsAt, endsAt: a.endsAt, closesAt: a.closesAt };
      }

    const shifts = SHIFTS.map((key) => {
      const o = occ[key];
      const rows = people.flatMap((u: any) => {
        const own = records.filter((a) => String(a.memberId) === String(u._id));
        const inIt = shiftOf(u) === key;
        const a = own.find((x) => x.shift === key && x.day === o.day);
        if (day.data) {
          // without a check-in only whoever belonged to the shift that day, up to its end
          const stint = stintIn(u, key, o);
          if (!a && !stint) return [];
          return [{ ...person(u), ...view((a ?? o) as Occurrence, a, now, s, stint?.from, isOff(u, o.day)), record: a ?? null }];
        }
        if (!inIt || u.active === false) return [];
        const shown = pick(own, key, o, now);
        return [{ ...person(u), ...view((shown ?? o) as Occurrence, shown, now, s, u.shiftSince, isOff(u, (shown ?? o).day)), record: shown }];
      });
      return { key, ...s[key], day: o.day, startsAt: o.startsAt, endsAt: o.endsAt, people: rows };
    });
    const shown = new Map(shifts.flatMap((x) => x.people.map((p) => [p.id, { a: p.record, active: p.status === "active" }] as const)));
    const wati = day.data ? null : await watiBoard(new Types.ObjectId(req.userId!), people, s, shown, now);
    res.json({
      today: dayOf(now), now, lateAfterMin: s.lateAfterMin, idleAfterMin: s.idleAfterMin, promiseAfterHours: s.promiseAfterHours,
      wati: wati?.summary ?? null,
      shifts: shifts.map((x) => ({ ...x, people: x.people.map(({ record: _, ...p }) => ({ ...p, places: day.data ? null : (people.find((u: any) => String(u._id) === p.id)?.places ?? {}), wati: wati?.views.get(p.id) ?? null })) })),
      unplaced: people.filter((u: any) => !shiftOf(u) && u.active !== false).map(person),
    });
  });

  /** who came, came late or didn't come, today and the two days before */
  r.get("/alerts", async (req, res) => {
    const now = new Date();
    const [all, s, me] = await Promise.all([everyone(req.userId!), settingsOf(req.userId!), User.findById(req.member!.id).select("teamAlertsSeenAt").lean()]);
    const people = all.filter((u) => String(u._id) !== req.member!.id); // nobody needs to hear about themselves
    const day = (back: number) => dayOf(new Date(now.getTime() - back * 24 * 3600_000));
    // tomorrow too: somebody may check in early for a shift that starts just after midnight
    const alerts = alertsOf(people, await entriesOf(req.userId!, people, s, day(2), day(-1), now), s);
    const seenAt = me?.teamAlertsSeenAt ?? null;
    res.json({ now, seenAt, unread: alerts.filter((x) => !seenAt || x.at > seenAt).length, alerts: alerts.slice(0, 100) });
  });
  /** `until`: the time of the list they looked at, so an alert that came in since stays new */
  r.post("/alerts/seen", async (req, res) => {
    const { until } = parseBody(z.object({ until: z.iso.datetime() }), req.body);
    await User.updateOne({ _id: req.member!.id }, { $max: { teamAlertsSeenAt: new Date(Math.min(Date.parse(until), Date.now())) } });
    res.json({ ok: true });
  });

  /** per person: when they arrive, how often they are late or don't come, hours */
  r.get("/summary", async (req, res) => {
    res.json(await summary(req.userId!, req.query));
  });
  /** the same in a few sentences, written by Claude */
  r.post("/summary/write", async (req, res) => {
    res.json(await writeSummary(req.userId!, await summary(req.userId!, req.body)));
  });

  r.put("/members/:id", async (req, res) => {
    const b = parseBody(
      z.object({ shift: z.enum(SHIFTS).nullable().optional(), daysOff: z.array(z.number().int().min(0).max(6)).max(6, "at least one working day").optional() }).refine((x) => x.shift !== undefined || x.daysOff, "nothing to change"),
      req.body,
    );
    const u = await personOf(req.userId!, req.params.id);
    if (b.daysOff) {
      const today = dayOf(new Date());
      const before = (u.toObject().offDays ?? []).filter((x: any) => x.from !== today);
      await User.updateOne({ _id: u._id }, { $set: { offDays: [...before, { from: today, days: [...new Set(b.daysOff)].sort() }] } });
    }
    if (b.shift === undefined) return void res.json({ ok: true });
    if (b.shift && u.active === false) throw new HttpError(400, "This login is turned off");
    const from = shiftOf(u);
    if (from === b.shift) return void res.json({ ok: true });
    const now = new Date();
    const history: any[] = [...(u.toObject().shiftHistory ?? []), ...(from && u.shiftSince && u.active !== false ? [{ shift: from, from: u.shiftSince, to: now }] : [])];
    // put back the same day (a wrong click): as if they had never left
    const last = b.shift ? [...history].reverse().find((x) => x.shift === b.shift && now.getTime() - x.to.getTime() < 12 * 3600_000 && !(u.onSince && u.onSince > x.to)) : null;
    const since = b.shift ? (last?.from ?? now) : null;
    await User.updateOne({ _id: u._id }, { $set: { shift: b.shift!, shiftSince: since, shiftHistory: history.filter((x) => x !== last) } });

    // at work, and the other shift is running: they go on in that one
    const open = await openOf(u._id);
    if (b.shift && open.some((a) => isWorking(a, now) && a.shift !== b.shift)) {
      const s = await settingsOf(req.userId!);
      const o = shiftNow(now, s[b.shift]);
      if (now >= o.startsAt && now < o.endsAt) await startWork(req.userId!, String(u._id), open, b.shift, o, now, s, now, isOff(u, o.day));
    }
    res.json({ ok: true });
  });

  r.put("/settings", async (req, res) => {
    const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use a time like 09:00");
    const times = z.object({ start: time, end: time }).refine((t) => minutesLong(t) >= 60 && minutesLong(t) <= 16 * 60, "a shift lasts 1 to 16 hours");
    const b = parseBody(z.object({ morning: times, evening: times, lateAfterMin: z.number().int().min(0).max(120), idleAfterMin: z.number().int().min(3).max(240).optional(), promiseAfterHours: z.number().min(1).max(72).optional() }), req.body);
    await TeamSettings.updateOne({ userId: req.userId }, { $set: b }, { upsert: true });
    res.json({ ok: true });
  });

  return r;
}
