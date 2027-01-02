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
/** the newest place of a device; `error`: since `errorAt` it can't tell any more, and the place, if any, is older */
export type LastPlace = Partial<Place> & { error?: PlaceError; errorAt?: string };
export type Places = { phone?: LastPlace; computer?: LastPlace };
export interface Period {
  in: string;
  out: string | null;
  place?: Place;
  placeError?: PlaceError;
  device?: "phone" | "computer";
}

/** see backend team/wati.ts */
export interface WatiActivity {
  /** null: not checked in */
  state: "working" | "quiet" | "idle" | "unlinked" | "unknown" | null;
  lastAt: string | null;
  lastReplyAt: string | null;
  lastOpenedAt: string | null;
  lastOpenedName: string;
  lastCallAt: string | null;
  replies: number;
  customers: number;
  unread: number;
  waiting: number;
  waitingSince: string | null;
  promised: number;
  promisedDue: number;
}
/** a customer who was told "we will let you know" and heard nothing since */
export interface Promised {
  id: string;
  memberId: string | null;
  by: string;
  name: string;
  phone: string;
  customerId: string | null;
  chatLink: string;
  text: string;
  promisedAt: string;
  lastAt: string;
  dueAt: string;
  due: boolean;
}
export interface Promises {
  now: string;
  afterHours: number;
  promises: Promised[];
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
  /** what they end their WATI messages with */
  codes: string[];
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
  people: (TeamPerson & Attendance & { /** null on a past day */ wati: WatiActivity | null; places: Places | null })[];
}
export interface TeamBoard {
  today: string;
  now: string;
  lateAfterMin: number;
  idleAfterMin: number;
  promiseAfterHours: number;
  /** null on a past day */
  wati: {
    /** false: WATI isn't telling the Hub about replies */
    connected: boolean;
    lastReplyAt: string | null;
    /** WATI names that answer customers and belong to no login */
    strangers: { name: string; lastReplyAt: string }[];
    /** written on a shared WATI login in the last day without a code word: nobody's */
    unsigned: { name: string; count: number }[];
    unassigned: { unread: number; waiting: number } | null;
    unread: number;
    waiting: number;
    promised: number;
    promisedDue: number;
  } | null;
  shifts: Shift[];
  unplaced: TeamPerson[];
}
export type MyShift = { codes: string[] } & ({ shift: null } | ({ shift: { key: ShiftKey; startsAt: string; endsAt: string }; /** the shift they can go on in, without checking out first */ next: ShiftKey | null; places: Places } & Attendance));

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
