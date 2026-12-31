"use client";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { toast } from "@/components/toast";
import { Alert, Button, Card, Empty, Pagination, Spinner, cx } from "@/components/ui";
import { api, fetcher, money, timeAgo } from "@/lib/api";
import { qtyText, type IndexedListing, type MasterSummary } from "@/lib/master";
import { useMe } from "@/lib/me";

const SHOW = [
  { key: "active", label: "Active" },
  { key: "in_stock", label: "In stock" },
  { key: "no_part_number", label: "No part number found" },
  { key: "no_fitment", label: "No fitment" },
  { key: "not_read", label: "Not read in full yet" },
  { key: "all", label: "All (incl. ended)" },
];

export default function IndexedListingsPage() {
  const { admin } = useMe();
  const [store, setStore] = useState("");
  const [show, setShow] = useState("active");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const { data: summary, mutate: refreshSummary } = useSWR<MasterSummary>("/master/summary", fetcher, { refreshInterval: 30_000 });
  const key = `/master/listings?store=${store}&show=${show}&q=${encodeURIComponent(search)}&page=${page}`;
  const { data, error, mutate } = useSWR<{ items: IndexedListing[]; total: number; page: number; pageSize: number }>(key, fetcher, { keepPreviousData: true });

  async function syncNow() {
    setBusy("sync");
    try {
      const r = await api<{ queued: number }>("/master/sync", { body: {} });
      toast.success(`Refreshing ${r.queued} account${r.queued === 1 ? "" : "s"} in the background`);
      setTimeout(() => refreshSummary(), 5000);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function load(l: IndexedListing) {
    setBusy(l.itemId);
    try {
      const r = await api<{ compatCount: number; partNumbers: string[] }>(`/master/listings/${l.storeId}/${l.itemId}/details`, { body: {} });
      toast.success(`${r.partNumbers.length} part numbers, ${r.compatCount} fitment rows`);
      mutate();
      refreshSummary();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card
        title="Index of our eBay listings"
        actions={
          admin && (
            <Button size="sm" variant="secondary" loading={busy === "sync"} onClick={syncNow}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh now
            </Button>
          )
        }
      >
        <p className="mb-4 text-sm text-slate-600">
          Stock comes from each account&apos;s inventory sync (every 15 minutes). Part numbers and fitment come from reading each listing in
          full from eBay, a few dozen per account each sync so eBay&apos;s daily limit isn&apos;t used up. The first pass of a large account
          takes about a day; after that, a listing is read again when its title changes or after 30 days.
        </p>
        {!summary ? (
          <Spinner />
        ) : !summary.stores.length ? (
          <Alert kind="info">No eBay account connected yet. Connect one under All stores.</Alert>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {summary.stores.map((s) => {
              const pct = s.active ? Math.round((s.withDetails / s.active) * 100) : 0;
              return (
                <div key={s.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">{s.name}</span>
                    <span className="text-xs text-slate-400">{s.updatedAt ? `updated ${timeAgo(s.updatedAt)}` : "not indexed yet"}</span>
                  </div>
                  <div className="mt-1 text-slate-600">
                    {s.active.toLocaleString()} active listing{s.active === 1 ? "" : "s"} · {s.units.toLocaleString()} unit{s.units === 1 ? "" : "s"}
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full bg-brand-600" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {pct}% read in full · {s.withFitment.toLocaleString()} with fitment · {s.withPartNumber.toLocaleString()} with a part number
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card>
        <form
          className="mb-4 grid gap-3 md:grid-cols-[1fr_auto_auto_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q);
            setPage(1);
          }}
        >
          <input className="input" placeholder="Title, part number, SKU or item ID" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input" value={store} onChange={(e) => (setStore(e.target.value), setPage(1))}>
            <option value="">All accounts</option>
            {summary?.stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select className="input" value={show} onChange={(e) => (setShow(e.target.value), setPage(1))}>
            {SHOW.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        {error && <Alert>{error.message}</Alert>}
        {!data ? (
          <Spinner />
        ) : !data.items.length ? (
          <Empty title="No listings">Nothing matches these filters.</Empty>
        ) : (
          <>
            <div className="-mx-5 overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-2">Listing</th>
                    <th className="px-3 py-2">Account</th>
                    <th className="px-3 py-2">Part numbers</th>
                    <th className="px-3 py-2 text-right">Available</th>
                    <th className="px-3 py-2 text-right">Price</th>
                    <th className="px-3 py-2">Fitment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((l) => (
                    <tr key={`${l.storeId}:${l.itemId}`} className={cx(l.status !== "active" && "opacity-60")}>
                      <td className="max-w-md px-5 py-2 align-top">
                        <a href={l.url} target="_blank" rel="noreferrer" className="font-medium text-slate-800 hover:text-brand-700">
                          {l.title} <ExternalLink className="inline h-3 w-3" />
                        </a>
                        <div className="text-xs text-slate-500">{[l.itemId, l.condition, l.sku && `SKU ${l.sku}`, l.status !== "active" && l.status].filter(Boolean).join(" · ")}</div>
                      </td>
                      <td className="px-3 py-2 align-top text-slate-600">{l.storeName}</td>
                      <td className="px-3 py-2 align-top text-xs">{l.partNumbers.length ? l.partNumbers.join(", ") : <span className="text-slate-400">none found</span>}</td>
                      <td className="px-3 py-2 text-right align-top font-semibold">{qtyText(l.quantity)}</td>
                      <td className="px-3 py-2 text-right align-top">{money(l.price, l.currency)}</td>
                      <td className="px-3 py-2 align-top text-xs">
                        {l.detailsError ? (
                          <span className="text-rose-600" title={l.detailsError}>
                            read failed
                          </span>
                        ) : l.detailsAt ? (
                          <span className="text-slate-600">{l.compatCount} rows</span>
                        ) : (
                          <span className="text-slate-400">not read yet</span>
                        )}
                        {l.status === "active" && (
                          <Button size="sm" variant="ghost" className="ml-1" loading={busy === l.itemId} onClick={() => load(l)}>
                            {l.detailsAt ? "Re-read" : "Read now"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}
