"use client";
import { UserCheck } from "lucide-react";
import { usePathname } from "next/navigation";
import { PageHeader, TabLink, Tabs } from "@/components/ui";

const TABS = [
  { href: "/team", label: "Attendance" },
  { href: "/team/promises", label: "Promised answers" },
  { href: "/team/summary", label: "Summary" },
  { href: "/team/shifts", label: "Shifts & days off" },
];

export function TeamTabs() {
  const path = usePathname();
  return (
    <>
      <PageHeader title="Team" icon={UserCheck} description="All times are Pakistan time." className="!mb-3" />
      <Tabs className="!border-slate-900/10">
        {TABS.map((t) => (
          <TabLink key={t.href} href={t.href} active={path === t.href}>
            {t.label}
          </TabLink>
        ))}
      </Tabs>
    </>
  );
}
