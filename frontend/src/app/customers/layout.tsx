"use client";
import { Users } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, TabLink, Tabs } from "@/components/ui";
import { useMe } from "@/lib/me";
import { memberMayOpen } from "@/lib/nav";

const TABS = [
  { href: "/customers", label: "Team progress" },
  { href: "/customers/pipeline", label: "Pipeline" },
  { href: "/customers/followups", label: "Follow-ups" },
  { href: "/customers/all", label: "Leads & customers" },
  { href: "/customers/reports", label: "Reports" },
];

export default function CustomersLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { admin } = useMe();
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">CRM</span>}>
      {TABS.some((t) => t.href === pathname) && (
        <>
          <PageHeader title="CRM" icon={Users} description="Every lead and customer, who handles them, and how close they are to buying." className="!mb-4" />
          <Tabs>
            {TABS.filter((t) => admin || memberMayOpen(t.href)).map((t) => (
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
