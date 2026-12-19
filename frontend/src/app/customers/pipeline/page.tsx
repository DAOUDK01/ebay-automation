"use client";
import Link from "next/link";
import { useState, type DragEvent } from "react";
import useSWR from "swr";
import { AgentFilter, Filled, Heat, LostDialog } from "@/components/customers/bits";
import { useTeam } from "@/components/customers/CustomerForm";
import { toast } from "@/components/toast";
import { Alert, cx, SkeletonStats } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import { dayText, moneyText, stageOf, STAGES, type CrmCard, type Pipeline, type Stage } from "@/lib/customers";
import { AVAIL } from "@/lib/leads";
import { fmt } from "@/lib/quotes";

export default function PipelinePage() {
  const [agent, setAgent] = useState("");
  const team = useTeam(agent === "-" ? "" : agent);
  const { data, error, mutate } = useSWR<Pipeline>(`/customers/pipeline${agent ? `?assignee=${encodeURIComponent(agent)}` : ""}`, fetcher, { keepPreviousData: true, refreshInterval: 60_000 });
  const [losing, setLosing] = useState<CrmCard | null>(null);
  const [over, setOver] = useState("");
  const [busy, setBusy] = useState("");

  async function move(card: CrmCard, stage: Stage, lostReason?: string) {
    if (card.stage === stage) return;
    if (stage === "lost" && !lostReason) return setLosing(card);
    setLosing(null);
    setBusy(card.id);
    try {
      await api(`/customers/${card.id}`, { method: "PATCH", body: { stage, ...(lostReason ? { lostReason } : {}) } });
      toast.success(`${card.name}: ${stageOf(stage).label}`);
      await mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }
  function drop(e: DragEvent, stage: Stage) {
    e.preventDefault();
    setOver("");
    const id = e.dataTransfer.getData("text/plain");
    const card = data?.columns.flatMap((c) => c.cards).find((c) => c.id === id);
    if (card) move(card, stage);
  }

  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <SkeletonStats />;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <AgentFilter value={agent} team={team} onChange={setAgent} />
        <p className="text-sm text-slate-500">Drag a customer to another stage, or change it on the card.</p>
      </div>
      <div className="flex gap-3 overflow-x-auto pb-4">
        {data.columns.map((col) => {
          const s = stageOf(col.stage);
          const final = col.stage === "customer" || col.stage === "lost";
          const rest = new URLSearchParams({ stage: col.stage, ...(agent ? { assignee: agent } : {}) });
          return (
            <section
              key={col.stage}
              aria-label={s.label}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(col.stage);
              }}
              onDragLeave={() => setOver("")}
              onDrop={(e) => drop(e, col.stage)}
              className={cx("flex w-64 shrink-0 flex-col rounded-xl border bg-slate-50", over === col.stage ? "border-brand-500" : "border-slate-200")}
            >
              <header className="border-b border-slate-200 px-3 py-2">
                <div className="flex items-center justify-between text-sm font-semibold text-slate-900">
                  {s.label}
                  <span className="tabular-nums text-slate-500">{col.count}</span>
                </div>
                <div className="text-xs text-slate-500">{[final && "last 30 days", moneyText(col.value)].filter(Boolean).join(" · ") || "\u00a0"}</div>
              </header>
              <ul className="max-h-[65vh] space-y-2 overflow-y-auto p-2">
                {col.cards.map((c) => (
                  <li
                    key={c.id}
                    draggable={!busy}
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)}
                    className={cx("cursor-grab rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-sm", busy === c.id && "opacity-50")}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <Link href={`/customers/${c.id}`} draggable={false} className="min-w-0 break-words font-medium text-slate-900 hover:underline">
                        {c.name}
                      </Link>
                      <Heat interest={c.interest} stage={c.stage} />
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{[c.lookingFor, c.vehicle].filter(Boolean).join(" · ") || "Nothing asked yet"}</p>
                    {c.value && <p className="mt-1 text-xs font-semibold text-slate-900">{fmt(c.value.amount, c.value.currency)}</p>}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <Filled missing={c.missing} />
                      {c.availability && (
                        <span className="flex items-center gap-1 text-xs text-slate-500">
                          <span className={cx("h-2 w-2 rounded-full", AVAIL[c.availability].dot)} /> {AVAIL[c.availability].label}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap justify-between gap-x-2 text-xs">
                      <span className={c.assignee ? "text-slate-500" : "text-rose-600"}>{c.assignee || "Not assigned"}</span>
                      {!final && c.waiting && c.lastInboundAt ? (
                        <span className="font-medium text-rose-700">wrote {timeAgo(c.lastInboundAt)}</span>
                      ) : (
                        c.followUpOn && <span className={c.followUpOn < data.today ? "text-rose-700" : "text-slate-500"}>{dayText(c.followUpOn)}</span>
                      )}
                    </div>
                    <select className="input mt-2 py-1 text-xs" aria-label={`Stage of ${c.name}`} value={c.stage} disabled={!!busy} onChange={(e) => move(c, e.target.value as Stage)}>
                      {STAGES.map((x) => (
                        <option key={x.key} value={x.key}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
                {!col.cards.length && <li className="px-1 py-4 text-center text-xs text-slate-400">Nobody here</li>}
                {col.count > col.cards.length && (
                  <li>
                    <Link href={`/customers/all?${rest}`} className="block py-1 text-center text-xs font-medium text-brand-700 hover:underline">
                      See all {col.count}
                    </Link>
                  </li>
                )}
              </ul>
            </section>
          );
        })}
      </div>
      {losing && <LostDialog name={losing.name} onCancel={() => setLosing(null)} onPick={(reason) => move(losing, "lost", reason)} />}
    </>
  );
}
