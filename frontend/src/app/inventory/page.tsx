"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";
import { SearchResults } from "@/components/master/SearchResults";
import { Alert, Button, Card, Spinner } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { MasterSummary, SearchResult } from "@/lib/master";

function SearchInner() {
  const router = useRouter();
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const vehicle = params.get("vehicle") ?? "";
  const [text, setText] = useState(q);
  const [car, setCar] = useState(vehicle);
  useEffect(() => {
    setText(q);
    setCar(vehicle);
  }, [q, vehicle]);
  const key = q ? `/master/search?q=${encodeURIComponent(q)}&vehicle=${encodeURIComponent(vehicle)}` : null;
  const { data, error, isLoading, mutate } = useSWR<SearchResult>(key, fetcher, { keepPreviousData: true, revalidateOnFocus: false });
  const { data: summary } = useSWR<MasterSummary>("/master/summary", fetcher);

  function submit(e: FormEvent) {
    e.preventDefault();
    const p = new URLSearchParams();
    if (text.trim()) p.set("q", text.trim());
    if (car.trim()) p.set("vehicle", car.trim());
    router.push(`/inventory?${p}`);
  }
  const searchFor = (pn: string) => router.push(`/inventory?${new URLSearchParams({ q: pn, ...(vehicle ? { vehicle } : {}) })}`);

  const active = summary?.stores.reduce((a, s) => a + s.active, 0) ?? 0;
  const detailed = summary?.stores.reduce((a, s) => a + s.withDetails, 0) ?? 0;

  return (
    <div className="space-y-6">
      <Card>
        <form onSubmit={submit} className="grid gap-3 md:grid-cols-[2fr_1.4fr_auto]">
          <div>
            <label className="label">Part number or keywords</label>
            <input className="input" autoFocus placeholder="e.g. 90919-02240 or civic headlight" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <div>
            <label className="label">Customer&apos;s vehicle (optional)</label>
            <input className="input" placeholder="e.g. 2016 Honda Civic EX" value={car} onChange={(e) => setCar(e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button type="submit" className="w-full md:w-auto" disabled={!text.trim()}>
              Search
            </Button>
          </div>
        </form>
        {summary && (
          <p className="mt-3 text-xs text-slate-500">
            Searching {active.toLocaleString()} active listings in {summary.stores.length} eBay account{summary.stores.length === 1 ? "" : "s"} (
            {detailed.toLocaleString()} with fitment details read) and {summary.vendorItems.toLocaleString()} rows from {summary.vendors} vendor
            {summary.vendors === 1 ? "" : "s"}.
          </p>
        )}
      </Card>

      {!q && (
        <Alert kind="info">
          Type the number the customer gave you. Dashes and spaces don&apos;t matter. Add their vehicle to check whether the part fits it.
        </Alert>
      )}
      {error && <Alert>{error.message}</Alert>}
      {q && isLoading && !data && (
        <div className="flex justify-center py-16 text-slate-400">
          <Spinner />
        </div>
      )}
      {q && data && <SearchResults data={data} onSearch={searchFor} onChanged={() => mutate()} />}
    </div>
  );
}

export default function MasterSearchPage() {
  return (
    <Suspense>
      <SearchInner />
    </Suspense>
  );
}
