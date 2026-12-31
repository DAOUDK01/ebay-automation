"use client";
import { Clock, LogIn, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/api";
import { clock, SHIFT_LABEL, type MyShift } from "@/lib/team";
import type { User } from "@/lib/types";
import { confirmDialog } from "./confirm";
import { toast } from "./toast";
import { Button } from "./ui";

/** Kept outside the component: every section has its own page frame. */
let lastSent = 0;

function useMyShift() {
  const { data, mutate } = useSWR<MyShift>("/team/me", fetcher, {
    refreshInterval: 60_000,
    // SWR stops its own refresh after an error (an API restart), so ask again
    onErrorRetry: (_e, _k, _c, again, opts) => void setTimeout(() => again(opts), 30_000),
  });
  const [busy, setBusy] = useState(false);
  async function send(what: "check-in" | "check-out") {
    setBusy(true);
    try {
      const r = await api<MyShift & { closedAt?: string | null }>(`/team/me/${what}`, { method: "POST" });
      await mutate(r, { revalidate: false });
      if (what === "check-in") toast.success(`Checked in at ${clock(r.shift && r.periods.at(-1)?.in)}`);
      else if (r.closedAt) toast.success(`Checked out at ${clock(r.closedAt)}`);
      else toast.info("You weren't checked in any more");
    } catch (e: any) {
      toast.error(e.message);
      void mutate();
    } finally {
      setBusy(false);
    }
  }
  return {
    my: data,
    busy,
    checkIn: () => send("check-in"),
    checkOut: async () => {
      if (await confirmDialog("Check out now?\n\nIf you come back, you can check in again.", { confirmLabel: "Check out" })) await send("check-out");
    },
  };
}

/** In the top bar of everybody who is in a shift: check in, check out, and since when. */
export function ShiftClock({ user }: { user: User }) {
  const { my, busy, checkIn, checkOut } = useMyShift();
  const working = !!my?.shift && my.status === "active";

  // tell the server this person is at work here: after mouse or keyboard use, at most once a minute
  useEffect(() => {
    if (!working) return;
    const used = () => {
      if (Date.now() - lastSent < 60_000) return;
      lastSent = Date.now();
      api("/team/me/seen", { method: "POST" }).catch(() => undefined);
    };
    const events = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, used, { passive: true });
    return () => {
      for (const e of events) window.removeEventListener(e, used);
    };
  }, [working]);

  if (!my) return null;
  if (!my.shift) return user.role === "wati" ? <span className="hidden shrink-0 text-xs text-slate-500 sm:inline">Not in a shift yet</span> : null;
  if (my.shift && working)
    return (
      <div className="flex shrink-0 items-center gap-2" title="Your admin sees your check-in and check-out times, and when you last used the Hub.">
        <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-emerald-700">
          <span aria-hidden className="h-2 w-2 rounded-full bg-emerald-500" />
          <span className="hidden xl:inline">Checked in</span> {clock(my.periods.at(-1)?.in)}
        </span>
        {my.next && (
          <Button size="sm" variant="success" className="whitespace-nowrap" disabled={busy} onClick={checkIn}>
            Start {SHIFT_LABEL[my.next].toLowerCase()}
          </Button>
        )}
        <Button size="sm" variant="secondary" className="whitespace-nowrap" loading={busy} onClick={checkOut}>
          <LogOut className="h-3.5 w-3.5" /> Check out
        </Button>
      </div>
    );
  return (
    <Button size="sm" variant="success" className="shrink-0 whitespace-nowrap" loading={busy} onClick={checkIn} title="Your admin sees your check-in and check-out times, and when you last used the Hub.">
      <LogIn className="h-3.5 w-3.5" /> {my.status === "out" ? "Check in again" : "Check in"}
    </Button>
  );
}

/** Above the page, once the shift has started and they haven't checked in. */
export function ShiftReminder() {
  const { my, busy, checkIn } = useMyShift();
  if (!my?.shift || (my.status !== "due" && my.status !== "late")) return null;
  return (
    <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <span className="flex items-center gap-2">
        <Clock className="h-4 w-4 shrink-0" />
        <span>
          Your {SHIFT_LABEL[my.shift.key].toLowerCase()} started at {clock(my.shift.startsAt)} and you haven&apos;t checked in.
        </span>
      </span>
      <Button size="sm" variant="success" loading={busy} onClick={checkIn}>
        <LogIn className="h-3.5 w-3.5" /> Check in
      </Button>
    </div>
  );
}
