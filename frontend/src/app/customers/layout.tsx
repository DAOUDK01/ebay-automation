"use client";
import { Users } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, TabLink, Tabs } from "@/components/ui";

const TABS = [
  { href: "/customers", label: "Team progress" },
  { href: "/customers/all", label: "All customers" },
];

export default function CustomersLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Customers</span>}>
      {TABS.some((t) => t.href === pathname) && (
        <>
          <PageHeader title="Customers" icon={Users} description="Which deals are close to winning, who handles them, and what the team did today." className="!mb-4" />
          <Tabs>
            {TABS.map((t) => (
              <TabLink key={t.href} href={t.href} active={pathname === t.href}>
                {t.label}
              </TabLink>
            ))}
          </Tabs>
        </>
      )}
      {children}
    </AppShell>
  );
}
