"use client";
import { ChevronLeft, ChevronRight, Moon, Settings2, Sun, UserCheck, UserPlus } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import useSWR, { mutate as mutateAll } from "swr";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx, Loading, PageHeader, Stat, Table } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import { addDays, clock, dayLabel, duration, SHIFT_LABEL, type Attendance, type Shift, type ShiftKey, type ShiftStatus, type TeamBoard, type TeamPerson } from "@/lib/team";

const STATUS: Record<ShiftStatus, { label: string; color: "green" | "gray" | "yellow" | "red" | "blue" }> = {
  active: { label: "Active", color: "green" },
  out: { label: "Checked out", color: "gray" },
  no_checkout: { label: "Didn't check out", color: "yellow" },
  upcoming: { label: "Not started", color: "gray" },
  due: { label: "Expected now", color: "blue" },
  late: { label: "Not checked in", color: "red" },
  missed: { label: "Didn't check in", color: "red" },
};
/** who needs attention first */
const ORDER: ShiftStatus[] = ["late", "missed", "due", "active", "no_checkout", "out", "upcoming"];

export default function TeamPage() {
  /** "" = now */
  const [day, setDay] = useState("");
  const [times, setTimes] = useState(false);
  const { data, error, mutate } = useSWR<TeamBoard>(day ? `/team?day=${day}` : "/team", fetcher, { refreshInterval: 30_000, keepPreviousData: true });

  async function place(p: TeamPerson, shift: ShiftKey | null) {
    if (shift && p.shift && !(await confirmDialog(`Move ${p.name} to the ${SHIFT_LABEL[shift].toLowerCase()}?`, { confirmLabel: "Move" }))) return;
    if (!shift && !(await confirmDialog(`Take ${p.name} out of the shift?\n\nTheir past check-ins stay.`, { confirmLabel: "Take out" }))) return;
    try {
      await api(`/team/members/${p.id}`, { method: "PUT", body: { shift } });
      toast.success(shift ? `${p.name} is in the ${SHIFT_LABEL[shift].toLowerCase()}` : `${p.name} is in no shift`);
    } catch (e: any) {
      toast.error(e.message);
    }
    await mutate();
    void mutateAll("/team/me");
  }

  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <Loading />;
  const all = data.shifts.flatMap((s) => s.people);
  const count = (...st: ShiftStatus[]) => all.filter((p) => st.includes(p.status)).length;
  const go = (d: string) => setDay(d >= data.today ? "" : d);

  return (
    <>
      <PageHeader
        title="Team"
        icon={UserCheck}
        description="Who works in which shift, and who is checked in. All times are Pakistan time."
        className="!mb-4"
        actions={
          <>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" aria-label="The day before" onClick={() => go(addDays(day || data.today, -1))}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <input type="date" aria-label="Show a day" className="input w-auto" max={data.today} value={day || data.today} onChange={(e) => e.target.value && go(e.target.value)} />
              <Button size="sm" variant="ghost" aria-label="The day after" disabled={!day} onClick={() => go(addDays(day, 1))}>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <Button size="sm" variant={day ? "primary" : "secondary"} disabled={!day} onClick={() => setDay("")}>
              Now
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setTimes((v) => !v)}>
              <Settings2 className="h-4 w-4" /> Shift times
            </Button>
          </>
        }
      />
      <div className="space-y-6">
        {error && <Alert kind="warning">Couldn&apos;t refresh: {error.message}</Alert>}
        {times && <TimesForm board={data} onDone={() => (setTimes(false), void mutate())} onCancel={() => setTimes(false)} />}
        {!day && (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Active" value={count("active")} tone="green" />
            <Stat label="Not checked in" value={count("late", "missed", "due")} tone={count("late", "missed") ? "red" : "default"} hint="Their shift has started" />
            <Stat label="Checked out" value={count("out")} hint={count("no_checkout") ? `${count("no_checkout")} didn't check out` : undefined} />
            <Stat label="Came late" value={all.filter((p) => p.lateMin > 0).length} hint={`More than ${data.lateAfterMin} minutes after the start`} />
          </div>
        )}
        {data.shifts.map((s) => (
          <ShiftCard key={s.key} s={s} live={!day} unplaced={data.unplaced} onPlace={place} />
        ))}
        {!day && (
          <Card title={`Not in a shift (${data.unplaced.length})`} subtitle="Everybody with a login. They can check in once they are in a shift." bodyClassName="px-5 py-2">
            {data.unplaced.length ? (
              <ul className="divide-y divide-slate-100">
                {data.unplaced.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <Person p={p} />
                    <div className="flex gap-2">
                      <Button size="sm" variant="secondary" onClick={() => place(p, "morning")}>
                        <Sun className="h-3.5 w-3.5" /> Morning
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => place(p, "evening")}>
                        <Moon className="h-3.5 w-3.5" /> Evening
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-3 text-sm text-slate-500">
                Everybody is in a shift. New logins are made under{" "}
                <Link href="/users" className="text-brand-700 hover:underline">
                  Users
                </Link>
                .
              </p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

const Person = ({ p }: { p: TeamPerson }) => (
  <div className="min-w-0">
    <div className="font-medium text-slate-900">
      {p.name} {p.admin && <span className="text-xs font-normal text-slate-500">Admin</span>}
      {!p.on && <span className="text-xs font-normal text-slate-500">Login turned off</span>}
    </div>
    <div className="truncate text-xs text-slate-500">{p.email}</div>
  </div>
);

function ShiftCard({ s, live, unplaced, onPlace }: { s: Shift; live: boolean; unplaced: TeamPerson[]; onPlace: (p: TeamPerson, shift: ShiftKey | null) => void }) {
  const people = [...s.people].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const active = people.filter((p) => p.status === "active").length;
  const [add, setAdd] = useState("");
  const adding = unplaced.find((p) => p.id === add);
  return (
    <Card
      title={SHIFT_LABEL[s.key]}
      icon={s.key === "morning" ? Sun : Moon}
      subtitle={`${dayLabel(s.day)}, ${clock(s.startsAt)} to ${clock(s.endsAt)}${live && people.length ? ` · ${active} of ${people.length} active` : ""}`}
      bodyClassName="p-0"
      actions={
        live &&
        unplaced.length > 0 && (
          <div className="flex items-center gap-2">
            <select
              className="input w-auto"
              aria-label={`Add somebody to the ${SHIFT_LABEL[s.key].toLowerCase()}`}
              value={adding ? add : ""}
              onChange={(e) => setAdd(e.target.value)}
            >
              <option value="">Add a person</option>
              {unplaced.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Button size="sm" variant="secondary" disabled={!adding} onClick={() => adding && onPlace(adding, s.key)}>
              <UserPlus className="h-3.5 w-3.5" /> Add
            </Button>
          </div>
        )
      }
    >
      {people.length ? (
        <Table bare>
          <thead>
            <tr>
              <th className="table-th">Person</th>
              <th className="table-th">Status</th>
              <th className="table-th">Check-in</th>
              <th className="table-th">Check-out</th>
              <th className="table-th">Hours</th>
              {live && <th className="table-th">Last used the Hub</th>}
              {live && <th className="table-th">Shift</th>}
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.id}>
                <td className="table-td">
                  <Person p={p} />
                </td>
                <td className="table-td">
                  <Badge color={STATUS[p.status].color}>{STATUS[p.status].label}</Badge>
                </td>
                <td className="table-td whitespace-nowrap">
                  {clock(p.checkInAt)}
                  {p.lateMin > 0 && <div className="text-xs text-rose-700">{duration(p.lateMin)} late</div>}
                </td>
                <td className="table-td whitespace-nowrap">
                  {clock(p.checkOutAt)}
                  {p.periods.length > 1 && <Breaks p={p} />}
                </td>
                <td className="table-td whitespace-nowrap tabular-nums">{p.checkInAt ? <Hours p={p} /> : "—"}</td>
                {live && (
                  <td className="table-td whitespace-nowrap">
                    <LastUsed p={p} />
                  </td>
                )}
                {live && (
                  <td className="table-td">
                    <select className="input w-auto" aria-label={`Shift of ${p.name}`} value={s.key} onChange={(e) => onPlace(p, (e.target.value || null) as ShiftKey | null)}>
                      <option value="morning">Morning</option>
                      <option value="evening">Evening</option>
                      <option value="">Take out</option>
                    </select>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p className="px-5 py-6 text-sm text-slate-500">{live ? "Nobody is in this shift yet." : "Nothing recorded for this shift."}</p>
      )}
    </Card>
  );
}

/** a check-in without a check-out, other than the one they are working on */
const forgotten = (p: Attendance, i: number) => !p.periods[i].out && !(p.status === "active" && i === p.periods.length - 1);

function Hours({ p }: { p: Attendance }) {
  if (!p.periods.some((_, i) => forgotten(p, i))) return <>{duration(p.workedMin)}</>;
  return <>{p.workedMin ? `${duration(p.workedMin)} + unknown` : "Unknown"}</>;
}

const Breaks = ({ p }: { p: Attendance }) => (
  <details className="text-xs text-slate-500">
    <summary className="cursor-pointer">Checked in {p.periods.length} times</summary>
    {p.periods.map((x, i) => (
      <div key={x.in}>
        {clock(x.in)} to {x.out ? clock(x.out) : forgotten(p, i) ? "unknown" : "now"}
      </div>
    ))}
  </details>
);

function LastUsed({ p }: { p: Attendance }) {
  if (p.status !== "active" || !p.lastSeenAt) return <span className="text-slate-400">—</span>;
  const min = (Date.now() - Date.parse(p.lastSeenAt)) / 60_000;
  return <span className={cx(min < 15 ? "text-slate-600" : "font-medium text-amber-700")}>{min < 3 ? "Just now" : timeAgo(p.lastSeenAt)}</span>;
}

function TimesForm({ board, onDone, onCancel }: { board: TeamBoard; onDone: () => void; onCancel: () => void }) {
  const [t, setT] = useState(() => Object.fromEntries(board.shifts.map((s) => [s.key, { start: s.start, end: s.end }])) as Record<ShiftKey, { start: string; end: string }>);
  const [late, setLate] = useState(String(board.lateAfterMin));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/team/settings", { method: "PUT", body: { ...t, lateAfterMin: Number(late) } });
      toast.success("Shift times saved");
      onDone();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Card title="Shift times" subtitle="Pakistan time. Check-ins already recorded keep the times they were made under.">
      <form onSubmit={save} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 md:grid-cols-3">
          {(["morning", "evening"] as const).map((k) => (
            <fieldset key={k}>
              <legend className="label">{SHIFT_LABEL[k]}</legend>
              <div className="flex items-center gap-2">
                <input type="time" required aria-label={`${SHIFT_LABEL[k]} starts`} className="input" value={t[k].start} onChange={(e) => setT({ ...t, [k]: { ...t[k], start: e.target.value } })} />
                <span className="text-sm text-slate-500">to</span>
                <input type="time" required aria-label={`${SHIFT_LABEL[k]} ends`} className="input" value={t[k].end} onChange={(e) => setT({ ...t, [k]: { ...t[k], end: e.target.value } })} />
              </div>
            </fieldset>
          ))}
          <label className="block">
            <span className="label">Late after (minutes)</span>
            <input type="number" required min={0} max={120} className="input" value={late} onChange={(e) => setLate(e.target.value)} />
          </label>
        </div>
        <div className="flex gap-2">
          <Button type="submit" loading={busy}>
            Save
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
