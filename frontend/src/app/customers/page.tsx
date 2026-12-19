"use client";
import { ChevronLeft, ChevronRight, MessageCircle, Plus, Target, Trophy, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { LostDialog } from "@/components/customers/bits";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx, Empty, SkeletonStats, Stat, Table, Toggle } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import { ACTIVITIES, addDays, dayText, labelOf, moneyText, stageOf, STAGES, type Deal, type TeamReport } from "@/lib/customers";
import { AVAIL } from "@/lib/leads";
import { fmt } from "@/lib/quotes";

const agentName = (n: string) => n || "Not assigned";
const listHref = (p: Record<string, string>) => `/customers/all?${new URLSearchParams(p)}`;

export default function TeamProgressPage() {
  const [day, setDay] = useState("");
  const { data, error, mutate } = useSWR<TeamReport>(`/customers/report${day ? `?day=${day}` : ""}`, fetcher, { keepPreviousData: true, refreshInterval: 60_000 });

  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <SkeletonStats />;
  const t = data.totals;
  const isToday = data.day === data.today;
  const when = isToday ? "today" : `on ${dayText(data.day)}`;
  const go = (d: string) => setDay(d >= data.today ? "" : d);
  const closing = data.deals.filter((d) => d.stage === "closing");
  const quoted = data.deals.filter((d) => d.stage === "quoted");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" aria-label="Day before" onClick={() => go(addDays(data.day, -1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <input type="date" aria-label="Day" className="input w-auto" max={data.today} value={data.day} onChange={(e) => e.target.value && go(e.target.value)} />
        <Button size="sm" variant="secondary" aria-label="Day after" disabled={isToday} onClick={() => go(addDays(data.day, 1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        {!isToday && (
          <Button size="sm" variant="ghost" onClick={() => go(data.today)}>
            Back to today
          </Button>
        )}
      </div>

      <TeamNames team={data.team} autoAssign={data.autoAssign} onSaved={() => mutate()} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Close to win" value={t.closing} hint={moneyText(t.closingValue) || "right now"} icon={Target} tone="brand" />
        <Stat label={`Won ${when}`} value={t.won} hint={moneyText(t.wonValue) || (t.lost ? `${t.lost} lost` : "no sale yet")} icon={Trophy} tone={t.won ? "green" : "default"} />
        <Stat label={`Contacts ${when}`} value={t.contacts} hint={data.countsReplies ? "WhatsApp replies and logged calls, visits" : "calls, messages, visits logged"} icon={MessageCircle} />
        <Stat label="Follow-ups missed" value={t.overdue} hint="their date has passed" icon={TriangleAlert} tone={t.overdue ? "red" : "default"} href={listHref({ due: "1" })} />
      </div>

      <Card title={`Close to win (${closing.length})`} subtitle="As it stands now" bodyClassName="p-0">
        {closing.length ? (
          <Deals deals={closing} today={data.today} onChanged={() => mutate()} />
        ) : (
          <Empty className="m-5" icon={Target} title="No deal is marked close to win">
            When a customer is about to buy, the agent sets their stage to “Close to win”. Quoted customers below can be moved there.
          </Empty>
        )}
      </Card>

      <Card title="Agents" subtitle={`What each one did ${when}, and what they have open now`} bodyClassName="p-0">
        {data.agents.length ? (
          <Table bare>
            <thead>
              <tr>
                <th className="table-th">Agent</th>
                <th className="table-th num">Close to win</th>
                <th className="table-th num">Won</th>
                <th className="table-th num">Lost</th>
                <th className="table-th num">Contacts</th>
                <th className="table-th num">New</th>
                <th className="table-th num">Quoted</th>
                <th className="table-th num">All open</th>
                <th className="table-th num">Missed</th>
              </tr>
            </thead>
            <tbody>
              {data.agents.map((a) => {
                const idle = !!a.name && !a.contacts && !a.won && !a.lost && !a.toClosing;
                return (
                  <tr key={a.name}>
                    <td className="table-td">
                      <Link href={listHref({ assignee: a.name || "-" })} className="font-medium text-slate-900 hover:underline">
                        {agentName(a.name)}
                      </Link>
                      {idle && <div className="text-xs text-rose-600">nothing logged {when}</div>}
                    </td>
                    <td className="table-td num">
                      <span className={cx("font-semibold", a.closing ? "text-brand-700" : "text-slate-400")}>{a.closing}</span>
                      {a.toClosing > 0 && <span className="text-xs text-emerald-700"> +{a.toClosing}</span>}
                      <div className="whitespace-nowrap text-xs text-slate-500">{moneyText(a.closingValue)}</div>
                    </td>
                    <td className="table-td num">
                      <span className={cx("font-semibold", a.won ? "text-emerald-700" : "text-slate-400")}>{a.won}</span>
                      <div className="whitespace-nowrap text-xs text-slate-500">{moneyText(a.wonValue)}</div>
                    </td>
                    <td className="table-td num">{a.lost}</td>
                    <td className="table-td num">{a.contacts}</td>
                    <td className="table-td num">{a.added}</td>
                    <td className="table-td num">{a.quoted}</td>
                    <td className="table-td num">{a.open}</td>
                    <td className={cx("table-td num", a.overdue > 0 && "font-semibold text-rose-700")}>{a.overdue}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : (
          <p className="p-5 text-sm text-slate-500">Add your agents above, then give them leads.</p>
        )}
      </Card>

      <Unassigned data={data} onChanged={() => mutate()} />

      <Card title={`Quoted, waiting for an answer (${quoted.length})`} subtitle="As it stands now" bodyClassName="p-0">
        {quoted.length ? <Deals deals={quoted} today={data.today} onChanged={() => mutate()} /> : <p className="p-5 text-sm text-slate-500">Nobody is waiting on a quotation.</p>}
      </Card>

      <Card title={`What happened ${when}`}>
        {!data.events.length ? (
          <p className="text-sm text-slate-500">Nothing was logged {when}.</p>
        ) : (
          <ul className="space-y-3">
            {data.events.map((e) => (
              <li key={e.id} className="flex gap-3 text-sm">
                <span className="w-16 shrink-0 text-xs leading-5 text-slate-400">{new Date(e.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
                <div className="min-w-0">
                  <span className="font-medium text-slate-800">{agentName(e.by)}</span>
                  <span className="text-slate-500"> · {e.type === "stage" ? `${stageOf(e.from).label} → ${stageOf(e.to).label}` : labelOf(ACTIVITIES, e.type)} · </span>
                  <Link href={`/customers/${e.customerId}`} className="text-brand-700 hover:underline">
                    {e.name}
                  </Link>
                  {e.text && <p className="break-words text-slate-600">{e.text}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function Deals({ deals, today, onChanged }: { deals: Deal[]; today: string; onChanged: () => void }) {
  const [busy, setBusy] = useState("");
  const [losing, setLosing] = useState<Deal | null>(null);
  async function move(d: Deal, stage: string, lostReason?: string) {
    if (stage === "lost" && !lostReason) return setLosing(d);
    setLosing(null);
    setBusy(d.id);
    try {
      await api(`/customers/${d.id}`, { method: "PATCH", body: { stage, ...(lostReason ? { lostReason } : {}) } });
      toast.success(`${d.name}: ${stageOf(stage).label}`);
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }
  return (
    <>
    {losing && <LostDialog name={losing.name} onCancel={() => setLosing(null)} onPick={(r) => move(losing, "lost", r)} />}
    <Table bare>
      <thead>
        <tr>
          <th className="table-th">Customer</th>
          <th className="table-th">Agent</th>
          <th className="table-th num">Value</th>
          <th className="table-th">Should close</th>
          <th className="table-th">Last contact</th>
          <th className="table-th">Stage</th>
        </tr>
      </thead>
      <tbody>
        {deals.map((d) => (
          <tr key={d.id}>
            <td className="table-td max-w-xs">
              <Link href={`/customers/${d.id}`} className="font-medium text-slate-900 hover:underline">
                {d.name}
              </Link>
              {d.interest === "hot" && (
                <span className="ml-1.5">
                  <Badge color="red">Hot</Badge>
                </span>
              )}
              <div className="truncate text-xs text-slate-500">{[d.lookingFor, d.vehicle].filter(Boolean).join(" · ")}</div>
            </td>
            <td className={cx("table-td whitespace-nowrap font-medium", d.assignee ? "text-slate-900" : "text-rose-600")}>{agentName(d.assignee)}</td>
            <td className="table-td num whitespace-nowrap">{d.value ? fmt(d.value.amount, d.value.currency) : "—"}</td>
            <td className={cx("table-td whitespace-nowrap", d.closeOn && d.closeOn < today && "font-medium text-rose-700")}>{d.closeOn ? dayText(d.closeOn) : "—"}</td>
            <td className="table-td whitespace-nowrap">
              {d.lastContactAt ? timeAgo(d.lastContactAt) : "not yet"}
              {d.followUpOn && <div className={cx("text-xs", d.followUpOn < today ? "text-rose-700" : "text-slate-500")}>follow up {dayText(d.followUpOn)}</div>}
            </td>
            <td className="table-td">
              <select className="input w-auto" aria-label={`Stage of ${d.name}`} value={d.stage} disabled={!!busy} onChange={(e) => move(d, e.target.value)}>
                {STAGES.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
    </>
  );
}

/** the agents: shared with Leads > WATI & team */
function TeamNames({ team, autoAssign, onSaved }: { team: string[]; autoAssign: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(next: string[], share = autoAssign) {
    setBusy(true);
    try {
      await api("/leads/settings", { method: "PUT", body: { team: next, autoAssign: share } });
      setName("");
      onSaved();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(n: string) {
    if (await confirmDialog(`Take ${n} off the team?\n\nTheir customers stay under their name until you give them to somebody else.`, { confirmLabel: "Remove" })) await save(team.filter((x) => x !== n));
  }
  if (team.length && !open)
    return (
      <p className="!mt-3 text-sm text-slate-500">
        Team: {team.join(", ")}. {autoAssign ? "New customers are shared out in turn." : "New customers wait for you to assign them."}{" "}
        <button className="font-medium text-brand-700 hover:underline" onClick={() => setOpen(true)}>
          Edit
        </button>
      </p>
    );
  return (
    <Card title={team.length ? "Your team" : "Start by adding your agents"}>
      {!team.length && <p className="mb-3 text-sm text-slate-600">Leads and customers are counted for the agent they are assigned to.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {team.map((n) => (
          <span key={n} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-3 pr-1.5 text-sm text-slate-700">
            {n}
            <button aria-label={`Remove ${n}`} disabled={busy} className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700" onClick={() => remove(n)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        <form
          className="flex gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (name.trim()) save([...team, name.trim()]);
          }}
        >
          <input className="input w-40" aria-label="Agent's name" placeholder="Agent's name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="secondary" loading={busy} disabled={!name.trim()}>
            <Plus className="h-4 w-4" /> Add
          </Button>
        </form>
        {open && (
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Done
          </Button>
        )}
      </div>
      {team.length > 0 && (
        <div className="mt-4">
          <Toggle checked={autoAssign} disabled={busy} onChange={(v) => save(team, v)} label="Share new customers out between the team, one each in turn" />
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">Use the names agents have in WATI (for example &quot;Taha CS&quot;), so their replies there count for them.</p>
    </Card>
  );
}

/** open WhatsApp leads nobody has: pick some and give them to an agent */
function Unassigned({ data, onChanged }: { data: TeamReport; onChanged: () => void }) {
  const { count, leads } = data.unassigned;
  const [picked, setPicked] = useState<string[]>([]);
  const [agent, setAgent] = useState("");
  const [busy, setBusy] = useState(false);
  if (!count) return null;
  const ids = picked.filter((id) => leads.some((l) => l.id === id)); // the list refreshes: somebody else may have taken one
  async function assign() {
    setBusy(true);
    try {
      const r = await api<{ assigned: number }>("/customers/assign-leads", { body: { leadIds: ids, assignee: agent } });
      toast.success(`${r.assigned} ${r.assigned === 1 ? "lead" : "leads"} given to ${agent}`);
      setPicked([]);
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card
      title={`Leads without an agent (${count})`}
      subtitle={count > leads.length ? `The newest ${leads.length}; the rest follow as you assign these` : "Nobody is working on these"}
      bodyClassName="p-0"
      actions={
        data.team.length ? (
          <>
            <select className="input w-auto" aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="">Choose an agent</option>
              {data.team.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            <Button loading={busy} disabled={!ids.length || !agent} onClick={assign}>
              Assign {ids.length || ""}
            </Button>
          </>
        ) : (
          <span className="text-xs text-slate-500">Add your agents first</span>
        )
      }
    >
      <label className="flex items-center gap-3 border-b border-slate-100 px-5 py-2 text-xs font-medium text-slate-500">
        <input type="checkbox" checked={ids.length === leads.length} onChange={(e) => setPicked(e.target.checked ? leads.map((l) => l.id) : [])} />
        Select all shown
      </label>
      <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
        {leads.map((l) => (
          <li key={l.id} className="flex items-center gap-3 px-5 py-2 text-sm">
            <input type="checkbox" aria-label={`Select ${l.name}`} checked={ids.includes(l.id)} onChange={(e) => setPicked(e.target.checked ? [...ids, l.id] : ids.filter((x) => x !== l.id))} />
            <div className="min-w-0 flex-1">
              <Link href={`/leads?id=${l.id}`} className="font-medium text-slate-900 hover:underline">
                {l.name}
              </Link>
              <div className="truncate text-xs text-slate-500">{[l.request, l.vehicle].filter(Boolean).join(" · ") || "—"}</div>
            </div>
            <Badge color={AVAIL[l.availability].color}>{AVAIL[l.availability].label}</Badge>
            <span className="hidden w-16 shrink-0 text-right text-xs text-slate-400 sm:block">{timeAgo(l.at)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
