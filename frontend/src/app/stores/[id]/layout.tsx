"use client";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import useSWR from "swr";
import { AppShell } from "@/components/AppShell";
import { ReconnectBanner } from "@/components/ReconnectBanner";
import { StoreCtx, type StoreDetail } from "@/components/StoreContext";
import { Alert, Badge, PageHeader, Skeleton, SkeletonStats } from "@/components/ui";
import { fetcher } from "@/lib/api";
import { findNavItem, storeHref } from "@/lib/nav";

export default function StoreLayout({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const { data, error, mutate } = useSWR<StoreDetail>(`/stores/${id}`, fetcher, { refreshInterval: 5000 });
  const service = data?.store.purpose === "service";
  const router = useRouter();
  // the store dashboard is about the optimizer: a Customer Service account starts with its messages
  const toMessages = service && pathname === `/stores/${id}`;
  useEffect(() => {
    if (toMessages) router.replace(`/stores/${id}/messages`);
  }, [toMessages, router, id]);
  const page = findNavItem(pathname, id);
  const PageIcon = page?.icon;
  // nested pages (a single listing, a single batch) render their own header
  const isSectionRoot = page ? pathname === storeHref(id, page.path) : false;

  const header = (
    <nav className="flex min-w-0 items-center gap-1.5 text-sm">
      {service && (
        <>
          <Link href="/service" className="hidden shrink-0 rounded font-medium text-slate-500 transition-colors hover:text-slate-900 sm:inline">
            Customer Service
          </Link>
          <ChevronRight className="hidden h-4 w-4 shrink-0 text-slate-300 sm:inline" />
        </>
      )}
      <Link href={`/stores/${id}`} className="truncate rounded font-medium text-slate-500 transition-colors hover:text-slate-900">
        {data?.store.name ?? "Store"}
      </Link>
      {page && (
        <>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
          <span className="truncate font-medium text-slate-900">{page.label}</span>
        </>
      )}
    </nav>
  );

  const actions = data && !service && (
    <div className="hidden items-center gap-2 sm:flex">
      {data.store.runner.enabled ? (
        <Badge color="green">
          <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
          Runner on
        </Badge>
      ) : (
        <Badge>Runner paused</Badge>
      )}
      <Badge color={data.store.settings.mode === "auto" ? "indigo" : "yellow"}>{data.store.settings.mode} mode</Badge>
    </div>
  );

  return (
    <AppShell header={header} actions={actions}>
      {error ? (
        <Alert>{error.message}</Alert>
      ) : !data || toMessages ? (
        <div aria-busy>
          <div className="mb-6 flex items-start gap-3">
            <Skeleton className="h-10 w-10 rounded-xl" />
            <div className="space-y-2 pt-0.5">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-3.5 w-72" />
            </div>
          </div>
          <SkeletonStats />
          <Skeleton className="mt-6 h-64 w-full rounded-xl" />
        </div>
      ) : (
        <StoreCtx.Provider value={{ data, mutate }}>
          <ReconnectBanner
            features={data.store.missingFeatures ?? []}
            rejectedAt={data.store.connectionRejectedAt}
            ebayUserId={data.store.ebayUserId}
            service={service}
          />
          {page && isSectionRoot && (
            <PageHeader
              icon={PageIcon}
              title={page.path === "" ? data.store.name : page.label}
              description={
                page.path === "" ? `${data.store.ebayUserId} · ${data.store.marketplaceId}` : page.description ?? `${data.store.name} settings`
              }
            />
          )}
          {children}
        </StoreCtx.Provider>
      )}
    </AppShell>
  );
}
