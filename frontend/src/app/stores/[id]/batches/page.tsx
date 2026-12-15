"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { CorrectionsBanner } from "@/components/CorrectionsBanner";
import { Layers } from "lucide-react";
import { Card, Empty, Pagination, SkeletonTable, StatusBadge } from "@/components/ui";
import { dateTime, fetcher, money } from "@/lib/api";
import type { Batch, Paged } from "@/lib/types";

export default function BatchesPage() {
  const { id } = useParams<{ id: string }>();
  const [page, setPage] = useState(1);
  const { data } = useSWR<Paged<Batch>>(`/stores/${id}/batches?page=${page}`, fetcher, { refreshInterval: 5000 });

  if (!data)
    return (
      <Card title="Batches">
        <SkeletonTable rows={8} cols={6} />
      </Card>
    );
  if (!data.total) return <Empty icon={Layers} title="No batches yet">Run a batch from the Overview tab.</Empty>;

  return (
    <div>
      <CorrectionsBanner storeId={id} />
      <Card title="Batches" subtitle={`${data.total} in total`} bodyClassName="px-0 pb-5 pt-0">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-slate-200">
              <tr>
                <th className="table-th">#</th>
                <th className="table-th">Status</th>
                <th className="table-th">Mode</th>
                <th className="table-th num">Progress</th>
                <th className="table-th num">To review</th>
                <th className="table-th num">Pushed</th>
                <th className="table-th num">No change</th>
                <th className="table-th num">Errors</th>
                <th className="table-th num">Claude cost</th>
                <th className="table-th">Started</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((b) => (
                <tr key={b._id} className="transition-colors hover:bg-slate-50">
                  <td className="table-td">
                    <Link className="font-semibold text-brand-700 hover:underline" href={`/stores/${id}/batches/${b._id}`}>
                      #{b.number}
                    </Link>
                  </td>
                  <td className="table-td">
                    <StatusBadge status={b.status} />
                    {b.error && <div className="mt-1 text-xs text-amber-700">{b.error}</div>}
                  </td>
                  <td className="table-td text-slate-600">
                    {b.correct ? "review · correction" : `${b.mode} · ${b.trigger}`}
                  </td>
                  <td className="table-td num">
                    {b.counts.processed}/{b.counts.total}
                  </td>
                  <td className="table-td num">{b.counts.proposed}</td>
                  <td className="table-td num text-emerald-700">{b.counts.pushed}</td>
                  <td className="table-td num text-slate-500">{b.counts.noChange}</td>
                  <td className={`table-td num ${b.counts.errors + b.counts.failed ? "text-rose-600" : "text-slate-400"}`}>{b.counts.errors + b.counts.failed}</td>
                  <td className="table-td num">{money(b.costUsd)}</td>
                  <td className="table-td whitespace-nowrap text-slate-500">{dateTime(b.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-5">
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </div>
      </Card>
    </div>
  );
}
