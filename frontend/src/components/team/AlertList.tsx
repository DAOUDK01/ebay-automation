import { ALERT_LED, alertText } from "@/lib/alerts";
import { timeAgo } from "@/lib/api";
import type { TeamAlert } from "@/lib/team";
import { cx } from "@/components/ui";
import { PlaceText } from "./bits";

/** `newSince`: later ones are marked as new; undefined = mark none */
export function AlertList({ alerts, newSince, empty }: { alerts: TeamAlert[]; newSince?: string | null; empty: string }) {
  if (!alerts.length) return <p className="px-5 py-6 text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-900/5">
      {alerts.map((a) => {
        const isNew = newSince !== undefined && (!newSince || a.at > newSince);
        return (
          <li key={a.id} className={cx("flex gap-3 px-5 py-3 text-sm", isNew && "bg-brand-50/60")}>
            <span aria-hidden className={cx("led mt-1.5", ALERT_LED[a.kind])} />
            <div className="min-w-0 flex-1">
              <p className="text-slate-800">
                {alertText(a)} {isNew && <span className="sr-only">(new)</span>}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {timeAgo(a.at)}
                {(a.kind === "in" || a.kind === "late_in") && (
                  <>
                    {" · "}
                    <PlaceText place={a.place} error={a.placeError} since={a.at} />
                  </>
                )}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
