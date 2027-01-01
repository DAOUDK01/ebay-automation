"use client";
import { Menu, Search } from "lucide-react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import useSWR from "swr";
import { ApiError, fetcher } from "@/lib/api";
import { GLOBAL_NAV, HOME, memberMayOpen } from "@/lib/nav";
import type { User } from "@/lib/types";
import { ShiftReminder } from "./CheckIn";
import { Sidebar } from "./Sidebar";
import { PromiseBell } from "./team/Promises";
import { TeamBell } from "./TeamBell";
import { Kbd, Spinner, cx } from "./ui";

const COLLAPSE_KEY = "lo.sidebarCollapsed";

/**
 * Wraps every signed-in page: checks the session, renders the sidebar + top bar.
 * `header` is shown in the top bar (page title / breadcrumbs), `actions` on its right.
 * `ambient`: a soft light behind the page, and cards of glass on it.
 */
export function AppShell({ children, header, actions, ambient }: { children: ReactNode; header?: ReactNode; actions?: ReactNode; ambient?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams<{ id?: string }>();
  const storeId = typeof params?.id === "string" ? params.id : undefined;
  const { data, error, isLoading } = useSWR<{ user: User }>("/auth/me", fetcher, {
    shouldRetryOnError: false,
    refreshInterval: 60_000, // a login that was turned off leaves open pages too
  });
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      /* storage unavailable */
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((v) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, v ? "0" : "1");
      } catch {
        /* ignore */
      }
      return !v;
    });
  }, []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) router.replace("/login");
  }, [error, router]);

  // a member on a page that isn't for them (an old link or bookmark): to the nearest one that is
  const notHere = data?.user.role === "wati" && !memberMayOpen(pathname);
  useEffect(() => {
    if (notHere) router.replace(GLOBAL_NAV.find((i) => i.path === pathname)?.memberPath ?? HOME);
  }, [notHere, pathname, router]);

  if (isLoading || !data || notHere) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-slate-400">
        {error && !(error instanceof ApiError && error.status === 401) ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            Cannot reach the API: {String(error.message)}
          </div>
        ) : (
          <>
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-xs font-bold text-white shadow-sm">PB</span>
            <Spinner className="h-4 w-4" />
          </>
        )}
      </div>
    );
  }

  return (
    <div
      className={cx("min-h-screen bg-slate-50", ambient && "ambient")}
      // fixed bottom bars (save bars) use this to start right of the sidebar
      style={{ ["--sidebar-w" as string]: collapsed ? "4.5rem" : "16rem" }}
    >
      {ambient && <div aria-hidden className="ambient-light" />}
      <Sidebar
        user={data.user}
        storeId={storeId}
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
        mobileOpen={mobileOpen}
        onCloseMobile={closeMobile}
      />
      <div className={cx("flex min-h-screen flex-col transition-[padding] duration-200", collapsed ? "lg:pl-[4.5rem]" : "lg:pl-64")}>
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white/85 px-4 backdrop-blur-md supports-[backdrop-filter]:bg-white/75 sm:px-6">
          <button
            onClick={() => setMobileOpen(true)}
            className="-ml-1 rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">{header}</div>
          <QuickLookup />
          {data.user.role === "admin" ? <TeamBell /> : <PromiseBell />}
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
        <main className={cx("mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6 lg:px-8", ambient && "relative")}>
          <ShiftReminder />
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * Global "quick part lookup": Enter opens the Master Inventory search for the typed text.
 * Focus it with "/" or Ctrl/Cmd+K (ignored while typing in another field).
 */
function QuickLookup() {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [isMac, setIsMac] = useState(false);

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      const isCmdK = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k";
      const isSlash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey;
      if ((isCmdK || isSlash) && !typing) {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    const q = text.trim();
    if (!q) return;
    router.push(`/inventory?q=${encodeURIComponent(q)}`);
    setText("");
    ref.current?.blur();
  }

  return (
    <form onSubmit={submit} role="search" className="relative hidden w-56 shrink-0 md:block lg:w-72">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setText("");
            e.currentTarget.blur();
          }
        }}
        placeholder="Look up a part number…"
        aria-label="Look up a part number in Master Inventory"
        className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-14 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-300 focus:border-brand-500 focus:bg-white focus:ring-2 focus:ring-brand-500/20"
      />
      <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 gap-0.5">
        <Kbd>{isMac ? "⌘" : "Ctrl"}</Kbd>
        <Kbd>K</Kbd>
      </span>
    </form>
  );
}
