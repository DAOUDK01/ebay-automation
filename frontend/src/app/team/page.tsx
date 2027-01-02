"use client";
import { ChevronLeft, ChevronRight, Moon, Sun, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { LastPlaceText, Led, looksOf, ORDER, PlaceText, quietMin } from "@/components/team/bits";
import { Alert, Button, Card, cx, Loading, Stat } from "@/components/ui";
import { fetcher, timeAgo } from "@/lib/api";
import { live } from "@/lib/live";
import { addDays, clock, dayLabel, duration, SHIFT_LABEL, type Attendance, type Shift, type ShiftStatus, type TeamBoard } from "@/lib/team";

type Row = Shift["people"][number];

export default function TeamPage() {
  /** "" = now */
  const [day, setDay] = useState("");
  const { data, error } = useSWR<TeamBoard>(day ? `/team?day=${day}` : "/team", fetcher, { ...live(30_000), keepPreviousData: true });
  const [shown, setShown] = useState<{ id: string; shift: string } | null>(null);

  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <Loading />;
  const all = data.shifts.flatMap((s) => s.people);
  const count = (...st: ShiftStatus[]) => all.filter((p) => st.includes(p.status)).length;
  const go = (d: string) => setDay(d >= data.today ? "" : d);
  const shift = data.shifts.find((s) => s.key === shown?.shift);
  const person = shift?.people.find((p) => p.id === shown?.id);
  const w = data.wati;
  // checked in, and nothing done in WATI for a while: those whose customers wait come first
  const quiet = (day || !w?.connected ? [] : data.shifts.flatMap((s) => s.people.map((p) => ({ p, shift: s.key }))))
    .filter(({ p }) => p.status === "active" && p.wati && quietMin(p) >= data.idleAfterMin)
    .sort((a, b) => Number(b.p.wati!.unread > 0) - Number(a.p.wati!.unread > 0) || quietMin(b.p) - quietMin(a.p));
  const idle = quiet.filter(({ p }) => p.wati!.unread > 0).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-700">{day ? dayLabel(day) : "Right now"}</p>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" aria-label="The day before" onClick={() => go(addDays(day || data.today, -1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <input type="date" aria-label="Show a day" className="input w-auto" max={data.today} value={day || data.today} onChange={(e) => e.target.value && go(e.target.value)} />
          <Button size="sm" variant="ghost" aria-label="The day after" disabled={!day} onClick={() => go(addDays(day, 1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button size="sm" variant={day ? "primary" : "secondary"} disabled={!day} onClick={() => setDay("")}>
            Now
          </Button>
        </div>
      </div>
      {error && <Alert kind="warning">Couldn&apos;t refresh: {error.message}</Alert>}
      {!day && w?.connected && count("active") > 0 && <NotActive people={quiet} after={data.idleAfterMin} onShow={(id, shift) => setShown({ id, shift })} />}
      {!day && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
          <Stat label="Checked in" value={count("active")} tone="green" hint={[`${count("out")} checked out`, count("no_checkout") && `${count("no_checkout")} didn't check out`].filter(Boolean).join(" · ")} />
          <Stat
            label="Not active in WATI"
            value={w?.connected ? quiet.length : "—"}
            tone={idle ? "yellow" : "default"}
            hint={!w?.connected ? "WATI isn't reporting replies" : quiet.length ? `${idle} with customers waiting` : `Checked in, nothing done for ${data.idleAfterMin} min`}
          />
          <Stat label="Not checked in" value={count("late", "missed", "due")} tone={count("late", "missed") ? "red" : "default"} hint="Their shift has started" />
          <Stat label="Came late" value={all.filter((p) => p.lateMin > 0).length} hint={`More than ${data.lateAfterMin} minutes after the start`} />
          {w && (
            <>
              <Stat label="Messages not answered" value={w.unread} tone={w.unread ? "yellow" : "default"} hint={`From ${w.waiting} ${w.waiting === 1 ? "customer" : "customers"}, last 7 days${w.unassigned ? ` · ${w.unassigned.waiting} without an agent` : ""}`} href="/customers/followups" />
              <Stat label="Promised, not answered" value={w.promised} tone={w.promisedDue ? "red" : "default"} hint={w.promisedDue ? `${w.promisedDue} for more than ${data.promiseAfterHours} h` : "Told “we will let you know”"} href="/team/promises" />
            </>
          )}
        </div>
      )}
      {w && !w.connected && (
        <Alert kind="warning">
          {w.lastReplyAt ? `WATI last reported a reply ${timeAgo(w.lastReplyAt)}` : "WATI has never reported a reply"}, so the Hub can&apos;t tell who is active. In WATI, under Connectors &gt; Webhooks, switch on &quot;Session Message Sent&quot; for the Hub&apos;s address.
        </Alert>
      )}
      {data.shifts.map((s) => (
        <ShiftPanel key={s.key} s={s} live={!day} onShow={(id) => setShown({ id, shift: s.key })} />
      ))}
      {!day && data.unplaced.length > 0 && (
        <p className="text-sm text-slate-500">
          Not in a shift: {data.unplaced.map((p) => p.name).join(", ")}.{" "}
          <Link href="/team/shifts" className="font-medium text-brand-700 hover:underline">
            Put them in a shift
          </Link>
        </p>
      )}
      {w && w.unsigned.length > 0 && (
        <p className="text-sm text-slate-500">
          Messages without a code word on a shared WATI login, last 24 hours: {w.unsigned.map((x) => `${x.name} (${x.count})`).join(", ")}. They count for nobody, so remind the team to end every message with their code word.
        </p>
      )}
      {w && w.strangers.length > 0 && (
        <p className="text-sm text-slate-500">
          Also answering in WATI, but no login has this name: {w.strangers.map((x) => `${x.name} (${timeAgo(x.lastReplyAt)})`).join(", ")}. Use the same name, or give them a code word, under{" "}
          <Link href="/users" className="font-medium text-brand-700 hover:underline">
            Users
          </Link>{" "}
          to see their activity.
        </p>
      )}
      {shift && person && <Details p={person} s={shift} live={!day} onClose={() => setShown(null)} />}
    </div>
  );
}

/** who is checked in but did nothing in WATI for a while, without opening any card */
function NotActive({ people, after, onShow }: { people: { p: Row; shift: string }[]; after: number; onShow: (id: string, shift: string) => void }) {
  if (!people.length)
    return <p className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm text-slate-600 shadow-sm">Everybody who is checked in was active in WATI in the last {after} minutes.</p>;
  return (
    <Card title="Not active now" subtitle={`Checked in, but nothing done in WATI for ${after} minutes or more`} bodyClassName="p-0">
      <ul className="divide-y divide-slate-100">
        {people.map(({ p, shift }) => {
          const w = p.wati!;
          return (
            <li key={`${p.id} ${shift}`}>
              <button type="button" onClick={() => onShow(p.id, shift)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-left text-sm hover:bg-slate-50">
                <span className="flex min-w-0 flex-1 basis-40 items-center gap-3">
                  <Led status={p.status} looks={looksOf(p)} />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-slate-900">{p.name}</span>
                    <span className="block text-xs text-slate-500">{SHIFT_LABEL[shift as Shift["key"]]}</span>
                  </span>
                </span>
                <span className="w-40 shrink-0">
                  <span className="block font-medium tabular-nums text-slate-900">{duration(quietMin(p))}</span>
                  <span className="block text-xs text-slate-500">{w.lastAt ? `Last in WATI ${timeAgo(w.lastAt)}` : "Not seen in WATI yet"}</span>
                </span>
                <span className="w-44 shrink-0">
                  <span className={cx("block font-medium tabular-nums", w.unread ? "text-amber-700" : "text-slate-600")}>
                    {w.unread ? `${w.unread} not answered` : "Nobody waiting"}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {w.unread > 0 && `From ${w.waiting} ${w.waiting === 1 ? "customer" : "customers"}`}
                    {w.promisedDue > 0 && `${w.unread ? " · " : ""}${w.promisedDue} overdue ${w.promisedDue === 1 ? "promise" : "promises"}`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function ShiftPanel({ s, live, onShow }: { s: Shift; live: boolean; onShow: (id: string) => void }) {
  const people = [...s.people].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const active = people.filter((p) => p.status === "active").length;
  const idle = people.filter((p) => p.wati?.state === "idle").length;
  return (
    <Card
      title={SHIFT_LABEL[s.key]}
      icon={s.key === "morning" ? Sun : Moon}
      subtitle={`${dayLabel(s.day)}, ${clock(s.startsAt)} to ${clock(s.endsAt)}`}
      actions={live && people.length > 0 && <span className="text-xs font-medium text-slate-600">{`${active} of ${people.length} checked in${idle ? `, ${idle} not active` : ""}`}</span>}
      bodyClassName="rounded-b-xl bg-slate-200/50 p-4"
    >
      {people.length ? (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {people.map((p) => (
            <li key={p.id}>
              <Tile p={p} onShow={() => onShow(p.id)} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-1 py-2 text-sm text-slate-500">{live ? "Nobody is in this shift yet." : "Nothing recorded for this shift."}</p>
      )}
    </Card>
  );
}

function Tile({ p, onShow }: { p: Row; onShow: () => void }) {
  const looks = looksOf(p);
  const w = p.wati;
  return (
    <button
      type="button"
      onClick={onShow}
      className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-white text-left shadow-sm transition hover:border-brand-500 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    >
      <span className={cx("flex w-full items-center gap-3 border-b px-4 py-3", looks.shade)}>
        <Led status={p.status} looks={looks} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{p.name}</span>
        {!p.on && <span className="shrink-0 text-xs text-slate-500">Login turned off</span>}
        <span className={cx("shrink-0 text-xs font-medium", looks.text)}>{looks.label}</span>
      </span>
      <span className="grid w-full grid-cols-3 gap-2 px-4 py-3 text-xs text-slate-500">
        <Small label="In" value={clock(p.checkInAt)} note={p.lateMin > 0 ? `${duration(p.lateMin)} late` : ""} />
        <Small label="Out" value={clock(p.checkOutAt)} />
        <Small label="Hours" value={p.checkInAt ? hours(p) : "—"} />
      </span>
      {w && p.checkInAt && (
        <span className="mt-auto grid w-full grid-cols-3 gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
          <Small label="Last in WATI" value={w.lastAt ? timeAgo(w.lastAt) : "Not seen"} />
          <Small label="Replies" value={String(w.replies)} />
          <Small label="Not answered" value={String(w.unread)} note={w.promisedDue ? `${w.promisedDue} ${w.promisedDue === 1 ? "promise" : "promises"} overdue` : ""} />
        </span>
      )}
    </button>
  );
}
const Small = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <span className="min-w-0">
    <span className="block">{label}</span>
    <span className="block text-sm font-medium tabular-nums text-slate-800">{value}</span>
    {note && <span className="block text-amber-700">{note}</span>}
  </span>
);

/** a check-in without a check-out, other than the one they are working on */
const forgotten = (p: Attendance, i: number) => !p.periods[i].out && !(p.status === "active" && i === p.periods.length - 1);
const hours = (p: Attendance) => (!p.periods.some((_, i) => forgotten(p, i)) ? duration(p.workedMin) : p.workedMin ? `${duration(p.workedMin)} + unknown` : "Unknown");

function Details({ p, s, live, onClose }: { p: Row; s: Shift; live: boolean; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = box.current;
    if (d && !d.open) d.showModal();
  }, []);
  const w = p.wati;
  const quiet = p.lastSeenAt ? (Date.now() - Date.parse(p.lastSeenAt)) / 60_000 : 0;
  return (
    <dialog
      ref={box}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      aria-label={`${p.name}, ${SHIFT_LABEL[s.key]}`}
      className="fixed inset-y-0 left-auto right-0 !m-0 h-full max-h-none w-full max-w-md bg-white p-0 shadow-xl backdrop:bg-slate-900/30"
    >
      <div className="flex min-h-full flex-col">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-6 py-5">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-slate-900">{p.name}</h2>
            <p className="truncate text-sm text-slate-500">{p.email}{!p.on && " · Login turned off"}</p>
          </div>
          <button type="button" aria-label="Close" onClick={() => box.current?.close()} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="flex-1 space-y-6 px-6 py-5 text-sm">
          <div>
            <p className={cx("flex items-center gap-3 font-medium", looksOf(p).text)}>
              <Led status={p.status} looks={looksOf(p)} /> {looksOf(p).label}
            </p>
            <p className="mt-1 text-slate-500">
              {SHIFT_LABEL[s.key]}, {dayLabel(s.day)}, {clock(s.startsAt)} to {clock(s.endsAt)}
            </p>
          </div>
          <dl className="space-y-2.5">
            <Fact label="Hours" value={p.checkInAt ? hours(p) : "—"} />
            <Fact label="Late" value={p.lateMin ? duration(p.lateMin) : p.checkInAt ? "No" : "—"} />
            {live && p.status === "active" && p.lastSeenAt && <Fact label="Last used the Hub" value={quiet < 3 ? "Just now" : timeAgo(p.lastSeenAt)} warn={quiet >= 15} />}
          </dl>
          {p.places && (
            <div>
              <h3 className="font-medium text-slate-900">Location</h3>
              <dl className="mt-2 space-y-2.5">
                {(["phone", "computer"] as const).map((k) => (
                  <div key={k} className="flex justify-between gap-4">
                    <dt className="text-slate-500">{k === "phone" ? "Phone" : "Computer"}</dt>
                    <dd className="font-medium">
                      <LastPlaceText p={p.places![k]} working={p.status === "active"} />
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="mt-2.5 text-xs text-slate-500">Sent about every 5 minutes while they are checked in and the app or website is open. A computer without GPS can be off by a few kilometres.</p>
            </div>
          )}
          {w && (
            <div>
              <h3 className="font-medium text-slate-900">WATI</h3>
              <dl className="mt-2 space-y-2.5">
                <Fact label="Code word" value={p.codes.join(", ") || "None"} />
                <Fact label="Last reply" value={w.lastReplyAt ? timeAgo(w.lastReplyAt) : "None seen yet"} warn={w.state === "idle" || w.state === "unlinked"} />
                <Fact label="Last chat opened from the Hub" value={w.lastOpenedAt ? `${timeAgo(w.lastOpenedAt)}${w.lastOpenedName ? `, ${w.lastOpenedName}` : ""}` : "—"} />
                {w.lastCallAt && <Fact label="Last call" value={timeAgo(w.lastCallAt)} />}
                <Fact label="Replies this shift" value={w.replies ? `${w.replies} to ${w.customers} ${w.customers === 1 ? "customer" : "customers"}` : "0"} />
                <Fact label="Messages not answered" value={w.unread ? `${w.unread} from ${w.waiting} ${w.waiting === 1 ? "customer" : "customers"}` : "0"} warn={w.unread > 0} />
                {w.waitingSince && <Fact label="Longest waiting" value={`since ${timeAgo(w.waitingSince)}`} />}
                <Fact label="Promised, not answered" value={w.promised ? `${w.promised}${w.promisedDue ? `, ${w.promisedDue} overdue` : ""}` : "0"} warn={w.promisedDue > 0} />
              </dl>
              <p className="mt-2.5 text-xs text-slate-500">
                {w.state === "unlinked"
                  ? p.codes.length
                    ? `No WATI message ending in ${p.codes.join(" or ")} was seen yet.`
                    : `No WATI reply from ${p.name} was seen yet. If they share a WATI login, give them a code word under Users. Otherwise their name here and in WATI should be the same.`
                  : "WATI reports replies, not chats that are only opened there. Chats opened from the Hub and calls count too."}
              </p>
            </div>
          )}
          <div>
            <h3 className="font-medium text-slate-900">Check-ins</h3>
            {p.periods.length ? (
              <ol className="mt-2 divide-y divide-slate-100">
                {p.periods.map((x, i) => (
                  <li key={x.in} className="py-2.5">
                    <p className="tabular-nums text-slate-800">
                      {clock(x.in)} to {x.out ? clock(x.out) : forgotten(p, i) ? "unknown (didn't check out)" : "now"}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {x.device && `On a ${x.device} · `}Location: <PlaceText place={x.place} error={x.placeError} since={x.in} />
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-slate-500">None for this shift.</p>
            )}
          </div>
        </div>
        <footer className="flex flex-wrap gap-4 border-t border-slate-100 px-6 py-4 text-sm font-medium text-brand-700">
          <Link href="/team/summary" className="hover:underline">
            Summary
          </Link>
          <Link href="/team/promises" className="hover:underline">
            Promised answers
          </Link>
          {p.on && (
            <Link href="/team/shifts" className="hover:underline">
              Change shift or days off
            </Link>
          )}
        </footer>
      </div>
    </dialog>
  );
}
const Fact = ({ label, value, warn }: { label: string; value: string; warn?: boolean }) => (
  <div className="flex justify-between gap-4">
    <dt className="text-slate-500">{label}</dt>
    <dd className={cx("font-medium tabular-nums", warn ? "text-amber-700" : "text-slate-900")}>{value}</dd>
  </div>
);
