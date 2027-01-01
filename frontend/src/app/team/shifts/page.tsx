"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import useSWR, { mutate as mutateAll } from "swr";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Button, Card, cx, Loading } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { live } from "@/lib/live";
import { SHIFT_LABEL, WEEKDAYS, type ShiftKey, type TeamBoard, type TeamPerson } from "@/lib/team";

/** Monday first */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

export default function TeamShiftsPage() {
  const { data, error, mutate } = useSWR<TeamBoard>("/team", fetcher, live(30_000));
  const [busy, setBusy] = useState("");

  async function save(p: TeamPerson, body: { shift?: ShiftKey | null; daysOff?: number[] }, done: string) {
    setBusy(p.id);
    try {
      await api(`/team/members/${p.id}`, { method: "PUT", body });
      toast.success(done);
    } catch (e: any) {
      toast.error(e.message);
    }
    await mutate().catch(() => undefined);
    setBusy("");
    void mutateAll("/team/me");
  }
  async function place(p: TeamPerson, shift: ShiftKey | null) {
    if (shift && p.shift && !(await confirmDialog(`Move ${p.name} to the ${SHIFT_LABEL[shift].toLowerCase()}?`, { confirmLabel: "Move" }))) return;
    if (!shift && !(await confirmDialog(`Take ${p.name} out of the shift?\n\nTheir past check-ins stay.`, { confirmLabel: "Take out" }))) return;
    await save(p, { shift }, shift ? `${p.name} is in the ${SHIFT_LABEL[shift].toLowerCase()}` : `${p.name} is in no shift`);
  }

  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <Loading />;
  const people: TeamPerson[] = [...data.unplaced, ...data.shifts.flatMap((s) => s.people)];
  return (
    <div className="space-y-6">
      {error && <Alert kind="warning">Couldn&apos;t refresh: {error.message}</Alert>}
      <Card title="People" subtitle="Which shift somebody works in, and the weekdays they are off. Nobody counts as absent on a day off." bodyClassName="px-5 py-1">
        <ul className="divide-y divide-slate-900/5">
          {people.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-6 gap-y-3 py-3.5">
              <div className="min-w-[12rem] flex-1">
                <p className="text-sm font-medium text-slate-900">
                  {p.name} {p.admin && <span className="text-xs font-normal text-slate-500">Admin</span>}
                </p>
                <p className="truncate text-xs text-slate-500">{p.email}</p>
              </div>
              <select
                className="input w-auto"
                aria-label={`Shift of ${p.name}`}
                disabled={busy === p.id}
                value={p.shift ?? ""}
                onChange={(e) => place(p, (e.target.value || null) as ShiftKey | null)}
              >
                <option value="">Not in a shift</option>
                <option value="morning">Morning shift</option>
                <option value="evening">Evening shift</option>
              </select>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`Days off of ${p.name}`}>
                <span className="mr-1 text-xs text-slate-500">Off on</span>
                {WEEK.map((d) => {
                  const off = p.daysOff.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={off}
                      disabled={busy === p.id || (!off && p.daysOff.length >= 6)}
                      onClick={() => save(p, { daysOff: off ? p.daysOff.filter((x) => x !== d) : [...p.daysOff, d] }, off ? `${p.name} works on ${WEEKDAYS[d]}` : `${p.name} is off on ${WEEKDAYS[d]}`)}
                      className={cx(
                        "h-8 w-10 rounded-md text-xs font-medium transition-colors disabled:opacity-50",
                        off ? "bg-slate-800 text-white" : "bg-white/70 text-slate-600 ring-1 ring-inset ring-slate-900/10 hover:bg-white",
                      )}
                    >
                      {WEEKDAYS[d]}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
        <p className="border-t border-slate-900/5 py-3 text-xs text-slate-500">
          New logins are made under{" "}
          <Link href="/users" className="text-brand-700 hover:underline">
            Users
          </Link>
          . A change of days off counts from today.
        </p>
      </Card>
      <TimesForm board={data} onSaved={() => void mutate()} />
    </div>
  );
}

function TimesForm({ board, onSaved }: { board: TeamBoard; onSaved: () => void }) {
  const [t, setT] = useState(() => Object.fromEntries(board.shifts.map((s) => [s.key, { start: s.start, end: s.end }])) as Record<ShiftKey, { start: string; end: string }>);
  const [late, setLate] = useState(String(board.lateAfterMin));
  const [idle, setIdle] = useState(String(board.idleAfterMin));
  const [remind, setRemind] = useState(String(board.promiseAfterHours));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/team/settings", { method: "PUT", body: { ...t, lateAfterMin: Number(late), idleAfterMin: Number(idle), promiseAfterHours: Number(remind) } });
      toast.success("Saved");
      onSaved();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Times and limits" subtitle="Pakistan time. Check-ins already recorded keep the times they were made under.">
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
          <label className="block">
            <span className="label">Not active after (minutes)</span>
            <input type="number" required min={3} max={240} className="input" value={idle} onChange={(e) => setIdle(e.target.value)} />
            <span className="mt-1 block text-xs text-slate-500">Without a WATI reply, an opened chat or a call, while customers wait</span>
          </label>
          <label className="block">
            <span className="label">Remind of a promised answer after (hours)</span>
            <input type="number" required min={1} max={72} className="input" value={remind} onChange={(e) => setRemind(e.target.value)} />
            <span className="mt-1 block text-xs text-slate-500">After &quot;we will let you know&quot; and no answer since</span>
          </label>
        </div>
        <Button type="submit" loading={busy}>
          Save
        </Button>
      </form>
    </Card>
  );
}
