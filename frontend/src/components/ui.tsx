"use client";
import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentType, ReactNode } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Any lucide-react icon (or compatible component taking a className). */
export type IconType = ComponentType<{ className?: string }>;

type Variant = "primary" | "secondary" | "danger" | "ghost" | "success";
const variants: Record<Variant, string> = {
  primary:
    "bg-brand-600 text-white shadow-sm hover:bg-brand-700 active:bg-brand-800 disabled:bg-brand-500/50 focus-visible:ring-brand-500",
  secondary:
    "bg-white text-slate-700 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50 hover:text-slate-900 active:bg-slate-100 disabled:text-slate-400 disabled:hover:bg-white focus-visible:ring-brand-500",
  danger: "bg-rose-600 text-white shadow-sm hover:bg-rose-700 active:bg-rose-800 disabled:bg-rose-300 focus-visible:ring-rose-500",
  success:
    "bg-emerald-600 text-white shadow-sm hover:bg-emerald-700 active:bg-emerald-800 disabled:bg-emerald-300 focus-visible:ring-emerald-500",
  ghost: "text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-300 disabled:hover:bg-transparent focus-visible:ring-brand-500",
};

export function Button({
  variant = "primary",
  size = "md",
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md"; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed",
        size === "sm" ? "min-h-8 px-2.5 py-1 text-xs" : "min-h-9 px-4 py-1.5 text-sm",
        variants[variant],
        className,
      )}
    >
      {loading && <Spinner className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

export function Spinner({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg className={cx("animate-spin", className)} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

/** Grey shimmering placeholder block. Size it with className (e.g. "h-4 w-32"). */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("animate-pulse rounded-md bg-slate-200/70", className ?? "h-4 w-full")} />;
}

/** A few lines of skeleton text, the last one shorter. */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cx("space-y-2.5", className)} aria-busy>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} className={cx("h-3.5", i === lines - 1 && lines > 1 ? "w-2/3" : "w-full")} />
      ))}
    </div>
  );
}

/** Placeholder table rows while a list loads. */
export function SkeletonTable({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="divide-y divide-slate-100" aria-busy>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-4 py-3">
          {Array.from({ length: cols }).map((_, c) => (
            <Skeleton key={c} className={cx("h-3.5", c === 0 ? "w-2/5" : "flex-1")} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Row of stat-tile placeholders. */
export function SkeletonStats({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-busy>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-3 h-7 w-24" />
        </div>
      ))}
    </div>
  );
}

/** Page header: optional icon tile, title, short description and right-aligned actions. */
export function PageHeader({
  title,
  description,
  icon: Icon,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: IconType;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("mb-6 flex flex-wrap items-start justify-between gap-4", className)}>
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100">
            <Icon className="h-5 w-5" />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight text-slate-900">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  actions,
  children,
  className,
  subtitle,
  icon: Icon,
  bodyClassName,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** small grey line under the title */
  subtitle?: ReactNode;
  /** icon shown left of the title */
  icon?: IconType;
  /** override body padding (default "p-5"); e.g. "p-0" for edge-to-edge tables */
  bodyClassName?: string;
}) {
  return (
    <section className={cx("surface rounded-xl border border-slate-200 bg-white shadow-sm", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-slate-100 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {Icon && <Icon className="h-4 w-4 shrink-0 text-slate-400" />}
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
              {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClassName ?? "p-5"}>{children}</div>
    </section>
  );
}

const badgeColors: Record<string, string> = {
  green: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  yellow: "bg-amber-50 text-amber-800 ring-amber-600/25",
  red: "bg-rose-50 text-rose-700 ring-rose-600/20",
  blue: "bg-sky-50 text-sky-700 ring-sky-600/20",
  indigo: "bg-brand-50 text-brand-700 ring-brand-600/20",
  gray: "bg-slate-100 text-slate-600 ring-slate-500/20",
};

export function Badge({ color = "gray", children }: { color?: keyof typeof badgeColors; children: ReactNode }) {
  return (
    <span
      className={cx(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
        badgeColors[color] ?? badgeColors.gray,
      )}
    >
      {children}
    </span>
  );
}

const STATUS_COLOR: Record<string, keyof typeof badgeColors> = {
  proposed: "yellow",
  approved: "indigo",
  rejected: "gray",
  pushed: "green",
  failed: "red",
  error: "red",
  no_change: "gray",
  skipped: "gray",
  reverted: "blue",
  running: "blue",
  queued: "yellow",
  review: "yellow",
  pushing: "blue",
  done: "green",
  cancelled: "gray",
};
export function StatusBadge({ status }: { status: string }) {
  return <Badge color={STATUS_COLOR[status] ?? "gray"}>{status.replace("_", " ")}</Badge>;
}

export type Tone = "default" | "brand" | "green" | "yellow" | "red" | "blue";
const toneIcon: Record<Tone, string> = {
  default: "bg-slate-100 text-slate-500",
  brand: "bg-brand-50 text-brand-600",
  green: "bg-emerald-50 text-emerald-600",
  yellow: "bg-amber-50 text-amber-600",
  red: "bg-rose-50 text-rose-600",
  blue: "bg-sky-50 text-sky-600",
};
const toneValue: Record<Tone, string> = {
  default: "text-slate-900",
  brand: "text-slate-900",
  green: "text-emerald-700",
  yellow: "text-amber-700",
  red: "text-rose-700",
  blue: "text-slate-900",
};

export function Stat({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  trend,
  href,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** small icon tile in the top-right corner */
  icon?: IconType;
  /** colours the icon tile (and the value for green/yellow/red) */
  tone?: Tone;
  /** e.g. { value: "+12%", direction: "up" }; "up" is green, "down" red, "flat" grey */
  trend?: { value: ReactNode; direction?: "up" | "down" | "flat" };
  /** makes the whole tile a link */
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
        {Icon && (
          <span className={cx("-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", toneIcon[tone])}>
            <Icon className="h-4 w-4" />
          </span>
        )}
      </div>
      <div className={cx("mt-1 flex items-baseline gap-2", Icon && "-mt-1")}>
        <span className={cx("text-2xl font-semibold tabular-nums tracking-tight", toneValue[tone])}>{value}</span>
        {trend && (
          <span
            className={cx(
              "text-xs font-medium",
              trend.direction === "up" ? "text-emerald-600" : trend.direction === "down" ? "text-rose-600" : "text-slate-500",
            )}
          >
            {trend.direction === "up" ? "▲ " : trend.direction === "down" ? "▼ " : ""}
            {trend.value}
          </span>
        )}
      </div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </>
  );
  const cls = "surface block rounded-xl border border-slate-200 bg-white p-4 shadow-sm";
  return href ? (
    <Link
      href={href}
      className={cx(cls, "transition hover:border-slate-300 hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500")}
    >
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx("inline-flex cursor-pointer select-none items-center gap-2 text-sm", disabled && "cursor-not-allowed opacity-50")}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2",
          checked ? "bg-brand-600" : "bg-slate-300",
        )}
      >
        <span className={cx("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-all", checked ? "left-4" : "left-0.5")} />
      </button>
      {label}
    </label>
  );
}

export function Empty({
  title,
  children,
  icon: Icon,
  action,
  className,
}: {
  title: string;
  children?: ReactNode;
  /** icon shown in a soft circle above the title */
  icon?: IconType;
  /** e.g. a <Button> to fix the empty state */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center", className)}>
      {Icon && (
        <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-400">
          <Icon className="h-5 w-5" />
        </span>
      )}
      <div className="text-sm font-semibold text-slate-800">{title}</div>
      {children && <div className="mx-auto mt-1.5 max-w-md text-sm text-slate-500">{children}</div>}
      {action && <div className="mt-5 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export function Alert({ kind = "error", children }: { kind?: "error" | "info" | "success" | "warning"; children: ReactNode }) {
  const c = {
    error: "border-rose-200 bg-rose-50 text-rose-800",
    info: "border-sky-200 bg-sky-50 text-sky-800",
    success: "border-emerald-200 bg-emerald-50 text-emerald-800",
    warning: "border-amber-200 bg-amber-50 text-amber-900",
  }[kind];
  const dot = {
    error: "bg-rose-500",
    info: "bg-sky-500",
    success: "bg-emerald-500",
    warning: "bg-amber-500",
  }[kind];
  return (
    <div role={kind === "error" ? "alert" : "status"} className={cx("flex gap-2.5 rounded-lg border px-4 py-3 text-sm", c)}>
      <span aria-hidden className={cx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", dot)} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-4 text-sm text-slate-500">
      <span className="tabular-nums">
        {total ? (
          <>
            <span className="font-medium text-slate-700">
              {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}
            </span>{" "}
            of <span className="font-medium text-slate-700">{total}</span>
          </>
        ) : (
          "0 results"
        )}
      </span>
      <div className="flex items-center gap-2">
        {pages > 1 && (
          <span className="hidden text-xs tabular-nums text-slate-400 sm:inline">
            Page {page} of {pages}
          </span>
        )}
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

export function TabLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500",
        active ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800",
      )}
    >
      {children}
    </Link>
  );
}

/** Horizontal tab bar wrapper for TabLink children (scrolls on small screens). */
export function Tabs({ children, className }: { children: ReactNode; className?: string }) {
  return <nav className={cx("-mx-1 mb-5 flex overflow-x-auto overflow-y-hidden border-b border-slate-200 px-1", className)}>{children}</nav>;
}

/**
 * Scrollable table wrapper: rounded border, header row background, row hover.
 * Use with the existing `.table-th` / `.table-td` classes (and `.num` for right-aligned numbers).
 * Pass `bare` when it already sits inside a Card body with "p-0".
 */
export function Table({ children, className, bare }: { children: ReactNode; className?: string; bare?: boolean }) {
  return (
    <div className={cx("overflow-x-auto", !bare && "rounded-xl border border-slate-200 bg-white shadow-sm", className)}>
      <table className="data-table min-w-full text-sm">{children}</table>
    </div>
  );
}

/** Keyboard key hint, e.g. <Kbd>/</Kbd>. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cx(
        "inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded border border-slate-200 bg-slate-50 px-1 font-sans text-[11px] font-medium text-slate-500",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** Centered loading state for a whole section; prefer Skeleton* where the layout is known. */
export function Loading({ label = "Loading…", className }: { label?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex items-center justify-center gap-2 py-16 text-sm text-slate-400", className)} role="status">
      <Spinner className="h-4 w-4" />
      {label}
    </div>
  );
}

export { cx };
