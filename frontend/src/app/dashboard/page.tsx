"use client";
import { Bell, CalendarCheck, Hourglass, ListTodo, Store as StoreIcon, UserCheck } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import useSWR from "swr";
import { AiTile } from "@/components/AiCard";
import { CheckInCard } from "@/components/CheckIn";
import { CallButton } from "@/components/phone/CallButton";
import { AlertList } from "@/components/team/AlertList";
import { DayLegend, DayStrip, Led, looksOf, ORDER } from "@/components/team/bits";
import { PromiseList, usePromises } from "@/components/team/Promises";
import { Alert, Badge, Card, cx, Empty, SkeletonStats, SkeletonTable, Stat } from "@/components/ui";
import { fetcher, timeAgo } from "@/lib/api";
import { dayText, stageOf, type CrmCard } from "@/lib/customers";
import { live } from "@/lib/live";
import { useMe } from "@/lib/me";
import { clock, clockText, dayLabel, SHIFT_LABEL, todayPk, type AttendanceSummary, type TeamAlerts, type TeamBoard } from "@/lib/team";
import type { Store } from "@/lib/types";

interface Dashboard {
  waiting: number;
  overdue: number;
  due: number;
  newLeads: number;
  unassigned: number;
  leadsToday: number;
  leadsYesterday: number;
  quotesToday: number;
  callsToday: number;
  contactsToday: number;
  closing: number;
  wonThisMonth: number;
  next: (Pick<CrmCard, "id" | "name" | "phone" | "stage" | "assignee" | "lookingFor" | "vehicle" | "lastMessage" | "followUpOn" | "followUpNote" | "lastInboundAt"> & { why: "overdue" | "due" | "waiting" })[];
  agents: { name: string; contacts: number }[];
  attendance: AttendanceSummary | null;
}

export default function DashboardPage() {
  const { me, admin } = useMe();
  const { data, error } = useSWR<Dashboard>("/dashboard", fetcher, live(60_000));
  if (!me) return null;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Karachi", hour: "numeric", hourCycle: "h23" }).format(new Date()));
  const first = (me.name || "").trim().split(/\s+/)[0];
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          {hour < 5 || hour >= 17 ? "Good evening" : hour < 12 ? "Good morning" : "Good afternoon"}
          {first && `, ${first}`}
        </h1>
        <p className="mt-0.5 text-sm text-slate-500">{dayLabel(todayPk())}</p>
      </div>
      <CheckInCard user={me} />
      {error && <Alert kind="warning">Couldn&apos;t load the numbers: {error.message}</Alert>}
      {data ? admin ? <AdminView d={data} /> : <MemberView d={data} name={me.name ?? ""} /> : !error && <SkeletonStats />}
    </div>
  );
}

const Tiles = ({ five, children }: { five?: boolean; children: ReactNode }) => <div className={cx("grid grid-cols-2 gap-4", five ? "md:grid-cols-3 xl:grid-cols-5" : "lg:grid-cols-4")}>{children}</div>;

function MemberView({ d, name }: { d: Dashboard; name: string }) {
  const own = `assignee=${encodeURIComponent(name)}`;
  return (
    <>
      <Tiles>
        <Stat label="Waiting for my answer" value={d.waiting} tone={d.waiting ? "yellow" : "default"} href={`/customers/followups?${own}`} />
        <Stat label="My follow-ups today" value={d.due + d.overdue} tone={d.overdue ? "red" : "default"} hint={d.overdue ? `${d.overdue} overdue` : "None overdue"} href={`/customers/followups?${own}`} />
        <Stat label="My new leads" value={d.newLeads} hint={d.unassigned ? `${d.unassigned} more without an agent` : undefined} href={`/leads?status=new&${own}`} />
        <Stat label="My contacts today" value={d.contactsToday} hint={`${d.callsToday} calls · ${d.quotesToday} quotations`} />
      </Tiles>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <div className="space-y-6">
            <PromisedCard mine />
            <Next d={d} mine={own} />
          </div>
        </div>
        <div className="space-y-6">
          <MyAttendance a={d.attendance} />
          <Card title="My deals">
            <dl className="space-y-2 text-sm">
              <Line label="Close to win" value={d.closing} />
              <Line label="Won this month" value={d.wonThisMonth} />
            </dl>
          </Card>
        </div>
      </div>
    </>
  );
}

function AdminView({ d }: { d: Dashboard }) {
  const { data: alerts } = useSWR<TeamAlerts>("/team/alerts", fetcher, live(30_000));
  return (
    <>
      <Tiles five>
        <Stat label="New leads today" value={d.leadsToday} hint={`${d.leadsYesterday} yesterday`} href="/leads" />
        <Stat label="Customers waiting" value={d.waiting} tone={d.waiting ? "yellow" : "default"} hint={d.unassigned ? `${d.unassigned} leads without an agent` : "Every lead has an agent"} href="/customers/followups" />
        <Stat label="Follow-ups today" value={d.due + d.overdue} tone={d.overdue ? "red" : "default"} hint={d.overdue ? `${d.overdue} overdue` : "None overdue"} href="/customers/followups" />
        <Stat label="Close to win" value={d.closing} hint={`${d.wonThisMonth} won this month`} href="/customers/pipeline" />
        <AiTile />
      </Tiles>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <TeamNow />
          <PromisedCard />
          <Next d={d} />
          <Stores />
        </div>
        <div className="space-y-6">
          <Card title="Team alerts" icon={Bell} bodyClassName="p-0" actions={<More href="/team/summary">Summary</More>}>
            <AlertList alerts={(alerts?.alerts ?? []).slice(0, 6)} empty={alerts ? "No alerts in the last three days." : "Loading…"} />
          </Card>
          <Card title="Work today" subtitle={`${d.contactsToday} customer contacts · ${d.callsToday} calls · ${d.quotesToday} quotations`} actions={<More href="/customers">Team progress</More>}>
            {d.agents.length ? (
              <dl className="space-y-2 text-sm">
                {d.agents.slice(0, 8).map((a) => (
                  <Line key={a.name} label={a.name || "No name"} value={`${a.contacts} ${a.contacts === 1 ? "contact" : "contacts"}`} />
                ))}
              </dl>
            ) : (
              <p className="text-sm text-slate-500">No customer contact logged yet today.</p>
            )}
          </Card>
          <MyAttendance a={d.attendance} />
        </div>
      </div>
    </>
  );
}

/** "we will let you know", and nothing since */
function PromisedCard({ mine }: { mine?: boolean }) {
  const { data } = usePromises();
  if (!data || (!mine && !data.promises.length)) return null;
  const due = data.promises.filter((p) => p.due).length;
  return (
    <Card
      title={mine ? "You promised an answer" : "Promised an answer, still waiting"}
      icon={Hourglass}
      subtitle={due ? `${due} waiting for more than ${data.afterHours} hours` : `${mine ? "You told them" : "They were told"} “we will let you know”. ${mine ? "You are" : "The member is"} reminded after ${data.afterHours} hours.`}
      bodyClassName="p-0"
      actions={mine ? undefined : <More href="/team/promises">All</More>}
    >
      <PromiseList promises={mine ? data.promises : data.promises.slice(0, 5)} showBy={!mine} empty="No customer is waiting for an answer you promised." />
    </Card>
  );
}

const More = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="text-xs font-medium text-brand-700 hover:underline">
    {children}
  </Link>
);
const Line = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3">
    <dt className="min-w-0 truncate text-slate-600">{label}</dt>
    <dd className="shrink-0 font-medium tabular-nums text-slate-900">{value}</dd>
  </div>
);

const WHY = { overdue: { label: "Overdue", color: "red" }, due: { label: "Today", color: "blue" }, waiting: { label: "Waiting", color: "yellow" } } as const;

function Next({ d, mine }: { d: Dashboard; /** "assignee=Ali" */ mine?: string }) {
  return (
    <Card title={mine ? "Do next" : "Needs an answer"} icon={ListTodo} subtitle="Overdue follow-ups first, then today's, then customers waiting for an answer" bodyClassName="p-0" actions={<More href={`/customers/followups${mine ? `?${mine}` : ""}`}>{mine ? "All my follow-ups" : "All follow-ups"}</More>}>
      {d.next.length ? (
        <ul className="divide-y divide-slate-900/5">
          {d.next.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/customers/${c.id}`} className="truncate font-medium text-slate-900 hover:underline">
                    {c.name}
                  </Link>
                  <Badge color={WHY[c.why].color}>{WHY[c.why].label}</Badge>
                </div>
                <p className="truncate text-xs text-slate-600">{(c.why === "waiting" ? c.lastMessage : c.followUpNote) || [c.lookingFor, c.vehicle].filter(Boolean).join(" · ") || stageOf(c.stage).label}</p>
                <p className="text-xs text-slate-500">
                  {c.why === "waiting" ? `Wrote ${timeAgo(c.lastInboundAt)}` : dayText(c.followUpOn)}
                  {!mine && <span className={cx(!c.assignee && "text-rose-700")}> · {c.assignee || "Not assigned"}</span>}
                </p>
              </div>
              <CallButton number={c.phone} name={c.name} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-6 text-sm text-slate-500">Nothing is waiting. {mine ? "Pick a new lead from the inbox." : ""}</p>
      )}
    </Card>
  );
}

function MyAttendance({ a }: { a: AttendanceSummary | null }) {
  if (!a?.days.length) return null;
  return (
    <Card title="My attendance, last 30 days" icon={CalendarCheck}>
      <dl className="space-y-2 text-sm">
        <Line label="On time" value={`${a.onTime} of ${a.expected}`} />
        <Line label="Late" value={a.late} />
        <Line label="Didn't come" value={a.missed} />
        {a.usualArrival && <Line label="Usually arrive" value={clockText(a.usualArrival)} />}
      </dl>
      <div className="mt-4 space-y-2">
        <DayStrip days={a.days} />
        <DayLegend />
      </div>
    </Card>
  );
}

function TeamNow() {
  const { data } = useSWR<TeamBoard>("/team", fetcher, live(30_000));
  return (
    <Card title="Team now" icon={UserCheck} bodyClassName="p-0" actions={<More href="/team">Open Team</More>}>
      {data ? (
        <div className="grid divide-y divide-slate-900/5 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
          {data.shifts.map((s) => {
            const people = [...s.people].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
            return (
              <div key={s.key} className="px-5 py-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-medium text-slate-900">{SHIFT_LABEL[s.key]}</h3>
                  <span className="text-xs text-slate-500">
                    {people.filter((p) => p.status === "active").length} of {people.length} checked in
                  </span>
                </div>
                <ul className="mt-3 space-y-2.5">
                  {people.slice(0, 8).map((p) => (
                    <li key={p.id} className="flex items-center gap-2.5 text-sm">
                      <Led status={p.status} looks={looksOf(p)} />
                      <span className="min-w-0 flex-1 truncate text-slate-800">{p.name}</span>
                      <span className={cx("shrink-0 text-xs", looksOf(p).text)}>{p.status === "active" && p.wati?.state !== "idle" && p.wati?.state !== "unlinked" ? `Since ${clock(p.periods.at(-1)?.in)}` : looksOf(p).label}</span>
                    </li>
                  ))}
                  {people.length > 8 && <li className="text-xs text-slate-500">and {people.length - 8} more</li>}
                  {!people.length && <li className="text-sm text-slate-500">Nobody is in this shift yet.</li>}
                </ul>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="px-5">
          <SkeletonTable rows={3} cols={2} />
        </div>
      )}
    </Card>
  );
}

function Stores() {
  const { data } = useSWR<{ stores: Store[] }>("/stores", fetcher, live(60_000));
  if (!data) return null;
  const stores = data.stores.filter((s) => s.purpose !== "service"); // those have their own page
  if (!stores.length)
    return (
      <Empty title="No eBay store connected" icon={StoreIcon}>
        <Link href="/stores" className="text-brand-700 hover:underline">
          Connect a store
        </Link>
      </Empty>
    );
  const n = (v?: number | null) => v ?? "—";
  return (
    <Card title="eBay stores" icon={StoreIcon} bodyClassName="p-0" actions={<More href="/stores">All stores</More>}>
      <div className="overflow-x-auto">
        <table className="data-table min-w-full text-sm">
          <thead>
            <tr>
              <th className="table-th !bg-transparent">Store</th>
              <th className="table-th num !bg-transparent">Orders today</th>
              <th className="table-th num !bg-transparent">To ship</th>
              <th className="table-th num !bg-transparent">Unread</th>
              <th className="table-th num !bg-transparent">Returns</th>
              <th className="table-th num !bg-transparent">To review</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((s) => (
              <tr key={s.id}>
                <td className="table-td">
                  <Link href={`/stores/${s.id}`} className="font-medium text-slate-900 hover:underline">
                    {s.name}
                  </Link>
                  {s.connectionRejectedAt && <div className="text-xs text-rose-700">Reconnect needed</div>}
                </td>
                <td className="table-td num">{n(s.counts?.ordersToday)}</td>
                <td className="table-td num">{n(s.counts?.awaitingShipment)}</td>
                <td className="table-td num">{n(s.counts?.unreadMessages)}</td>
                <td className="table-td num">{n(s.counts?.openReturns)}</td>
                <td className="table-td num">{n(s.stats?.pendingReview)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
