/** Who should have worked when, and what became of it: the alerts, the summary and the dashboard all read this. */
import { Attendance, TeamSettings } from "./models";
import { DEFAULT_TIMES, SHIFTS, minutesWorked, shiftOn, statusOf, type Occurrence, type ShiftKey, type ShiftTimes, type Status } from "./shifts";

const DAY = 24 * 3600_000;

export interface Settings extends Record<ShiftKey, ShiftTimes> {
  lateAfterMin: number;
  idleAfterMin: number;
  promiseAfterHours: number;
}
export async function settingsOf(businessId: string): Promise<Settings> {
  const s: any = await TeamSettings.findOne({ userId: businessId }).lean();
  return { morning: s?.morning ?? DEFAULT_TIMES.morning, evening: s?.evening ?? DEFAULT_TIMES.evening, lateAfterMin: s?.lateAfterMin ?? 10, idleAfterMin: s?.idleAfterMin ?? 10, promiseAfterHours: s?.promiseAfterHours ?? 5 };
}
export const shiftOf = (u: any): ShiftKey | null => (SHIFTS.includes(u?.shift) ? u.shift : null);

/** when somebody was in which shift; `to` null = still */
export const stints = (u: any): { shift: ShiftKey; from: Date; to: Date | null }[] => [
  ...(u.shiftHistory ?? []),
  ...(shiftOf(u) && u.active !== false && u.shiftSince ? [{ shift: u.shift, from: u.shiftSince, to: null }] : []),
];
/** The shift they belonged to for all of it. Somebody moved away before its end wasn't absent. */
export const stintIn = (u: any, shift: ShiftKey, o: Occurrence) => stints(u).find((x) => x.shift === shift && x.from < o.endsAt && (!x.to || x.to >= o.endsAt));

/** Weekly days off (0 = Sunday) as they applied on `day`. The first ones entered count for the time before, too. */
export function daysOffOn(u: any, day: string): number[] {
  const list: { from: string; days: number[] }[] = u?.offDays ?? [];
  return [...((list.filter((x) => x.from <= day).at(-1) ?? list[0])?.days ?? [])];
}
export const isOff = (u: any, day: string) => daysOffOn(u, day).includes(new Date(day).getUTCDay());

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface Entry {
  day: string;
  shift: ShiftKey;
  o: Occurrence;
  /** their attendance record, if they came */
  a: any | null;
  status: Status | "off";
  /** when they were put in the shift */
  since?: Date;
}

/** every shift each person had or worked between two days */
export async function entriesOf(businessId: string, people: any[], s: Settings, from: string, to: string, now: Date): Promise<Map<string, Entry[]>> {
  const records: any[] = await Attendance.find({ userId: businessId, day: { $gte: from, $lte: to } }).lean();
  const key = (...x: unknown[]) => x.join("|");
  const own = new Map(records.map((a) => [key(a.memberId, a.day, a.shift), a]));
  // the times that applied on a past day, not the ones set since; the current shift goes by the settings, like the board
  const times = new Map(records.map((a) => [key(a.day, a.shift), { day: a.day, startsAt: a.startsAt, endsAt: a.endsAt, closesAt: a.closesAt } as Occurrence]));
  const days = daysBetween(from, to);
  return new Map(
    people.map((u) => {
      const list: Entry[] = [];
      for (const day of days)
        for (const shift of SHIFTS) {
          const a = own.get(key(u._id, day, shift)) ?? null;
          const cur = shiftOn(day, s[shift]);
          const o: Occurrence = a ?? (now < cur.closesAt ? cur : (times.get(key(day, shift)) ?? cur));
          const stint = stintIn(u, shift, o);
          // put in the shift while it was running: nobody expected them that day
          if (!a && !(stint && stint.from <= o.startsAt)) continue;
          list.push({ day, shift, o, a, since: stint?.from, status: !a && isOff(u, day) ? "off" : statusOf(o, a, now, s.lateAfterMin, stint?.from) });
        }
      return [String(u._id), list] as const;
    }),
  );
}

// ---------------------------------------------------------------- alerts

export interface TeamAlert {
  id: string;
  kind: "in" | "late_in" | "not_in" | "missed";
  memberId: string;
  name: string;
  shift: ShiftKey;
  day: string;
  at: Date;
  startsAt: Date;
  lateMin: number;
  place: any | null;
  placeError: string;
}

/** Worked out from the check-ins each time, so an alert can't be sent twice or go stale. Newest first. */
export function alertsOf(people: any[], entries: Map<string, Entry[]>, s: Settings): TeamAlert[] {
  const out: TeamAlert[] = [];
  for (const u of people)
    for (const e of entries.get(String(u._id)) ?? []) {
      const base = { memberId: String(u._id), name: u.name || u.email, shift: e.shift, day: e.day, startsAt: e.o.startsAt };
      const id = `${u._id}:${e.day}:${e.shift}`;
      const first = e.a?.periods[0];
      if (first) out.push({ ...base, id: `${id}:in`, kind: e.a.lateMin ? "late_in" : "in", at: first.in, lateMin: e.a.lateMin, place: first.place ?? null, placeError: first.placeError ?? "" });
      else if (e.status === "late" || e.status === "missed") {
        const from = Math.max(e.o.startsAt.getTime(), e.since?.getTime() ?? 0);
        const at = new Date(Math.min(from + (s.lateAfterMin + 1) * 60_000, e.o.endsAt.getTime()));
        out.push({ ...base, id: `${id}:absent`, kind: e.status === "late" ? "not_in" : "missed", at, lateMin: 0, place: null, placeError: "" });
      }
    }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}

// ---------------------------------------------------------------- summary

/** below this many shifts a percentage says nothing */
const ENOUGH = 3;
export type Verdict = "good" | "fair" | "late" | "absent" | "early";

/** on time in 9 of 10 shifts = good, 7 of 10 = fair, else whichever happened more */
export function verdictOf(x: { expected: number; late: number; missed: number }): Verdict {
  if (x.expected < ENOUGH) return "early";
  const onTime = (x.expected - x.late - x.missed) / x.expected;
  return onTime >= 0.9 ? "good" : onTime >= 0.7 ? "fair" : x.missed > x.late ? "absent" : "late";
}

export function summaryOf(entries: Entry[], now: Date) {
  const byDay = new Map<string, Entry[]>();
  // a shift that isn't over and that they haven't come to yet says nothing so far
  for (const e of entries) if (e.a || e.status === "missed" || e.status === "off") byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);

  const days = [...byDay].map(([day, list]) => {
    const came = list.filter((e) => e.a).sort((x, y) => x.a.periods[0].in - y.a.periods[0].in);
    const e = came[0] ?? list.find((x) => x.status === "missed") ?? list[0];
    return {
      day,
      shift: e.shift,
      /** how the day counts */
      result: (came.length ? (e.a.lateMin ? "late" : "on_time") : e.status === "missed" ? "missed" : "off") as "on_time" | "late" | "missed" | "off",
      startsAt: e.o.startsAt,
      checkInAt: (e.a?.periods[0].in ?? null) as Date | null,
      checkOutAt: (came.at(-1)?.a.periods.at(-1)?.out ?? null) as Date | null,
      lateMin: (e.a?.lateMin ?? 0) as number,
      workedMin: came.reduce((n, x) => n + minutesWorked(x.a, now), 0),
      noCheckout: came.some((x) => x.status === "no_checkout" || x.a.periods.slice(0, -1).some((p: any) => !p.out)),
      place: e.a?.periods[0].place ?? null,
      placeError: (e.a?.periods[0].placeError ?? "") as string,
    };
  });
  const count = (r: string) => days.filter((d) => d.result === r).length;
  const late = count("late");
  const missed = count("missed");
  const expected = count("on_time") + late + missed;
  // the usual arrival in the shift they are in now: the middle one, so a single bad day doesn't move it
  const lastShift = days.filter((d) => d.checkInAt).at(-1)?.shift;
  const arrivals = days
    .filter((d) => d.checkInAt && d.shift === lastShift)
    .map((d) => Math.round((d.checkInAt!.getTime() - Date.parse(`${d.day}T00:00:00+05:00`)) / 60_000))
    .sort((a, b) => a - b);
  const usual = arrivals.length ? arrivals[Math.floor((arrivals.length - 1) / 2)] : null;
  return {
    expected,
    present: expected - missed,
    onTime: count("on_time"),
    late,
    missed,
    avgLateMin: late ? Math.round(days.reduce((n, d) => n + d.lateMin, 0) / late) : 0,
    /** "08:57" in Pakistan */
    usualArrival: usual === null ? null : `${String(Math.floor((((usual % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((usual % 60) + 60) % 60).padStart(2, "0")}`,
    workedMin: days.reduce((n, d) => n + d.workedMin, 0),
    noCheckout: days.filter((d) => d.noCheckout).length,
    noPlace: days.filter((d) => d.placeError).length,
    verdict: verdictOf({ expected, late, missed }),
    days,
  };
}
