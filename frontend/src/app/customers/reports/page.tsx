"use client";
import { CircleDollarSign, FileText, MessageCircle, Users } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import useSWR from "swr";
import { Alert, Button, Card, SkeletonStats, Stat, Table } from "@/components/ui";
import { fetcher } from "@/lib/api";
import { DETAILS, labelOf, moneyText, PART_CATEGORIES, SOURCES, type CrmStats, type Detail, type StatRow } from "@/lib/customers";

const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : "—");

export default function ReportsPage() {
  const [days, setDays] = useState(30);
  const { data, error } = useSWR<CrmStats>(`/customers/stats?days=${days}`, fetcher, { keepPreviousData: true });
  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <SkeletonStats />;
  const t = data.totals;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {[7, 30, 90].map((d) => (
          <Button key={d} size="sm" variant={days === d ? "primary" : "secondary"} aria-pressed={days === d} onClick={() => setDays(d)}>
            Last {d} days
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="New customers" value={t.total} hint={`came in over ${data.days} days`} icon={Users} tone="brand" />
        <Stat label="Contacted" value={pct(t.contacted, t.total)} hint={`${t.contacted} of them`} icon={MessageCircle} />
        <Stat label="Quoted" value={pct(t.quoted, t.total)} hint={`${t.quoted} of them`} icon={FileText} />
        <Stat label="Sales" value={data.sales} hint={moneyText(data.revenue) || "no amounts entered"} icon={CircleDollarSign} tone={data.sales ? "green" : "default"} />
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <Breakdown title="By agent" rows={data.by.agent} name={(k) => k || "Not assigned"} />
        <Breakdown title="By part" rows={data.by.category} name={(k) => (k ? labelOf(PART_CATEGORIES, k) : "Not known yet")} />
        <Breakdown title="By source" rows={data.by.source} name={(k) => labelOf(SOURCES, k)} />
        <Breakdown title="By country" rows={data.by.country} name={(k) => k || "Not known"} />
        {data.by.ad.length > 0 && (
          <Breakdown
            title="By ad or post"
            rows={data.by.ad}
            name={(k) => (
              <a href={k} target="_blank" rel="noreferrer" className="break-all text-brand-700 hover:underline">
                {k.replace(/^https:\/\/(www\.)?/, "")}
              </a>
            )}
          />
        )}
        <Card title="Why deals were lost" bodyClassName="p-0">
          {!data.lostReasons.length ? (
            <p className="p-5 text-sm text-slate-500">No new customer was lost.</p>
          ) : (
            <Table bare>
              <tbody>
                {data.lostReasons.map((r) => (
                  <tr key={r.reason}>
                    <td className="table-td">{r.reason || <span className="text-slate-400">No reason given</span>}</td>
                    <td className="table-td num">{r.n}</td>
                    <td className="table-td num text-slate-500">{pct(r.n, t.lost)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        <Card title="Details still missing" subtitle="Open a list to ask these customers" bodyClassName="p-0">
          <Table bare>
            <tbody>
              {(Object.entries(data.missing) as [Detail, number][])
                .sort((a, b) => b[1] - a[1])
                .map(([d, n]) => (
                  <tr key={d}>
                    <td className="table-td">
                      <Link href={`/customers/all?missing=${d}`} className="text-brand-700 hover:underline">
                        {DETAILS[d]}
                      </Link>
                    </td>
                    <td className="table-td num">{n}</td>
                    <td className="table-td num text-slate-500">{pct(n, t.total)}</td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </Card>
      </div>
    </div>
  );
}

function Breakdown({ title, rows, name }: { title: string; rows: StatRow[]; name: (key: string) => ReactNode }) {
  return (
    <Card title={title} bodyClassName="p-0">
      {!rows.length ? (
        <p className="p-5 text-sm text-slate-500">Nobody came in.</p>
      ) : (
        <Table bare>
          <thead>
            <tr>
              <th className="table-th"></th>
              <th className="table-th num">Customers</th>
              <th className="table-th num">Contacted</th>
              <th className="table-th num">Quoted</th>
              <th className="table-th num">Won</th>
              <th className="table-th num">Lost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="table-td font-medium text-slate-800">{name(r.key)}</td>
                <td className="table-td num">{r.total}</td>
                <td className="table-td num">{pct(r.contacted, r.total)}</td>
                <td className="table-td num">{pct(r.quoted, r.total)}</td>
                <td className="table-td num">{r.won}</td>
                <td className="table-td num">{r.lost}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
