import { clock, duration, SHIFT_LABEL, type TeamAlert } from "./team";

export function alertText(a: TeamAlert): string {
  const shift = SHIFT_LABEL[a.shift].toLowerCase();
  if (a.kind === "in") return `${a.name} checked in at ${clock(a.at)}`;
  if (a.kind === "late_in") return `${a.name} checked in at ${clock(a.at)}, ${duration(a.lateMin)} late`;
  if (a.kind === "not_in") return `${a.name} hasn't checked in. The ${shift} started at ${clock(a.startsAt)}`;
  return `${a.name} didn't come to the ${shift}`;
}
export const ALERT_LED: Record<TeamAlert["kind"], string> = { in: "text-emerald-500", late_in: "text-amber-500", not_in: "text-rose-500", missed: "text-rose-500" };
