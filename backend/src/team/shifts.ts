/**
 * The two shifts and their working days. All shift times are Pakistan time (UTC+5, no summer time).
 * The evening shift crosses midnight: what happens at 1 AM belongs to the day the shift started.
 */
export const SHIFTS = ["morning", "evening"] as const;
export type ShiftKey = (typeof SHIFTS)[number];
export interface ShiftTimes {
  start: string; // "09:00"
  end: string; // "17:00"; at or before the start = the next day
}
export const DEFAULT_TIMES: Record<ShiftKey, ShiftTimes> = { morning: { start: "09:00", end: "17:00" }, evening: { start: "17:00", end: "02:00" } };

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** after this long past the end, somebody who doesn't use the Hub any more has forgotten to check out */
const FORGOT_AFTER = 2 * HOUR;
const FORGOT_IDLE = HOUR / 2;

/** the date in Pakistan, "2026-12-31" */
export const dayOf = (at: Date) => new Date(at.getTime() + 5 * HOUR).toISOString().slice(0, 10);

export const minutesLong = (t: ShiftTimes) => {
  const min = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  return (min(t.end) - min(t.start) + 1440) % 1440;
};

export interface Occurrence {
  day: string;
  startsAt: Date;
  endsAt: Date;
  /** the next working day takes over here: halfway between this end and the next start */
  closesAt: Date;
}

/** the shift that starts on `day` */
export function shiftOn(day: string, t: ShiftTimes): Occurrence {
  const starts = Date.parse(`${day}T${t.start}:00+05:00`);
  const long = minutesLong(t) * 60_000;
  return { day, startsAt: new Date(starts), endsAt: new Date(starts + long), closesAt: new Date(starts + long + (DAY - long) / 2) };
}

/** the shift that `now` belongs to: running, just over, or the next one to come */
export function shiftNow(now: Date, t: ShiftTimes): Occurrence {
  for (const back of [1, 0]) {
    const o = shiftOn(dayOf(new Date(now.getTime() - back * DAY)), t);
    if (now < o.closesAt) return o;
  }
  return shiftOn(dayOf(new Date(now.getTime() + DAY)), t);
}

export interface Attended {
  periods: { in: Date; out?: Date | null }[];
  openSince?: Date | null;
  lastSeenAt?: Date | null;
  endsAt: Date;
  closesAt: Date;
}

/** checked in and not out, and not simply forgotten */
export function isWorking(a: Attended, now: Date): boolean {
  if (!a.openSince || now >= a.closesAt) return false;
  const quiet = now.getTime() - (a.lastSeenAt ?? a.openSince).getTime();
  return now.getTime() < a.endsAt.getTime() + FORGOT_AFTER || quiet < FORGOT_IDLE;
}

export type Status =
  | "active" // checked in
  | "out" // checked out
  | "no_checkout" // forgot to check out
  | "upcoming" // the shift hasn't started
  | "due" // it has just started
  | "late" // it has started and they aren't in
  | "missed"; // it is over and they never came in

/** `since`: when they were put in this shift. Nobody is late for a shift they weren't in yet. */
export function statusOf(o: Occurrence, a: Attended | null | undefined, now: Date, lateAfterMin: number, since?: Date | null): Status {
  if (a) return isWorking(a, now) ? "active" : a.periods.at(-1)?.out ? "out" : "no_checkout";
  if (now < o.startsAt || (since && since >= o.endsAt)) return "upcoming";
  if (now >= o.endsAt) return "missed";
  return minutesLate(o, now, lateAfterMin, since) ? "late" : "due";
}

/** 0 within the allowed minutes */
export function minutesLate(o: Occurrence, checkIn: Date, lateAfterMin: number, since?: Date | null): number {
  if (since && since >= o.endsAt) return 0;
  const from = Math.max(o.startsAt.getTime(), since?.getTime() ?? 0);
  const min = Math.floor((checkIn.getTime() - from) / 60_000);
  return min > lateAfterMin ? min : 0;
}

/** Minutes between check-ins and check-outs. A forgotten check-out counts for nothing: nobody knows when they left. */
export function minutesWorked(a: Attended, now: Date): number {
  const working = isWorking(a, now);
  const ms = a.periods.reduce((sum, p, i) => sum + Math.max(0, (p.out ?? (working && i === a.periods.length - 1 ? now : p.in)).getTime() - p.in.getTime()), 0);
  return Math.floor(ms / 60_000);
}

/** "7 h 05 min" */
export const duration = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
