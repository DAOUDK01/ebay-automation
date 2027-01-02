"use client";
import { Clock, LogIn, LogOut, MapPin } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR, { mutate as mutateAll } from "swr";
import { api, fetcher } from "@/lib/api";
import { live } from "@/lib/live";
import { HOME } from "@/lib/nav";
import { clock, dayLabel, duration, SHIFT_LABEL, type MyShift, type PlaceError } from "@/lib/team";
import type { User } from "@/lib/types";
import { confirmDialog } from "./confirm";
import { PlaceLink } from "./team/bits";
import { toast } from "./toast";
import { Button, Card, cx, Skeleton } from "./ui";

/** Kept outside the component: every section has its own page frame. */
let lastSent = 0;

const PLACE_EVERY = 5 * 60_000;
/** shared by all open tabs, so only one of them sends */
const placeSent = {
  get: () => Number(localStorage.getItem("placeSentAt")) || 0,
  set: (t: number) => localStorage.setItem("placeSentAt", String(t)),
};
/** the phone app sends the location itself */
const inApp = () => navigator.userAgent.includes("PartsBazar360HubApp");

/** While they are checked in: the location every few minutes. Returns whether the browser lets us, null = not known yet. */
function useLocationSharing(working: boolean): PermissionState | null {
  const [allowed, setAllowed] = useState<PermissionState | null>(null);
  useEffect(() => {
    if (!working || inApp() || !navigator.permissions) return;
    let gone = false;
    let status: PermissionStatus | null = null;
    const changed = () => {
      if (gone || !status) return;
      setAllowed(status.state);
      void send();
    };
    async function send() {
      // never asks out of nowhere: the button does
      if (!status || status.state === "prompt" || Date.now() - placeSent.get() < PLACE_EVERY) return;
      placeSent.set(Date.now());
      const place = await findPlace();
      if (!gone) await api("/team/me/location", { method: "POST", body: place }).catch(() => undefined);
    }
    navigator.permissions.query({ name: "geolocation" }).then((s) => {
      status = s;
      s.addEventListener("change", changed);
      changed();
    }, () => undefined);
    const timer = setInterval(send, 60_000);
    document.addEventListener("visibilitychange", send);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", send);
      status?.removeEventListener("change", changed);
    };
  }, [working]);
  return working ? allowed : null;
}

const useMyShift = () => useSWR<MyShift>("/team/me", fetcher, live(60_000));

/** Asks the browser, which asks the person the first time. Never fails: a "no" is an answer too. */
const findPlace = () =>
  new Promise<{ lat: number; lng: number; accuracy: number } | { error: PlaceError }>((done) => {
    if (!navigator.geolocation) return done({ error: "unavailable" });
    navigator.geolocation.getCurrentPosition(
      ({ coords: c }) => done({ lat: c.latitude, lng: c.longitude, accuracy: Math.min(Math.round(c.accuracy), 100_000_000) }),
      (e) => done({ error: e.code === e.PERMISSION_DENIED ? "denied" : "unavailable" }),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000 },
    );
  });

/** Above every page: that the shift has started, with the way to the check-in. Also tells the server who is at work. */
export function ShiftReminder() {
  const { data: my, mutate } = useMyShift();
  const [asking, setAsking] = useState(false);
  const pathname = usePathname();
  const working = !!my?.shift && my.status === "active";
  const allowed = useLocationSharing(working);

  async function share() {
    setAsking(true);
    try {
      const place = await findPlace();
      placeSent.set(Date.now());
      await mutate(await api<MyShift>("/team/me/place", { method: "POST", body: place }), { revalidate: false });
    } catch {
      void mutate(); // checked out meanwhile
    } finally {
      setAsking(false);
    }
  }

  // after mouse or keyboard use, at most once a minute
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

  if (!my?.shift || pathname === HOME) return null;
  const text = my.next
    ? `Your ${SHIFT_LABEL[my.next].toLowerCase()} has started. You are still checked in to the ${SHIFT_LABEL[my.shift.key].toLowerCase()}.`
    : my.status === "due" || my.status === "late"
      ? `Your ${SHIFT_LABEL[my.shift.key].toLowerCase()} started at ${clock(my.shift.startsAt)} and you haven't checked in.`
      : "";
  if (!text && (allowed === "prompt" || allowed === "denied"))
    return (
      <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span className="flex min-w-0 flex-1 basis-64 items-center gap-2">
          <MapPin className="h-4 w-4 shrink-0" />
          {allowed === "denied"
            ? "Your browser blocks your location. Click the icon beside the web address and allow Location."
            : "Your location isn't shared on this device. It is needed while you are checked in."}
        </span>
        {allowed === "prompt" && (
          <Button size="sm" variant="secondary" loading={asking} onClick={share}>
            Share location
          </Button>
        )}
      </div>
    );
  if (!text) return null;
  return (
    <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <span className="flex items-center gap-2">
        <Clock className="h-4 w-4 shrink-0" /> {text}
      </span>
      <Link href={HOME} className="font-medium underline underline-offset-2">
        {my.next ? "Go to your dashboard" : "Check in on your dashboard"}
      </Link>
    </div>
  );
}

/** On the dashboard: check in, check out, and what is recorded. Nothing for admins who are in no shift. */
export function CheckInCard({ user }: { user: User }) {
  const { data: my, error, mutate } = useMyShift();
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);

  async function sharePlace() {
    setLocating(true);
    try {
      const place = await findPlace();
      placeSent.set(Date.now());
      await mutate(await api<MyShift>("/team/me/place", { method: "POST", body: place }), { revalidate: false });
    } catch {
      void mutate(); // checked out meanwhile
    } finally {
      setLocating(false);
    }
  }
  async function checkIn() {
    setBusy(true);
    try {
      const r = await api<MyShift>("/team/me/check-in", { method: "POST" });
      await mutate(r, { revalidate: false });
      toast.success(`Checked in at ${clock(r.shift && r.periods.at(-1)?.in)}`);
      // the time counts from the click; the place follows when the browser has it
      if (r.shift && !r.periods.at(-1)?.place) void sharePlace();
    } catch (e: any) {
      toast.error(e.message);
      void mutate();
    } finally {
      setBusy(false);
      void mutateAll("/dashboard");
    }
  }
  async function checkOut() {
    if (!(await confirmDialog("Check out now?\n\nIf you come back, you can check in again.", { confirmLabel: "Check out" }))) return;
    setBusy(true);
    try {
      const r = await api<MyShift & { closedAt: string | null }>("/team/me/check-out", { method: "POST" });
      await mutate(r, { revalidate: false });
      if (r.closedAt) toast.success(`Checked out at ${clock(r.closedAt)}`);
      else toast.info("You weren't checked in any more");
    } catch (e: any) {
      toast.error(e.message);
      void mutate();
    } finally {
      setBusy(false);
      void mutateAll("/dashboard");
    }
  }

  if (!my) return error || user.role === "admin" ? null : <Skeleton className="h-32 rounded-xl" />;
  if (!my.shift)
    return user.role === "admin" ? null : (
      <Card>
        <p className="text-sm font-medium text-slate-900">You aren&apos;t in a shift yet</p>
        <p className="mt-1 text-sm text-slate-500">Your admin adds you to the morning or evening shift. Then you check in here.</p>
      </Card>
    );

  const working = my.status === "active";
  const last = my.periods.at(-1);
  const { title, tone } = {
    active: { title: `Checked in since ${clock(last?.in)}`, tone: "text-emerald-500" },
    out: { title: `Checked out at ${clock(my.checkOutAt)}`, tone: "text-slate-400" },
    no_checkout: { title: "You didn't check out", tone: "text-amber-500" },
    upcoming: { title: `Your shift starts at ${clock(my.shift.startsAt)}`, tone: "text-slate-400" },
    due: { title: "Your shift has started", tone: "text-sky-500" },
    late: { title: "You haven't checked in", tone: "text-rose-500" },
    missed: { title: "You didn't check in", tone: "text-rose-500" },
    off: { title: "It's your day off", tone: "text-slate-400" },
  }[my.status];
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-5">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span aria-hidden className={cx("led", tone, tone === "text-slate-400" && "led-off")} />
            <h2 className="text-lg font-semibold tracking-tight text-slate-900">{title}</h2>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {SHIFT_LABEL[my.shift.key]}, {dayLabel(new Date(Date.parse(my.shift.startsAt) + 5 * 3600_000).toISOString().slice(0, 10))}, {clock(my.shift.startsAt)} to {clock(my.shift.endsAt)}
            {my.workedMin > 0 && <> · {duration(my.workedMin)} worked</>}
            {my.lateMin > 0 && <span className="text-amber-700"> · {duration(my.lateMin)} late</span>}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {working && my.next && (
            <Button variant="success" className="min-h-11 flex-1 px-6 sm:flex-none" loading={busy} onClick={checkIn}>
              <LogIn className="h-4 w-4" /> Start {SHIFT_LABEL[my.next].toLowerCase()}
            </Button>
          )}
          {working ? (
            <Button variant="secondary" className="min-h-11 flex-1 px-6 sm:flex-none" loading={busy} onClick={checkOut}>
              <LogOut className="h-4 w-4" /> Check out
            </Button>
          ) : (
            <Button variant="success" className="min-h-11 flex-1 px-8 sm:flex-none" loading={busy} onClick={checkIn}>
              <LogIn className="h-4 w-4" /> {my.periods.length ? "Check in again" : "Check in"}
            </Button>
          )}
        </div>
      </div>
      {my.codes.length > 0 && (
        <p className="mt-4 border-t border-slate-900/5 pt-3 text-sm text-slate-600">
          End every WATI message with <strong className="font-semibold text-slate-900">{my.codes.join(" or ")}</strong>, so your work is counted for you.
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-900/5 pt-3 text-xs text-slate-500">
        <MapPin aria-hidden className="h-3.5 w-3.5 shrink-0" />
        {!working ? (
          <span>When you check in, your browser asks for your location. Until you check out, it is sent about every 5 minutes while the Hub is open. Your admin sees it with your check-in and check-out times, when you last used the Hub, and your activity in WATI: your replies and the chats you open from here.</span>
        ) : locating ? (
          <span role="status">Finding your location. If your browser asks, choose Allow.</span>
        ) : last?.place ? (
          <span>
            Location at check-in: <PlaceLink place={last.place} />. It is sent about every 5 minutes until you check out.
          </span>
        ) : (
          <>
            <span>
              {last?.placeError === "denied"
                ? "Your browser blocks your location. Click the icon beside the web address, allow Location, then try again."
                : last?.placeError
                  ? "Your location couldn't be found. Turn on location on this device, then try again."
                  : "Your location isn't shared yet."}
            </span>
            <Button size="sm" variant="secondary" onClick={sharePlace}>
              {last?.placeError ? "Try again" : "Share location"}
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}
