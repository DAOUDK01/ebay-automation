"use client";
import { ChevronDown, Sparkles } from "lucide-react";
import { Fragment, useState } from "react";
import useSWR from "swr";
import { DayLegend, DayStrip, PlaceText } from "@/components/team/bits";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx, Loading } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { live } from "@/lib/live";
import { addDays, clock, clockText, dayLabel, duration, RESULT, SHIFT_LABEL, todayPk, type AttendanceSummary, type TeamSummary } from "@/lib/team";

const VERDICT: Record<AttendanceSummary["verdict"], { label: string; color: "green" | "yellow" | "red" | "gray" }> = {
  good: { label: "Good", color: "green" },
  fair: { label: "Fair", color: "yellow" },
  late: { label: "Often late", color: "red" },
  absent: { label: "Often absent", color: "red" },
  early: { label: "Too early to say", color: "gray" },
};
/** who needs attention first */
const ORDER = ["absent", "late", "fair", "good", "early"];

const PERIODS = [
  { key: "week", label: "7 days" },
  { key: "month", label: "This month" },
  { key: "last", label: "Last month" },
  { key: "90", label: "90 days" },
] as const;
function range(key: (typeof PERIODS)[number]["key"]) {
  const today = todayPk();
  const first = `${today.slice(0, 7)}-01`;
  if (key === "week") return { from: addDays(today, -6), to: today };
  if (key === "month") return { from: first, to: today };
  if (key === "90") return { from: addDays(today, -89), to: today };
  const end = addDays(first, -1);
  return { from: `${end.slice(0, 7)}-01`, to: end };
}

export default function TeamSummaryPage() {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["key"]>("week");
  const { from, to } = range(period);
  const { data, error } = useSWR<TeamSummary>(`/team/summary?from=${from}&to=${to}`, fetcher, live(120_000));
  const [open, setOpen] = useState("");
  const [words, setWords] = useState<{ key: string; overall: string; people: { id: string; text: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = `${from}|${to}`;
  const text = words?.key === key ? words : null;

  async function write() {
    setBusy(true);
    try {
      setWords({ key, ...(await api<{ overall: string; people: { id: string; text: string }[] }>("/team/summary/write", { method: "POST", body: { from, to } })) });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  const people = [...(data?.people ?? [])].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict) || a.name.localeCompare(b.name));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <Button key={p.key} size="sm" variant={period === p.key ? "primary" : "ghost"} aria-pressed={period === p.key} onClick={() => setPeriod(p.key)}>
              {p.label}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="secondary" loading={busy} disabled={!people.length} onClick={write}>
          <Sparkles className="h-3.5 w-3.5" /> Write it in words
        </Button>
      </div>
      {error && <Alert kind={data ? "warning" : "error"}>{error.message}</Alert>}
      {text && (
        <Card title="In words" subtitle="Written by Claude from the numbers below">
          <p className="max-w-3xl text-sm leading-relaxed text-slate-700">{text.overall}</p>
        </Card>
      )}
      {!data ? (
        !error && <Loading />
      ) : (
        <Card title={`${dayLabel(from)} to ${dayLabel(to)}`} subtitle="Click a person to see each day" bodyClassName="p-0">
          {people.length ? (
            <div className="overflow-x-auto">
              <table className="data-table min-w-full text-sm [&_td]:!px-3 [&_th]:!px-3 [&_tr>:first-child]:!pl-5">
                <thead>
                  <tr>
                    {["Person", "Result", "Usually arrives", "On time", "Late", "Didn't come", "Hours", "Days"].map((h) => (
                      <th key={h} className="table-th !bg-transparent">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => {
                    const said = text?.people.find((x) => x.id === p.id)?.text;
                    return (
                      <Fragment key={p.id}>
                        <tr>
                          <td className="table-td min-w-[10rem]">
                            <button type="button" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? "" : p.id)} className="flex items-center gap-1.5 text-left font-medium text-slate-900 hover:underline">
                              <ChevronDown className={cx("h-4 w-4 shrink-0 text-slate-400 transition-transform", open !== p.id && "-rotate-90")} /> {p.name}
                            </button>
                            <p className="pl-[1.375rem] text-xs text-slate-500">{!p.on ? "Login turned off" : p.shift ? SHIFT_LABEL[p.shift] : "Not in a shift now"}</p>
                            {said && <p className="mt-1 max-w-xs pl-[1.375rem] text-xs leading-relaxed text-slate-600">{said}</p>}
                          </td>
                          <td className="table-td">
                            <Badge color={VERDICT[p.verdict].color}>{VERDICT[p.verdict].label}</Badge>
                          </td>
                          <td className="table-td whitespace-nowrap tabular-nums">{p.usualArrival ? clockText(p.usualArrival) : "—"}</td>
                          <td className="table-td whitespace-nowrap tabular-nums">
                            {p.onTime} of {p.expected}
                          </td>
                          <td className="table-td whitespace-nowrap tabular-nums">
                            {p.late}
                            {p.late > 0 && <div className="text-xs text-slate-500">{duration(p.avgLateMin)} on average</div>}
                          </td>
                          <td className="table-td tabular-nums">{p.missed}</td>
                          <td className="table-td whitespace-nowrap tabular-nums">
                            {duration(p.workedMin)}
                            {p.noCheckout > 0 && <div className="text-xs text-slate-500">{p.noCheckout} without check-out</div>}
                          </td>
                          <td className="table-td min-w-[12rem]">
                            <DayStrip days={p.days} />
                          </td>
                        </tr>
                        {open === p.id && (
                          <tr>
                            <td colSpan={8} className="bg-slate-900/[0.02] px-6 py-4">
                              <Days p={p} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 py-6 text-sm text-slate-500">Nothing recorded in this period yet.</p>
          )}
          <div className="space-y-2 border-t border-slate-900/5 px-5 py-4">
            <DayLegend />
            <p className="max-w-3xl text-xs leading-relaxed text-slate-500">
              Good: on time in at least 9 of 10 shifts. Fair: at least 7 of 10. Late means more than {data.lateAfterMin} minutes after the start. Days off don&apos;t count, and hours without a check-out aren&apos;t counted. A shift that is still running counts once they check in, and nobody is expected in a shift they were put in after it started.
            </p>
          </div>
        </Card>
      )}
    </div>
  );
}

const Days = ({ p }: { p: AttendanceSummary }) => (
  <ul className="divide-y divide-slate-900/5 text-xs text-slate-600">
    {[...p.days].reverse().map((d) => (
      <li key={d.day} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-2">
        <span className="w-24 font-medium text-slate-800">{dayLabel(d.day)}</span>
        <span className="flex w-28 items-center gap-2">
          <span aria-hidden className={cx("h-3 w-1.5 rounded-full", RESULT[d.result].color)} /> {RESULT[d.result].label}
        </span>
        {d.checkInAt && (
          <>
            <span className="w-44 tabular-nums">
              {clock(d.checkInAt)} to {d.checkOutAt && !d.noCheckout ? clock(d.checkOutAt) : d.noCheckout ? "unknown" : "now"}
            </span>
            <span className="w-24 tabular-nums">{d.lateMin ? `${duration(d.lateMin)} late` : ""}</span>
            <PlaceText place={d.place} error={d.placeError} since={d.checkInAt} />
          </>
        )}
      </li>
    ))}
  </ul>
);
