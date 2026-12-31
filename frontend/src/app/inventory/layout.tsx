"use client";
import { Warehouse } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, TabLink, Tabs } from "@/components/ui";
import { useMe } from "@/lib/me";
import { memberMayOpen } from "@/lib/nav";

const TABS = [
  { href: "/inventory", label: "Search parts" },
  { href: "/inventory/vehicle", label: "By vehicle" },
  { href: "/inventory/bulk", label: "Bulk lookup" },
  // Price & margin (/inventory/margins) is hidden for now; the page still works if opened directly
  { href: "/inventory/listings", label: "eBay listings" },
  { href: "/inventory/vendors", label: "Vendors" },
];

export default function MasterInventoryLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { admin } = useMe();
  const active = (href: string) => (href === "/inventory" ? pathname === href : pathname.startsWith(href));
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Master Inventory</span>}>
      <PageHeader
        icon={Warehouse}
        title="Master Inventory"
        description="What we have, where it is, what it fits and what it costs, across every eBay account and vendor."
        className="mb-4"
      />
      <Tabs className="mb-6">
        {TABS.filter((t) => admin || memberMayOpen(t.href)).map((t) => (
          <TabLink key={t.href} href={t.href} active={active(t.href)}>
            {t.label}
          </TabLink>
        ))}
      </Tabs>
      {children}
    </AppShell>
  );
}
