"use client";
import { FileText } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { TabLink } from "@/components/ui";
import { useMe } from "@/lib/me";
import { memberMayOpen } from "@/lib/nav";

const TABS = [
  { href: "/quotes", label: "Quotations" },
  { href: "/quotes/settings", label: "Company details" },
];

export default function QuotesLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { admin } = useMe();
  const builder = pathname !== "/quotes" && pathname !== "/quotes/settings";
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Quotations</span>}>
      {!builder && (
        <>
          <div className="mb-4 flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
              <FileText className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-xl font-semibold text-slate-900">Quotations</h1>
              <p className="text-sm text-slate-500">
                PartsBazar360 quotations and tax invoices: VAT, delivery or pickup, payment, and a print-ready PDF to send on WhatsApp.
              </p>
            </div>
          </div>
          <div className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200">
            {TABS.filter((t) => admin || memberMayOpen(t.href)).map((t) => (
              <TabLink key={t.href} href={t.href} active={pathname === t.href}>
                {t.label}
              </TabLink>
            ))}
          </div>
        </>
      )}
      {children}
    </AppShell>
  );
}
