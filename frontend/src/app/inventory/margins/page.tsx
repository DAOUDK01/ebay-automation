"use client";
import { AlertTriangle, BadgeDollarSign, Download, ExternalLink, Percent, Scale, TrendingDown } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { Alert, Button, Card, Empty, Pagination, SkeletonTable, Stat, Table, cx } from "@/components/ui";
import { fetcher, money } from "@/lib/api";
import { downloadCsv } from "@/lib/master";

interface MarginRow {
  storeName: string;
  itemId: string;
  title: string;
  url: string;
  price: number;
  quantity: number | null;
  partNumber: string;
  vendorName: string;
  vendorCost: number;
  vendorInStock: boolean;
  margin: number;
  marginPct: number;
}
interface MarginResult {
  summary: { listingsChecked: number; withVendorCost: number; negative: number; low: number; avgMarginPct: number | null; lowPct: number };
  total: number;
  page: number;
  pageSize: number;
  rows: MarginRow[];
}

export default function MarginsPage() {
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("margin_pct");
  const [lowPct, setLowPct] = useState(15);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ filter, sort, lowPct: String(lowPct), q: search, page: String(page) });
  const { data, error, isLoading } = useSWR<MarginResult>(`/master/margins?${qs}`, fetcher, { keepPreviousData: true, revalidateOnFocus: false });
  const s = data?.summary;

  function exportCsv() {
    if (!data) return;
    downloadCsv("price-and-margin.csv", [
      ["Listing", "Account", "Part number", "Our price", "Qty", "Vendor", "Vendor cost", "Vendor has stock", "Margin", "Margin %", "Link"],
      ...data.rows.map((r) => [r.title, r.storeName, r.partNumber, r.price, r.quantity, r.vendorName, r.vendorCost, r.vendorInStock ? "yes" : "no", r.margin, r.marginPct, r.url]),
    ]);
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Listings with a vendor cost" value={s ? s.withVendorCost.toLocaleString() : "…"} icon={Scale} hint={s ? `of ${s.listingsChecked.toLocaleString()} active listings with part numbers` : undefined} />
        <Stat label="Average margin" value={s?.avgMarginPct != null ? `${s.avgMarginPct}%` : "—"} icon={Percent} tone="brand" />
        <Stat label="Below vendor cost" value={s?.negative ?? "…"} icon={TrendingDown} tone={s?.negative ? "red" : "default"} hint="selling for less than we'd pay" />
        <Stat label={`Under ${lowPct}% margin`} value={s?.low ?? "…"} icon={AlertTriangle} tone={s?.low ? "yellow" : "default"} hint="thin, worth a look" />
      </div>

      <Card
        icon={BadgeDollarSign}
        title="Our eBay price vs. the cheapest vendor cost"
        subtitle="Matched by part number. A vendor with stock is preferred over a cheaper one without."
        bodyClassName="p-0"
        actions={
          <Button size="sm" variant="secondary" onClick={exportCsv} disabled={!data?.rows.length}>
            <Download className="h-3.5 w-3.5" /> Export this page
          </Button>
        }
      >
        <form
          className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q);
            setPage(1);
          }}
        >
          <input className="input max-w-xs" placeholder="Search listing titles" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input w-auto" value={filter} onChange={(e) => (setFilter(e.target.value), setPage(1))}>
            <option value="all">All matched listings</option>
            <option value="negative">Below vendor cost</option>
            <option value="low">Under {lowPct}% margin</option>
          </select>
          <select className="input w-auto" value={sort} onChange={(e) => (setSort(e.target.value), setPage(1))}>
            <option value="margin_pct">Lowest margin % first</option>
            <option value="margin">Lowest margin $ first</option>
            <option value="price">Highest price first</option>
          </select>
          <label className="flex items-center gap-1 text-sm text-slate-600">
            Thin margin below
            <input className="input w-16 py-1" type="number" min={0} max={90} value={lowPct} onChange={(e) => (setLowPct(Math.max(0, Math.min(90, Number(e.target.value) || 0))), setPage(1))} />%
          </label>
        </form>
        {error && (
          <div className="p-5">
            <Alert>{error.message}</Alert>
          </div>
        )}
        {!data && isLoading ? (
          <div className="p-5">
            <SkeletonTable rows={10} cols={6} />
          </div>
        ) : !data?.rows.length ? (
          <Empty icon={Scale} title={filter === "all" ? "No listing matched a vendor cost yet" : "Nothing in this filter"} className="m-5">
            {filter === "all" ? "Margins need listings with part numbers and vendor sheets with a cost column." : "Try another filter."}
          </Empty>
        ) : (
          <>
            <Table bare>
              <thead>
                <tr>
                  <th className="table-th">Listing</th>
                  <th className="table-th num">Our price</th>
                  <th className="table-th">Cheapest vendor</th>
                  <th className="table-th num">Vendor cost</th>
                  <th className="table-th num">Margin</th>
                  <th className="table-th num">%</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={`${r.storeName}:${r.itemId}`}>
                    <td className="table-td max-w-xl">
                      <a href={r.url} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
                        {r.title} <ExternalLink className="inline h-3 w-3" />
                      </a>
                      <div className="text-xs text-slate-500">
                        {r.storeName} · {r.partNumber}
                        {r.quantity !== null ? ` · ${r.quantity} in stock` : ""}
                      </div>
                    </td>
                    <td className="table-td num">{money(r.price)}</td>
                    <td className="table-td">
                      {r.vendorName}
                      {!r.vendorInStock && <div className="text-xs text-slate-400">no stock right now</div>}
                    </td>
                    <td className="table-td num">{money(r.vendorCost)}</td>
                    <td className={cx("table-td num font-semibold", r.margin < 0 ? "text-rose-600" : r.marginPct < lowPct ? "text-amber-700" : "text-emerald-700")}>{money(r.margin)}</td>
                    <td className={cx("table-td num", r.margin < 0 ? "text-rose-600" : r.marginPct < lowPct ? "text-amber-700" : "text-slate-600")}>{r.marginPct}%</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="px-5 pb-4">
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
