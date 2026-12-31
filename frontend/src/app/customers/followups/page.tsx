"use client";
import { CalendarCheck, Check } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import useSWR from "swr";
import { AgentFilter, Heat } from "@/components/customers/bits";
import { useTeam } from "@/components/customers/CustomerForm";
import { CallButton } from "@/components/phone/CallButton";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx, Empty, SkeletonTable } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import { addDays, dayText, stageOf, type CrmCard, type FollowUps } from "@/lib/customers";

export default function FollowUpsPage() {
  return (
    <Suspense fallback={<SkeletonTable rows={6} cols={3} />}>
      <List />
    </Suspense>
  );
}

function List() {
  // "?assignee=Ali" from their dashboard
  const params = useSearchParams();
  const [agent, setAgent] = useState(params.get("assignee") ?? "");
  const team = useTeam(agent === "-" ? "" : agent);
  const { data, error, mutate } = useSWR<FollowUps>(`/customers/followups${agent ? `?assignee=${encodeURIComponent(agent)}` : ""}`, fetcher, { keepPreviousData: true, refreshInterval: 60_000 });
  const [busy, setBusy] = useState("");

  async function plan(c: CrmCard, followUpOn: string) {
    setBusy(c.id);
    try {
      await api(`/customers/${c.id}`, { method: "PATCH", body: { followUpOn, ...(followUpOn ? {} : { followUpNote: "" }) } });
      toast.success(followUpOn ? `${c.name}: ${dayText(followUpOn)}` : `${c.name}: done`);
      await mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }

  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <SkeletonTable rows={6} cols={3} />;

  const row = (c: CrmCard, when: ReactNode, planned: boolean) => (
    <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm">
      <div className="min-w-[14rem] flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link href={`/customers/${c.id}`} className="font-medium text-slate-900 hover:underline">
            {c.name}
          </Link>
          <Badge color={stageOf(c.stage).color}>{stageOf(c.stage).label}</Badge>
          <Heat interest={c.interest} stage={c.stage} />
        </div>
        <p className="line-clamp-2 break-words text-xs text-slate-600">{planned ? c.followUpNote || [c.lookingFor, c.vehicle].filter(Boolean).join(" · ") : c.lastMessage || c.lookingFor}</p>
        <p className={cx("text-xs", c.assignee ? "text-slate-500" : "text-rose-600")}>{c.assignee || "Not assigned"}</p>
      </div>
      <div className="text-xs">{when}</div>
      <div className="flex gap-1">
        <CallButton number={c.phone} name={c.name} />
        {planned && (
          <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => plan(c, "")}>
            <Check className="h-3.5 w-3.5" /> Done
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => plan(c, addDays(data.today, 1))}>
          Tomorrow
        </Button>
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => plan(c, addDays(data.today, 3))}>
          3 days
        </Button>
      </div>
    </li>
  );
  const section = (title: string, subtitle: string, list: FollowUps["due"], render: (c: CrmCard) => ReactNode) =>
    list.count > 0 && (
      <Card title={`${title} (${list.count})`} subtitle={list.count > list.rows.length ? `${subtitle} The first ${list.rows.length} are shown.` : subtitle} bodyClassName="p-0">
        <ul className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto">{list.rows.map(render)}</ul>
      </Card>
    );
  const nothing = !data.overdue.count && !data.due.count && !data.waiting.count && !data.upcoming.count;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <AgentFilter value={agent} team={team} onChange={setAgent} />
        {data.noPlan > 0 && <p className="text-sm text-slate-500">{data.noPlan} open {data.noPlan === 1 ? "deal has" : "deals have"} no follow-up planned.</p>}
      </div>
      {nothing && (
        <Empty icon={CalendarCheck} title="Nobody to get back to">
          Customers who wrote and follow-ups your agents plan show here.
        </Empty>
      )}
      {section("Missed", "Their date has passed.", data.overdue, (c) => row(c, <span className="font-medium text-rose-700">{dayText(c.followUpOn)}</span>, true))}
      {section("Today", "Planned for today.", data.due, (c) => row(c, <span className="font-medium text-slate-700">today</span>, true))}
      {section("Waiting for an answer", "They wrote after our last contact, newest first.", data.waiting, (c) =>
        row(c, <span className="font-medium text-rose-700">wrote {timeAgo(c.lastInboundAt)}</span>, false),
      )}
      {section("Coming up", "Planned for later.", data.upcoming, (c) => row(c, <span className="text-slate-600">{dayText(c.followUpOn)}</span>, true))}
    </div>
  );
}
