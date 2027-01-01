"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, ClipboardPaste, Plus, Store as StoreIcon } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { AppShell } from "@/components/AppShell";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, PageHeader, Skeleton } from "@/components/ui";
import { api, fetcher, money, timeAgo } from "@/lib/api";
import type { Counts, Store } from "@/lib/types";

/** Business numbers shown for each account and in total ("—" until that module is built / synced). */
const KPIS: { key: keyof Counts; label: string; money?: boolean; alert?: boolean }[] = [
  { key: "salesToday", label: "sales today", money: true },
  { key: "awaitingShipment", label: "to ship", alert: true },
  { key: "unreadMessages", label: "unread", alert: true },
  { key: "openReturns", label: "returns", alert: true },
  { key: "availableFunds", label: "funds", money: true },
];

function kpiValue(c: Counts | undefined, k: (typeof KPIS)[number]) {
  const v = c?.[k.key];
  if (typeof v !== "number") return "—";
  return k.money ? money(v, c?.currency) : String(v);
}

function totals(stores: Store[]): Counts {
  const t: Counts = {};
  for (const k of KPIS) {
    const vals = stores.map((s) => s.counts?.[k.key]).filter((v): v is number => typeof v === "number");
    (t as any)[k.key] = vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  }
  t.currency = stores.find((s) => s.counts?.currency)?.counts?.currency;
  return t;
}

function StoresInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { data, isLoading, mutate } = useSWR<{ stores: Store[] }>("/stores", fetcher, { refreshInterval: 15000 });
  const stores = data?.stores.filter((s) => s.purpose !== "service") ?? [];
  const serviceOnly = (data?.stores.length ?? 0) - stores.length;
  const [connecting, setConnecting] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [pasted, setPasted] = useState("");
  const [pasting, setPasting] = useState(false);
  const ebayError = params.get("ebayError");
  const wantsConnect = params.get("connect") === "1";

  // "Connect eBay store" in the sidebar links here with ?connect=1
  useEffect(() => {
    if (wantsConnect) connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsConnect]);

  // eBay sent the browser back through the API's own address: finish the connection as the signed-in user
  const ebayCode = params.get("ebayCode");
  const ebayState = params.get("ebayState");
  const finishing = useRef(false); // the code works only once
  useEffect(() => {
    if (!ebayCode || !ebayState || finishing.current) return;
    finishing.current = true;
    setConnecting(true);
    api<{ store: { id: string } }>("/ebay/exchange", { body: { code: ebayCode, state: ebayState } })
      .then(({ store }) => router.replace(`/stores/${store.id}?connected=1`))
      .catch((e: any) => router.replace(`/stores?ebayError=${encodeURIComponent(e.message)}`))
      .finally(() => setConnecting(false));
  }, [ebayCode, ebayState, router]);

  async function connect() {
    setConnecting(true);
    try {
      const { url } = await api<{ url: string }>("/ebay/connect-url");
      window.location.href = url;
    } catch (e: any) {
      toast.error(e.message);
      setConnecting(false);
    }
  }

  async function submitPasted() {
    setPasting(true);
    try {
      const { store } = await api<{ store: { id: string; name: string } }>("/ebay/exchange", { body: { redirectUrl: pasted } });
      toast.success(`Connected ${store.name}`);
      setPasted("");
      setShowPaste(false);
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setPasting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        className="mb-0"
        icon={StoreIcon}
        title="Your eBay stores"
        description="All your eBay accounts in one place. Pick one to manage its orders, listings, messages and money."
        actions={
          <>
            <Button variant="secondary" onClick={() => setShowPaste((v) => !v)}>
              <ClipboardPaste className="h-4 w-4" />
              Paste eBay code
            </Button>
            <Button onClick={connect} loading={connecting}>
              {!connecting && <Plus className="h-4 w-4" />}
              Connect eBay account
            </Button>
          </>
        }
      />

      {serviceOnly > 0 && (
        <p className="text-sm text-slate-500">
          {serviceOnly} more {serviceOnly === 1 ? "account is" : "accounts are"} connected only for customer messages, under{" "}
          <Link href="/service" className="font-medium text-brand-700 hover:underline">
            Customer Service
          </Link>
          .
        </p>
      )}
      {ebayError && <Alert>eBay connection failed: {ebayError}</Alert>}

      {showPaste && (
        <Card title="Manual connection" icon={ClipboardPaste}>
          <p className="mb-3 text-sm text-slate-600">
            If eBay redirected you to a page that didn&apos;t load (common on localhost), copy the full address from the browser
            bar - it contains <code className="rounded bg-slate-100 px-1">?code=...</code> - and paste it here.
          </p>
          <div className="flex gap-2">
            <input className="input" placeholder="https://...?code=v%5E1.1%23i..." value={pasted} onChange={(e) => setPasted(e.target.value)} />
            <Button onClick={submitPasted} loading={pasting} disabled={!pasted}>
              Connect
            </Button>
          </div>
        </Card>
      )}

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-busy>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="mt-2 h-3 w-28" />
              <div className="mt-5 grid grid-cols-3 gap-3">
                <Skeleton className="h-9" />
                <Skeleton className="h-9" />
                <Skeleton className="h-9" />
              </div>
              <Skeleton className="mt-3 h-12 w-full rounded-lg" />
            </div>
          ))}
        </div>
      ) : !stores.length ? (
        <Empty
          icon={StoreIcon}
          title="No eBay accounts connected yet"
          action={
            <Button onClick={connect} loading={connecting}>
              Connect eBay account
            </Button>
          }
        >
          Click “Connect eBay account” and sign in to eBay to grant access.
        </Empty>
      ) : (
        <>
        {stores.length > 1 && (
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              All accounts
            </div>
            <div className="grid grid-cols-2 divide-slate-100 sm:grid-cols-5 sm:divide-x">
              {KPIS.map((k) => (
                <div key={k.key} className="px-5 py-3.5">
                  <div className="text-xs font-medium capitalize text-slate-500">{k.label}</div>
                  <div className="mt-0.5 text-xl font-semibold tabular-nums tracking-tight text-slate-900">{kpiValue(totals(stores), k)}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {stores.map((s) => (
            <Link
              key={s.id}
              href={`/stores/${s.id}`}
              className="group flex flex-col rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-px hover:border-brand-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-brand-100">
                    {s.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 truncate font-semibold text-slate-900 group-hover:text-brand-700">
                      <span className="truncate">{s.name}</span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-300 transition group-hover:text-brand-500" />
                    </div>
                    <div className="truncate text-xs text-slate-500">
                      {s.ebayUserId} · {s.marketplaceId}
                    </div>
                  </div>
                </div>
                {s.runner.enabled ? <Badge color="green">running</Badge> : <Badge>paused</Badge>}
              </div>
              <div className="mt-5 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-lg font-semibold tabular-nums text-slate-900">{s.stats?.activeListings ?? 0}</div>
                  <div className="text-xs text-slate-500">listings</div>
                </div>
                <div>
                  <div className="text-lg font-semibold tabular-nums text-slate-900">{s.stats?.processedListings ?? 0}</div>
                  <div className="text-xs text-slate-500">optimized</div>
                </div>
                <div>
                  <div className="text-lg font-semibold tabular-nums text-slate-900">{s.stats?.pendingReview ?? 0}</div>
                  <div className="text-xs text-slate-500">to review</div>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-5 gap-1 rounded-lg bg-slate-50 p-2 text-center ring-1 ring-inset ring-slate-100">
                {KPIS.map((k) => {
                  const v = s.counts?.[k.key];
                  const hot = k.alert && typeof v === "number" && v > 0;
                  return (
                    <div key={k.key}>
                      <div className={hot ? "text-sm font-semibold tabular-nums text-rose-600" : "text-sm font-semibold tabular-nums text-slate-800"}>{kpiValue(s.counts, k)}</div>
                      <div className="text-[10px] text-slate-500">{k.label}</div>
                    </div>
                  );
                })}
              </div>
              {s.connectionRejectedAt ? (
                <div className="mt-2 text-xs font-medium text-rose-700">eBay stopped accepting this connection - open the store to reconnect</div>
              ) : (
                !!s.missingFeatures?.length && (
                  <div className="mt-2 text-xs text-amber-700">Reconnect needed for {s.missingFeatures.join(", ")}</div>
                )
              )}
              <div className="mt-4 flex justify-between border-t border-slate-100 pt-3 text-xs text-slate-500">
                <span>
                  Mode: <span className="font-medium capitalize text-slate-700">{s.settings.mode}</span>
                </span>
                <span>
                  {money(s.stats?.monthSpendUsd)} / {money(s.settings.claude.monthlyBudgetUsd)} this month
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400">Last sync {timeAgo(s.lastSyncAt)}</div>
            </Link>
          ))}
        </div>
        </>
      )}
    </div>
  );
}

export default function StoresPage() {
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">All stores</span>}>
      <Suspense>
        <StoresInner />
      </Suspense>
    </AppShell>
  );
}
