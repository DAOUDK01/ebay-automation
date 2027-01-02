"use client";
import { Cpu } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Card, cx, SkeletonText, Stat } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { live } from "@/lib/live";
import { WORK_MODELS } from "@/lib/models";

type JobKey = "leads" | "chats" | "listings";
interface Job {
  job: JobKey;
  /** the chosen model; several when stores differ */
  models: string[];
  usd: number;
  calls: number;
  byModel: { model: string; usd: number; calls: number }[];
  /** this month's work, priced on each model */
  sameWork: Record<string, number>;
}
interface AiOverview {
  month: string;
  totalUsd: number;
  calls: number;
  lastMonthUsd: number;
  uncountedUsd: number;
  budgets: { name: string; usd: number; budgetUsd: number }[];
  jobs: Job[];
}

const JOB: Record<JobKey, { label: string; what: string }> = {
  leads: { label: "Leads and research", what: "Reads WhatsApp messages, checks stock, looks up parts" },
  chats: { label: "eBay chats", what: "Reply drafts and the assistant, in all stores" },
  listings: { label: "Listing optimizer", what: "Titles, details and descriptions, in all stores" },
};
/** "Sonnet 5.6"; a model that isn't in the list by its own name */
const nameOf = (id: string) => WORK_MODELS.find((m) => m.id === id)?.label.split(" - ")[0] ?? id;
const money = (n: number) => (n > 0 && n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);
const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "answer" : "answers"}`;
const cheapest = WORK_MODELS[0];

const useAi = () => useSWR<AiOverview>("/dashboard/ai", fetcher, live(60_000));

/** On the dashboard: this month's cost. The rest is on its own page. */
export function AiTile() {
  const { data, error } = useAi();
  const full = data?.budgets.filter((b) => b.usd >= b.budgetUsd).length ?? 0;
  return (
    <Stat
      label="AI usage this month"
      value={data ? money(data.totalUsd) : "—"}
      tone={full ? "red" : "default"}
      hint={data ? (full ? `${full} monthly ${full === 1 ? "limit" : "limits"} reached` : count(data.calls)) : error ? "Couldn't load" : "Loading…"}
      href="/dashboard/ai"
    />
  );
}

/** What the AI costs, and which model does which job (admins). */
export function AiCard() {
  const { data, error, mutate } = useAi();
  const [busy, setBusy] = useState<string | null>(null);

  async function choose(j: Job, id: string) {
    if (j.models.length > 1 && !(await confirmDialog(`Use ${nameOf(id)} in every store?\n\nYour stores use different models now: ${j.models.map(nameOf).join(", ")}. This replaces each store's own choice.`, { confirmLabel: `Use ${nameOf(id)}` }))) return;
    setBusy(j.job + id);
    try {
      await mutate(await api<AiOverview>("/dashboard/ai", { method: "PUT", body: { job: j.job, model: id } }), { revalidate: false });
      toast.success(`${JOB[j.job].label} now uses ${nameOf(id)}`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="AI usage and models" icon={Cpu} subtitle="What the AI cost this month, and which model does each job" bodyClassName="p-0">
      {error && !data ? (
        <div className="p-5">
          <Alert kind="warning">Couldn&apos;t load the AI usage: {error.message}</Alert>
        </div>
      ) : !data ? (
        <SkeletonText className="p-5" lines={4} />
      ) : (
        <div className="grid grid-cols-1 divide-y divide-slate-900/5 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
          <div className="p-5">
            <p className="text-2xl font-semibold tabular-nums tracking-tight text-slate-900">{money(data.totalUsd)}</p>
            <p className="text-xs text-slate-500">
              this month, {count(data.calls)}. Last month {money(data.lastMonthUsd)}.
            </p>
            <h3 className="mt-6 text-xs font-medium text-slate-600">Monthly limits in the Hub</h3>
            <ul className="mt-2 max-h-64 space-y-4 overflow-y-auto">
              {data.budgets.map((b, i) => (
                <Budget key={i} {...b} />
              ))}
            </ul>
            <p className="mt-6 text-xs text-slate-500">
              This is the Hub&apos;s own count. The credits left on your account are shown in the{" "}
              <a className="font-medium text-brand-700 hover:underline" href="https://platform.claude.com/settings/billing" target="_blank" rel="noreferrer">
                Claude Console
              </a>
              .
            </p>
          </div>
          <div className="lg:col-span-2">
            <ul className="divide-y divide-slate-900/5">
              {data.jobs.map((j) => (
                <li key={j.job} className="p-5">
                  <div className="flex items-baseline justify-between gap-4">
                    <h3 className="text-sm font-medium text-slate-900">{JOB[j.job].label}</h3>
                    <span className="shrink-0 text-sm font-medium tabular-nums text-slate-900">{money(j.usd)}</span>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-xs text-slate-500">
                    <p>{JOB[j.job].what}</p>
                    <p className="tabular-nums">{j.byModel.length > 1 ? j.byModel.map((m) => `${nameOf(m.model)} ${money(m.usd)}`).join(" · ") : count(j.calls)}</p>
                  </div>
                  <div role="group" aria-label={`Model for ${JOB[j.job].label}`} className="mt-4 grid grid-cols-3 gap-2">
                    {WORK_MODELS.map((m) => {
                      const on = j.models.length === 1 && j.models[0] === m.id;
                      const some = !on && j.models.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          aria-pressed={on}
                          disabled={on || busy !== null}
                          onClick={() => choose(j, m.id)}
                          className={cx(
                            "rounded-lg border px-2 py-2 text-left transition-colors sm:px-4",
                            on ? "border-brand-600 bg-brand-600 text-white" : "bg-white/60 text-slate-900 hover:border-brand-500 hover:bg-white",
                            !on && (some ? "border-dashed border-brand-600" : "border-slate-900/10"),
                            busy !== null && "cursor-wait",
                            busy === j.job + m.id && "animate-pulse",
                          )}
                        >
                          <span className="block text-sm font-medium">{nameOf(m.id)}</span>
                          <span className={cx("block text-xs tabular-nums", on ? "text-white/80" : "text-slate-500")}>
                            {Object.values(j.sameWork).some((n) => n > 0) ? `about ${money(j.sameWork[m.id])}` : m === cheapest ? "Cheapest" : `${Math.round(m.inp / cheapest.inp)}× the price`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {(j.models.length > 1 || !WORK_MODELS.some((m) => m.id === j.models[0])) && (
                    <p className="mt-2 text-xs text-amber-800">{j.models.length > 1 ? `Your stores differ: ${j.models.map(nameOf).join(", ")}.` : `Now on ${j.models[0]}.`} Pick one to use it everywhere.</p>
                  )}
                </li>
              ))}
            </ul>
            <p className="border-t border-slate-900/5 px-5 py-4 text-xs text-slate-500">
              The amount on each button is what this month&apos;s work so far would cost on that model. Cheaper models make more mistakes.
              {data.uncountedUsd >= 0.01 && ` ${money(data.uncountedUsd)} from before the Hub counted each job is only in the total.`}
            </p>
          </div>
        </div>
      )}
    </Card>
  );
}

function Budget({ name, usd, budgetUsd }: { name: string; usd: number; budgetUsd: number }) {
  const part = budgetUsd > 0 ? Math.min(1, usd / budgetUsd) : 1;
  return (
    <li>
      <div className="flex items-baseline justify-between gap-4 text-xs">
        <span className="min-w-0 truncate text-slate-600">{name}</span>
        <span className={cx("shrink-0 tabular-nums", part >= 1 ? "font-medium text-rose-700" : "text-slate-900")}>
          {money(usd)} of ${budgetUsd}
          {part >= 1 && ", stopped"}
        </span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-900/5">
        <div className={cx("h-full rounded-full", part >= 1 ? "bg-rose-600" : part >= 0.8 ? "bg-amber-500" : "bg-brand-600")} style={{ width: `${part * 100}%` }} />
      </div>
    </li>
  );
}
