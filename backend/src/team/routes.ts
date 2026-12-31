/** Shifts and attendance: admins place people in a shift and see who is in, everybody checks in and out for themselves. */
import { Router } from "express";
import { z } from "zod";
import { isAdmin } from "../lib/access";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { everyone, personOf } from "../routes/users";
import { Attendance, TeamSettings } from "./models";
import { DEFAULT_TIMES, SHIFTS, dayOf, isWorking, minutesLate, minutesLong, minutesWorked, shiftNow, shiftOn, statusOf, type Occurrence, type ShiftKey, type ShiftTimes } from "./shifts";

interface Settings extends Record<ShiftKey, ShiftTimes> {
  lateAfterMin: number;
}
async function settingsOf(businessId: string): Promise<Settings> {
  const s: any = await TeamSettings.findOne({ userId: businessId }).lean();
  return { morning: s?.morning ?? DEFAULT_TIMES.morning, evening: s?.evening ?? DEFAULT_TIMES.evening, lateAfterMin: s?.lateAfterMin ?? 10 };
}
const shiftOf = (u: any): ShiftKey | null => (SHIFTS.includes(u?.shift) ? u.shift : null);

/** how somebody is doing in this shift, for the board and for themselves */
function view(o: Occurrence, a: any, now: Date, s: Settings, since?: Date | null) {
  return {
    status: statusOf(o, a, now, s.lateAfterMin, since),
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
async function startWork(businessId: string, memberId: string, open: any[], shift: ShiftKey, o: Occurrence, now: Date, s: Settings, since?: Date | null) {
  for (const a of open) await close(a, isWorking(a, now) ? now : null);
  try {
    // of two clicks at once the second finds it open, tries to insert, and stops at the unique index
    await Attendance.updateOne(
      { memberId, day: o.day, shift, openSince: null },
      {
        $setOnInsert: { userId: businessId, startsAt: o.startsAt, endsAt: o.endsAt, closesAt: o.closesAt, lateMin: minutesLate(o, now, s.lateAfterMin, since) },
        $push: { periods: { in: now, out: null } },
        $set: { openSince: now, lastSeenAt: now },
      },
      { upsert: true },
    );
  } catch (e: any) {
    if (e?.code !== 11000) throw e;
  }
}

/** when somebody was in which shift; `to` null = still */
const stints = (u: any): { shift: ShiftKey; from: Date; to: Date | null }[] => [
  ...(u.shiftHistory ?? []),
  ...(shiftOf(u) && u.active !== false && u.shiftSince ? [{ shift: u.shift, from: u.shiftSince, to: null }] : []),
];

export function teamRouter() {
  const r = Router();

  // ------------------------------------------------------------- everybody, about themselves
  async function mine(req: any) {
    const now = new Date();
    const [u, s] = await Promise.all([User.findById(req.member.id).select("shift shiftSince").lean(), settingsOf(req.userId)]);
    const shift = shiftOf(u);
    const o = shift ? shiftNow(now, s[shift]) : null;
    // one query: read apart, a click in between could show the same record both open and closed
    const records = await Attendance.find({ memberId: req.member.id, $or: [{ openSince: { $ne: null } }, ...(o ? [{ day: o.day, shift: shift! }] : [])] }).lean<any[]>();
    const open = records.filter((x) => x.openSince);
    const a = pick(records, shift, o, now);
    const goOn = canGoOn(a, shift, o, now);
    // checked in, then taken out of the shift: they can still check out
    const at = a ? { key: a.shift, startsAt: a.startsAt, endsAt: a.endsAt } : o && { key: shift, startsAt: o.startsAt, endsAt: o.endsAt };
    return { now, s, u, shift, o, a, open, goOn, json: { shift: at, ...(at ? { ...view((a ?? o) as Occurrence, a, now, s, u?.shiftSince), next: goOn ? shift : null } : {}) } };
  }
  r.get("/me", async (req, res) => {
    res.json((await mine(req)).json);
  });

  r.post("/me/check-in", async (req, res) => {
    const { now, s, u, shift, o, a, open, goOn } = await mine(req);
    if (!shift || !o) throw new HttpError(400, "You aren't in a shift yet. Ask an admin to add you.");
    if (goOn || !(a && isWorking(a, now))) await startWork(req.userId!, req.member!.id, open, shift, o, now, s, u?.shiftSince);
    res.json((await mine(req)).json);
  });

  r.post("/me/check-out", async (req, res) => {
    const now = new Date();
    const working = (await openOf(req.member!.id)).filter((a) => isWorking(a, now));
    for (const a of working) await close(a, now);
    res.json({ ...(await mine(req)).json, closedAt: working.length ? now : null });
  });

  /** the page calls this at most once a minute, after mouse or keyboard use */
  r.post("/me/seen", async (req, res) => {
    const now = new Date();
    // a forgotten one must not come back to life
    const working = (await openOf(req.member!.id)).filter((a) => isWorking(a, now));
    if (working.length) await Attendance.updateMany({ _id: { $in: working.map((a) => a._id) }, openSince: { $ne: null } }, { $set: { lastSeenAt: now } });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------- admins (lib/access.ts keeps members out)
  /** both shifts as they are now, or as they were on ?day=2026-12-31 */
  r.get("/", async (req, res) => {
    const now = new Date();
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d))).optional().safeParse(req.query.day || undefined);
    if (!day.success) throw new HttpError(400, "day: use a date like 2026-12-31");
    const [people, s] = await Promise.all([everyone(req.userId!), settingsOf(req.userId!)]);
    const person = (u: any) => ({ id: String(u._id), name: u.name || u.email, email: u.email, admin: isAdmin(u), on: u.active !== false, shift: shiftOf(u) });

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
          const stint = stints(u).find((x) => x.shift === key && x.from < o.endsAt && (!x.to || x.to >= o.endsAt));
          if (!a && !stint) return [];
          return [{ ...person(u), ...view((a ?? o) as Occurrence, a, now, s, stint?.from) }];
        }
        if (!inIt || u.active === false) return [];
        const shown = pick(own, key, o, now);
        return [{ ...person(u), ...view((shown ?? o) as Occurrence, shown, now, s, u.shiftSince) }];
      });
      return { key, ...s[key], day: o.day, startsAt: o.startsAt, endsAt: o.endsAt, people: rows };
    });
    res.json({ today: dayOf(now), now, lateAfterMin: s.lateAfterMin, shifts, unplaced: people.filter((u: any) => !shiftOf(u) && u.active !== false).map(person) });
  });

  r.put("/members/:id", async (req, res) => {
    const b = parseBody(z.object({ shift: z.enum(SHIFTS).nullable() }), req.body);
    const u = await personOf(req.userId!, req.params.id);
    if (b.shift && u.active === false) throw new HttpError(400, "This login is turned off");
    const from = shiftOf(u);
    if (from === b.shift) return void res.json({ ok: true });
    const now = new Date();
    const history: any[] = [...(u.toObject().shiftHistory ?? []), ...(from && u.shiftSince && u.active !== false ? [{ shift: from, from: u.shiftSince, to: now }] : [])];
    // put back the same day (a wrong click): as if they had never left
    const last = b.shift ? [...history].reverse().find((x) => x.shift === b.shift && now.getTime() - x.to.getTime() < 12 * 3600_000 && !(u.onSince && u.onSince > x.to)) : null;
    const since = b.shift ? (last?.from ?? now) : null;
    await User.updateOne({ _id: u._id }, { $set: { shift: b.shift, shiftSince: since, shiftHistory: history.filter((x) => x !== last) } });

    // at work, and the other shift is running: they go on in that one
    const open = await openOf(u._id);
    if (b.shift && open.some((a) => isWorking(a, now) && a.shift !== b.shift)) {
      const s = await settingsOf(req.userId!);
      const o = shiftNow(now, s[b.shift]);
      if (now >= o.startsAt && now < o.endsAt) await startWork(req.userId!, String(u._id), open, b.shift, o, now, s, now);
    }
    res.json({ ok: true });
  });

  r.put("/settings", async (req, res) => {
    const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use a time like 09:00");
    const times = z.object({ start: time, end: time }).refine((t) => minutesLong(t) >= 60 && minutesLong(t) <= 16 * 60, "a shift lasts 1 to 16 hours");
    const b = parseBody(z.object({ morning: times, evening: times, lateAfterMin: z.number().int().min(0).max(120) }), req.body);
    await TeamSettings.updateOne({ userId: req.userId }, { $set: b }, { upsert: true });
    res.json({ ok: true });
  });

  return r;
}
