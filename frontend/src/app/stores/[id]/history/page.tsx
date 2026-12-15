"use client";
import { useParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { ProposalCard } from "@/components/ProposalCard";
import { History } from "lucide-react";
import { Empty, Pagination, Skeleton, cx } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { Paged, Proposal } from "@/lib/types";

const VIEWS = [
  { key: "pushed,reverted,failed", label: "All changes" },
  { key: "pushed", label: "Live on eBay" },
  { key: "reverted", label: "Reverted" },
  { key: "failed", label: "Failed" },
];

export default function HistoryPage() {
  const { id } = useParams<{ id: string }>();
  const [page, setPage] = useState(1);
  const [view, setView] = useState(VIEWS[0].key);
  const { data, mutate } = useSWR<Paged<Proposal>>(`/stores/${id}/proposals?page=${page}&status=${view}`, fetcher);

  return (
    <div className="space-y-4">
      <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            onClick={() => (setView(v.key), setPage(1))}
            className={cx(
              "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              view === v.key ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800",
            )}
          >
            {v.label}
          </button>
        ))}
      </div>
      {!data ? (
        <div className="space-y-4" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36 w-full rounded-xl" />
          ))}
        </div>
      ) : !data.total ? (
        <Empty icon={History} title="No changes yet">Changes appear here once they are pushed to eBay. Every pushed change can be reverted.</Empty>
      ) : (
        <>
          <div className="space-y-4">
            {data.items.map((p) => (
              <ProposalCard key={p._id} storeId={id} p={p} onChange={() => mutate()} />
            ))}
          </div>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}
