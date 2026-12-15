"use client";
import { Warehouse } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { TabLink } from "@/components/ui";

const TABS = [
  { href: "/inventory", label: "Search parts" },
  { href: "/inventory/listings", label: "eBay listings" },
  { href: "/inventory/vendors", label: "Vendors" },
];

export default function MasterInventoryLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const active = (href: string) => (href === "/inventory" ? pathname === href : pathname.startsWith(href));
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Master Inventory</span>}>
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
          <Warehouse className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Master Inventory</h1>
          <p className="text-sm text-slate-500">Look up a part number: what we have, where it is, and what it fits, across every eBay account and vendor.</p>
        </div>
      </div>
      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200">
        {TABS.map((t) => (
          <TabLink key={t.href} href={t.href} active={active(t.href)}>
            {t.label}
          </TabLink>
        ))}
      </div>
      {children}
    </AppShell>
  );
}
