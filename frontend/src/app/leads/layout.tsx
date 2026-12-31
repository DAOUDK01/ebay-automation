"use client";
import { Inbox } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { TabLink } from "@/components/ui";
import { useMe } from "@/lib/me";
import { memberMayOpen } from "@/lib/nav";

const TABS = [
  { href: "/leads", label: "Inbox" },
  { href: "/leads/settings", label: "WATI & team" },
];

export default function LeadsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { admin } = useMe();
  const active = (href: string) => (href === "/leads" ? pathname === href : pathname.startsWith(href));
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Leads</span>}>
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
          <Inbox className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Leads</h1>
          <p className="text-sm text-slate-500">
            WhatsApp part requests from WATI. The AI reads each conversation (car, parts, part numbers) and checks our eBay listings and vendor
            sheets: green = we have it, yellow = a vendor has it, blue = possible match, red = not in stock (goes to procurement).
          </p>
        </div>
      </div>
      <div className="mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-slate-200 pb-px">
        {TABS.filter((t) => admin || memberMayOpen(t.href)).map((t) => (
          <TabLink key={t.href} href={t.href} active={active(t.href)}>
            {t.label}
          </TabLink>
        ))}
      </div>
      {children}
    </AppShell>
  );
}
