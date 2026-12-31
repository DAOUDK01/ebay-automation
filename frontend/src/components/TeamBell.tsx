"use client";
import { Bell } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { alertText } from "@/lib/alerts";
import { api, fetcher } from "@/lib/api";
import { live } from "@/lib/live";
import type { TeamAlerts } from "@/lib/team";
import { AlertList } from "./team/AlertList";
import { toast } from "./toast";
import { cx } from "./ui";

/** Alerts this tab has had already. Outside the component: every section has its own page frame. */
let known: Set<string> | null = null;

const canNotify = () => typeof Notification !== "undefined";

/** For admins: who checked in, came late or didn't come. New ones also show as a message, and on the desktop if they want. */
export function TeamBell() {
  // also in the background, that is when the desktop message matters; with revalidateOnFocus SWR would not retry there
  const { data, mutate } = useSWR<TeamAlerts>("/team/alerts", fetcher, { ...live(30_000), refreshWhenHidden: true, revalidateOnFocus: false });
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState<string>("");
  const box = useRef<HTMLDivElement>(null);
  /** new when the list was opened: opening it marks them as seen */
  const [fresh, setFresh] = useState<string | null>(null);

  useEffect(() => setPermission(canNotify() ? Notification.permission : "unsupported"), []);

  useEffect(() => {
    if (!data) return;
    const news = known ? data.alerts.filter((a) => !known!.has(a.id)) : [];
    known = new Set([...(known ?? []), ...data.alerts.map((a) => a.id)]);
    if (!news.length) return;
    const text = news.length === 1 ? alertText(news[0]) : `${news.length} new team alerts`;
    if (canNotify() && Notification.permission === "granted" && document.hidden) {
      try {
        // the same tag: two open tabs show it once
        new Notification("Team", { body: news.slice(0, 4).map(alertText).join("\n"), tag: news[0].id });
        return;
      } catch {
        /* phones only allow this from a service worker */
      }
    }
    toast.info(text);
  }, [data]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  function toggle() {
    setOpen(!open);
    if (open || !data) return;
    setFresh(data.seenAt);
    if (!data.unread) return;
    void mutate({ ...data, unread: 0, seenAt: data.now }, { revalidate: false });
    api("/team/alerts/seen", { method: "POST", body: { until: data.now } }).catch(() => void mutate());
  }

  const unread = data?.unread ?? 0;
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={unread ? `Team alerts, ${unread} new` : "Team alerts"}
        className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span aria-hidden className="absolute -right-0.5 -top-0.5 min-w-[1.125rem] rounded-full bg-rose-600 px-1 text-center text-[10px] font-bold leading-[1.125rem] tabular-nums text-white ring-2 ring-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-14 z-40 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Team alerts</h2>
            <Link href="/team" onClick={() => setOpen(false)} className="text-xs font-medium text-brand-700 hover:underline">
              Open Team
            </Link>
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            <AlertList alerts={data?.alerts ?? []} newSince={fresh} empty="No alerts in the last three days." />
          </div>
          {permission === "default" && (
            <button
              type="button"
              onClick={async () => setPermission(await Notification.requestPermission())}
              className={cx("w-full border-t border-slate-100 px-4 py-3 text-left text-xs font-medium text-brand-700 hover:bg-slate-50")}
            >
              Also show alerts on this computer while the Hub is open in another tab
            </button>
          )}
        </div>
      )}
    </div>
  );
}
