"use client";
import { useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/api";
import { Modal } from "./feedback/Modal";
import { toast } from "./toast";
import { Alert, Button } from "./ui";

/** Shown when live listings were pushed with wording that contradicts their condition, or with another store's name. */
export function CorrectionsBanner({ storeId }: { storeId: string }) {
  const { data, mutate } = useSWR<{ count: number; wording: number; brand: number; queued: boolean }>(`/stores/${storeId}/batches/corrections`, fetcher, {
    refreshInterval: (d) => (d?.queued ? 15000 : 0),
  });
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!data || (!data.count && !data.queued)) return null;

  async function create() {
    setBusy(true);
    try {
      const r = await api<{ count: number }>(`/stores/${storeId}/batches/corrections`, { body: { confirm: true } });
      toast.success(`${r.count} correction(s) queued - they will wait for your review`);
      setAsk(false);
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-4">
      <Alert kind="warning">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {data.queued
              ? "Corrections for live listings are queued - they will appear as a batch to review."
              : [
                  data.brand && `${data.brand} live listing(s) show MotorSupply Co's name in the description instead of this store's.`,
                  data.wording && `${data.wording} live listing(s) have a title that contradicts their condition (for example a new part shown as "OEM Used").`,
                ]
                  .filter(Boolean)
                  .join(" ")}
          </span>
          {!data.queued && (
            <Button size="sm" onClick={() => setAsk(true)}>
              Create corrections
            </Button>
          )}
        </div>
      </Alert>
      {ask && (
        <Modal
          title={`Create corrections for ${data.count} listing(s)?`}
          onClose={() => setAsk(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setAsk(false)}>
                Cancel
              </Button>
              <Button onClick={create} loading={busy}>
                Create for review
              </Button>
            </>
          }
        >
          <ul className="list-disc space-y-1 pl-5 text-slate-600">
            {data.brand > 0 && <li>Puts this store&apos;s own brand name (Settings &gt; Branded A+ description) in the description.</li>}
            {data.wording > 0 && <li>Fixes the wrong title words, the part&apos;s own number and the description badge.</li>}
            {data.count > 200 && <li>200 at a time: create the rest after this batch.</li>}
            <li>Prices, specifics, fitment and shipping are not changed.</li>
            <li>No Claude cost. Nothing goes to eBay until you approve and push, even in auto mode.</li>
          </ul>
        </Modal>
      )}
    </div>
  );
}
