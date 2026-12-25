"use client";
import { Phone } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { useTeam } from "@/components/customers/CustomerForm";
import { CallList } from "@/components/phone/CallList";
import { Alert, Card, Empty, Pagination, SkeletonTable } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { CallRecord } from "@/lib/calls";

export default function CallHistoryPage() {
  const [agent, setAgent] = useState("");
  const [show, setShow] = useState("");
  const [page, setPage] = useState(1);
  const team = useTeam();
  const { data, error } = useSWR<{ calls: CallRecord[]; total: number; pageSize: number }>(`/calls?${new URLSearchParams({ agent, show, page: String(page) })}`, fetcher, { keepPreviousData: true });
  if (error && !data) return <Alert>{error.message}</Alert>;
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input w-auto" aria-label="Agent" value={agent} onChange={(e) => (setAgent(e.target.value), setPage(1))}>
          <option value="">All agents</option>
          {team.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select className="input w-auto" aria-label="Which calls" value={show} onChange={(e) => (setShow(e.target.value), setPage(1))}>
          <option value="">All calls</option>
          <option value="out">Calls we made</option>
          <option value="in">Calls we got</option>
          <option value="missed">Missed</option>
        </select>
      </div>
      {!data ? (
        <SkeletonTable rows={6} cols={3} />
      ) : !data.total ? (
        <Empty icon={Phone} title="No calls here">
          Calls show up as soon as they are made.
        </Empty>
      ) : (
        <Card bodyClassName="p-0">
          <CallList calls={data.calls} />
          <div className="px-5 pb-4">
            <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </div>
        </Card>
      )}
    </>
  );
}
