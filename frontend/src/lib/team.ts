export type ShiftKey = "morning" | "evening";
export const SHIFT_LABEL: Record<ShiftKey, string> = { morning: "Morning shift", evening: "Evening shift" };

/** see backend team/shifts.ts */
export type ShiftStatus = "active" | "out" | "no_checkout" | "upcoming" | "due" | "late" | "missed" | "off";

/** where somebody was when they checked in; `accuracy` in metres */
export interface Place {
  lat: number;
  lng: number;
  accuracy: number;
  at: string;
}
export type PlaceError = "denied" | "unavailable";
export interface Period {
  in: string;
  out: string | null;
  place?: Place;
  placeError?: PlaceError;
}

export interface Attendance {
  status: ShiftStatus;
  checkInAt: string | null;
  checkOutAt: string | null;
  periods: Period[];
  lateMin: number;
  workedMin: number;
  lastSeenAt: string | null;
}
export interface TeamPerson {
  id: string;
  name: string;
  email: string;
  admin: boolean;
  /** false: the login is turned off */
  on: boolean;
  shift: ShiftKey | null;
  /** 0 = Sunday */
  daysOff: number[];
}
export interface Shift {
  key: ShiftKey;
  start: string;
  end: string;
  day: string;
  startsAt: string;
  endsAt: string;
  people: (TeamPerson & Attendance)[];
}
export interface TeamBoard {
  today: string;
  now: string;
  lateAfterMin: number;
  shifts: Shift[];
  unplaced: TeamPerson[];
}
export type MyShift = { shift: null } | ({ shift: { key: ShiftKey; startsAt: string; endsAt: string }; /** the shift they can go on in, without checking out first */ next: ShiftKey | null } & Attendance);

export interface TeamAlert {
  id: string;
  kind: "in" | "late_in" | "not_in" | "missed";
  name: string;
  shift: ShiftKey;
  at: string;
  startsAt: string;
  lateMin: number;
  place: Place | null;
  placeError: PlaceError | "";
}
export interface TeamAlerts {
  now: string;
  unread: number;
  seenAt: string | null;
  alerts: TeamAlert[];
}

export type DayResult = "on_time" | "late" | "missed" | "off";
export interface AttendanceSummary {
  expected: number;
  present: number;
  onTime: number;
  late: number;
  missed: number;
  avgLateMin: number;
  usualArrival: string | null;
  workedMin: number;
  noCheckout: number;
  noPlace: number;
  verdict: "good" | "fair" | "late" | "absent" | "early";
  days: {
    day: string;
    shift: ShiftKey;
    result: DayResult;
    startsAt: string;
    checkInAt: string | null;
    checkOutAt: string | null;
    lateMin: number;
    workedMin: number;
    noCheckout: boolean;
    place: Place | null;
    placeError: PlaceError | "";
  }[];
}
export interface TeamSummary {
  from: string;
  to: string;
  lateAfterMin: number;
  people: ({ id: string; name: string; on: boolean; shift: ShiftKey | null; daysOff: number[] } & AttendanceSummary)[];
}
export const RESULT: Record<DayResult, { label: string; color: string }> = {
  on_time: { label: "On time", color: "bg-emerald-500" },
  late: { label: "Late", color: "bg-amber-400" },
  missed: { label: "Didn't come", color: "bg-rose-500" },
  off: { label: "Day off", color: "bg-slate-200" },
};
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** the date in Pakistan now */
export const todayPk = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
/** "8:57 AM" for "08:57" */
export const clockText = (t: string) => `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(3)} ${Number(t.slice(0, 2)) < 12 ? "AM" : "PM"}`;

/** "5:02 PM" in Pakistan, wherever the reader is */
export const clock = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit" }).format(new Date(d)) : "—");
/** "Thu, Dec 31" for "2026-12-31" */
export const dayLabel = (day: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(day));
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
/** "7 h 05 min" */
export const duration = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`);
