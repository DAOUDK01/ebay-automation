export type ShiftKey = "morning" | "evening";
export const SHIFT_LABEL: Record<ShiftKey, string> = { morning: "Morning shift", evening: "Evening shift" };

/** see backend team/shifts.ts */
export type ShiftStatus = "active" | "out" | "no_checkout" | "upcoming" | "due" | "late" | "missed";

export interface Attendance {
  status: ShiftStatus;
  checkInAt: string | null;
  checkOutAt: string | null;
  periods: { in: string; out: string | null }[];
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

/** "5:02 PM" in Pakistan, wherever the reader is */
export const clock = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit" }).format(new Date(d)) : "—");
/** "Thu, Dec 31" for "2026-12-31" */
export const dayLabel = (day: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(day));
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
/** "7 h 05 min" */
export const duration = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`);
