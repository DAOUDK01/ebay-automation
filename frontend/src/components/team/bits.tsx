import { ExternalLink } from "lucide-react";
import { cx } from "@/components/ui";
import { timeAgo } from "@/lib/api";
import { clock, dayLabel, duration, RESULT, type AttendanceSummary, type LastPlace, type Period, type Place, type PlaceError, type ShiftStatus, type WatiActivity } from "@/lib/team";

export const STATUS: Record<ShiftStatus, { label: string; led: string; text: string; /** behind the name on their card */ shade: string }> = {
  active: { label: "Active", led: "text-emerald-500", text: "text-emerald-700", shade: "bg-emerald-50 border-emerald-200" },
  out: { label: "Checked out", led: "text-slate-400", text: "text-slate-600", shade: "bg-slate-100 border-slate-200" },
  no_checkout: { label: "Didn't check out", led: "text-amber-500", text: "text-amber-700", shade: "bg-amber-50 border-amber-200" },
  upcoming: { label: "Not started", led: "text-slate-300", text: "text-slate-600", shade: "bg-slate-100 border-slate-200" },
  due: { label: "Expected now", led: "text-sky-500", text: "text-sky-700", shade: "bg-sky-50 border-sky-200" },
  late: { label: "Not checked in", led: "text-rose-500", text: "text-rose-700", shade: "bg-rose-50 border-rose-200" },
  missed: { label: "Didn't come", led: "text-rose-500", text: "text-rose-700", shade: "bg-rose-50 border-rose-200" },
  off: { label: "Day off", led: "text-slate-300", text: "text-slate-600", shade: "bg-slate-100 border-slate-200" },
};
/** who needs attention first */
export const ORDER: ShiftStatus[] = ["late", "missed", "due", "active", "no_checkout", "out", "upcoming", "off"];

type Looks = (typeof STATUS)[ShiftStatus];
type Watched = { status: ShiftStatus; periods: Period[]; wati: WatiActivity | null };

/** minutes since they last did something in WATI, or since they came in */
export const quietMin = (p: Watched) => Math.max(0, Math.floor((Date.now() - Math.max(Date.parse(p.wati?.lastAt ?? "") || 0, Date.parse(p.periods.at(-1)?.in ?? "") || 0)) / 60_000));

/** their status, and for those who are checked in whether they are working */
export function looksOf(p: Watched): Looks {
  if (p.status !== "active") return STATUS[p.status];
  if (p.wati?.state === "idle") return { ...STATUS.no_checkout, label: `Not active, ${duration(quietMin(p))}` };
  if (p.wati?.state === "quiet") return { ...STATUS.active, label: "Active, nobody waiting" };
  if (p.wati?.state === "unlinked") return { ...STATUS.no_checkout, label: "Not seen in WATI yet" };
  return p.wati?.state === "unknown" ? { ...STATUS.active, label: "Checked in" } : STATUS.active;
}

/** the lamp of a status; grey ones don't shine */
export const Led = ({ status, looks = STATUS[status] }: { status: ShiftStatus; looks?: Looks }) => <span aria-hidden className={cx("led", looks.led, looks.led.includes("slate") && "led-off")} />;

const within = (m: number) => (m < 1000 ? `within ${Math.max(1, Math.round(m))} m` : `only roughly, within ${Math.round(m / 1000)} km`);

/** opens the place on Google Maps; nothing is sent there before the click */
export const PlaceLink = ({ place }: { place: Place }) => (
  <a href={`https://www.google.com/maps?q=${place.lat},${place.lng}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline">
    Map ({within(place.accuracy)}) <ExternalLink className="h-3 w-3" />
  </a>
);

/** for the admin: where they checked in, or why that isn't known */
export function PlaceText({ place, error, since }: { place?: Place | null; error?: PlaceError | ""; /** the check-in it belongs to */ since?: string | null }) {
  if (place)
    return (
      <span>
        <PlaceLink place={place} />
        {since && Date.parse(place.at) - Date.parse(since) > 10 * 60_000 && ` · shared later, at ${clock(place.at)}`}
      </span>
    );
  return <span className={error ? "text-amber-700" : "text-slate-500"}>{error === "denied" ? "Didn't allow location" : error ? "Location not found" : "Not shared"}</span>;
}

/** where a device is now, or last was, while they were checked in */
export function LastPlaceText({ p, working }: { p?: LastPlace; working: boolean }) {
  if (!p) return <span className="text-slate-500">Not shared yet</span>;
  const old = !!p.at && Date.now() - Date.parse(p.at) > 20 * 60_000;
  return (
    <span className="text-right">
      {p.at && (
        <>
          <PlaceLink place={p as Place} />
          <span className={cx("block text-xs", working && old ? "text-amber-700" : "text-slate-500")}>{timeAgo(p.at)}</span>
        </>
      )}
      {p.error && <span className="block text-xs text-amber-700">{p.error === "denied" ? "Location blocked" : "Location not found"}, {timeAgo(p.errorAt)}</span>}
    </span>
  );
}

/** one small bar per day, oldest first */
export const DayStrip = ({ days }: { days: AttendanceSummary["days"] }) => (
  <span className="flex flex-wrap items-end gap-[3px] sm:gap-0.5" role="img" aria-label={days.map((d) => `${dayLabel(d.day)}: ${RESULT[d.result].label}`).join(", ")}>
    {days.map((d) => (
      <span key={d.day} title={`${dayLabel(d.day)}: ${RESULT[d.result].label}${d.checkInAt ? `, ${clock(d.checkInAt)}` : ""}`} className={cx("h-5 w-1 rounded-full", RESULT[d.result].color)} />
    ))}
  </span>
);
export const DayLegend = () => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
    {Object.values(RESULT).map((r) => (
      <span key={r.label} className="flex items-center gap-1.5">
        <span aria-hidden className={cx("h-3 w-1.5 rounded-full", r.color)} /> {r.label}
      </span>
    ))}
  </div>
);
