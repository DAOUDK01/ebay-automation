"use client";
import { confirmDialog } from "@/components/confirm";
import { ArrowLeft, Inbox, Layers } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { BatchProgress } from "@/components/BatchProgress";
import { Modal } from "@/components/feedback/Modal";
import { ProposalCard } from "@/components/ProposalCard";
import { toast } from "@/components/toast";
import { Alert, Button, Card, Empty, Skeleton, StatusBadge, cx } from "@/components/ui";
import { api, dateTime, fetcher, money } from "@/lib/api";
import type { Batch, Proposal } from "@/lib/types";

const FILTERS = [
  { key: "review", label: "To review", match: (p: Proposal) => ["proposed", "approved"].includes(p.status) },
  { key: "pushed", label: "Pushed", match: (p: Proposal) => ["pushed", "reverted"].includes(p.status) },
  { key: "problems", label: "Errors", match: (p: Proposal) => ["error", "failed"].includes(p.status) },
  { key: "other", label: "No change / rejected", match: (p: Proposal) => ["no_change", "skipped", "rejected"].includes(p.status) },
  { key: "all", label: "All", match: () => true },
];

export default function BatchReviewPage() {
  const { id, batchId } = useParams<{ id: string; batchId: string }>();
  const { data, mutate } = useSWR<{ batch: Batch; proposals: Proposal[] }>(`/stores/${id}/batches/${batchId}`, fetcher, {
    // live progress: poll every 2s while optimizing/pushing; slow poll shortly after a push to show the summary
    refreshInterval: (d) =>
      d && ["running", "pushing"].includes(d.batch.status)
        ? 2000
        : d?.batch.push?.finishedAt && Date.now() - new Date(d.batch.push.finishedAt).getTime() < 5 * 60_000
          ? 15000
          : 0,
  });
  const [filter, setFilter] = useState("review");
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState(false);

  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.key, data?.proposals.filter(f.match).length ?? 0])),
    [data],
  );

  if (!data)
    return (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-8 w-96 max-w-full rounded-lg" />
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-40 rounded-xl" />
        ))}
      </div>
    );
  const { batch, proposals } = data;
  const approved = proposals.filter((p) => p.status === "approved").length;
  const proposed = proposals.filter((p) => p.status === "proposed").length;
  const shown = proposals.filter(FILTERS.find((f) => f.key === filter)!.match);

  async function approveAll() {
    setBusy("approve");
    try {
      const r = await api<{ approved: number }>(`/stores/${id}/batches/${batchId}/approve-all`, { method: "POST" });
      toast.success(`${r.approved} changes approved`);
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }

  const failed = proposals.filter((p) => p.status === "error").length;

  async function retryFailed() {
    setBusy("retry");
    try {
      const r = await api<{ count: number }>(`/stores/${id}/batches/${batchId}/retry-errors`, { method: "POST" });
      toast.success(`Retrying ${r.count} listing(s) in a new batch - see Review & batches`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }

  // listings that can be optimized again (not pushed, not skipped auctions)
  const redoable = new Set(proposals.filter((p) => ["proposed", "approved", "rejected", "no_change", "error"].includes(p.status)).map((p) => p.itemId)).size;

  // confirmed in an in-app dialog (native confirm() pop-ups are blocked in some embedded/mobile browsers)
  async function redo() {
    setBusy("redo");
    try {
      const r = await api<{ count: number; rejected: number; queuedBehind: number }>(`/stores/${id}/batches/${batchId}/redo`, { body: { confirm: true } });
      toast.success(
        `Rejected ${r.rejected} - ${r.count} listing(s) will be optimized again in a new batch` +
          (r.queuedBehind ? ` (queued behind ${r.queuedBehind} other batch${r.queuedBehind > 1 ? "es" : ""})` : "") +
          " - see Review & batches",
      );
      setAsk(false);
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }

  async function push() {
    if (!(await confirmDialog(`Push ${approved} approved change(s) to eBay now?`, { confirmLabel: "Push to eBay" }))) return;
    setBusy("push");
    try {
      await api(`/stores/${id}/batches/${batchId}/push`, { method: "POST" });
      toast.success("Push queued - the worker is updating eBay");
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-4">
      {ask && (
        <Modal
          title={`Re-run batch #${batch.number}?`}
          onClose={() => setAsk(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setAsk(false)}>
                Cancel
              </Button>
              <Button onClick={redo} loading={busy === "redo"}>
                Reject &amp; re-run
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-700">The listings in this batch are optimized again with the latest rules, in a new batch.</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
            {proposed + approved > 0 && (
              <li>
                {proposed + approved} change(s) waiting for review will be rejected - nothing is sent to eBay.
              </li>
            )}
            <li>{redoable} listing(s) will be optimized again.</li>
            <li>Listings already pushed to eBay are left as they are.</li>
          </ul>
        </Modal>
      )}
      <Link href={`/stores/${id}/batches`} className="group inline-flex items-center gap-1 rounded text-sm font-medium text-slate-500 hover:text-slate-900">
        <ArrowLeft className="h-4 w-4 transition group-hover:-translate-x-0.5" /> All batches
      </Link>
      <Card
        title={
          <span className="flex items-center gap-2">
            Batch #{batch.number} <StatusBadge status={batch.status} />
          </span>
        }
        icon={Layers}
        actions={
          <>
            {failed > 0 && (
              <Button variant="secondary" size="sm" loading={busy === "retry"} onClick={retryFailed}>
                Retry {failed} failed
              </Button>
            )}
            {redoable > 0 && !["running", "pushing"].includes(batch.status) && (
              <Button
                variant="secondary"
                size="sm"
                loading={busy === "redo"}
                onClick={() => setAsk(true)}
                title="Reject what's waiting for review and optimize these listings again with the latest rules"
              >
                Reject &amp; re-run
              </Button>
            )}
            <Button variant="secondary" size="sm" disabled={!proposed} loading={busy === "approve"} onClick={approveAll}>
              Approve all ({proposed})
            </Button>
            <Button size="sm" disabled={!approved || batch.status === "pushing"} loading={busy === "push"} onClick={push}>
              Push {approved} approved to eBay
            </Button>
          </>
        }
      >
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {(
            [
              ["Processed", `${batch.counts.processed}/${batch.counts.total}`, ""],
              ["Pushed", batch.counts.pushed, "text-emerald-700"],
              ["No change", batch.counts.noChange, ""],
              ["Errors", batch.counts.errors + batch.counts.failed, batch.counts.errors + batch.counts.failed ? "text-rose-600" : ""],
              ["Claude cost", money(batch.costUsd), ""],
              ["Started", dateTime(batch.startedAt), ""],
            ] as const
          ).map(([k, v, c]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-slate-500">{k}</dt>
              <dd className={cx("truncate font-semibold tabular-nums text-slate-900", c)}>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-2 text-xs capitalize text-slate-500">{batch.mode} mode</div>
        <div className="mt-4 empty:hidden">
          <BatchProgress batch={batch} />
        </div>
        {batch.error && (
          <div className="mt-3">
            <Alert kind="warning">{batch.error}</Alert>
          </div>
        )}
      </Card>

      <div className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={cx(
              "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              filter === f.key ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800",
            )}
          >
            {f.label} <span className="ml-0.5 tabular-nums text-slate-400">{counts[f.key]}</span>
          </button>
        ))}
      </div>

      {!shown.length ? (
        <Empty icon={Inbox} title="Nothing here" />
      ) : (
        <div className="space-y-4">
          {shown.map((p) => (
            <ProposalCard key={p._id} storeId={id} p={p} onChange={() => mutate()} />
          ))}
        </div>
      )}
    </div>
  );
}
