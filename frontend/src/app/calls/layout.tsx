"use client";
import { Phone } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { useTeam } from "@/components/customers/CustomerForm";
import { usePhone } from "@/components/phone/PhoneProvider";
import { cx, PageHeader, TabLink, Tabs } from "@/components/ui";

const TABS = [
  { href: "/calls", label: "Phone" },
  { href: "/calls/history", label: "Call history" },
  { href: "/calls/settings", label: "Set up" },
];

export default function CallsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Calls</span>}>
      <PageHeader title="Calls" icon={Phone} description="Call customers and vendors, and see every call the team made." className="!mb-4" actions={<Me />} />
      <Tabs>
        {TABS.map((t) => (
          <TabLink key={t.href} href={t.href} active={pathname === t.href}>
            {t.label}
          </TabLink>
        ))}
      </Tabs>
      {children}
    </AppShell>
  );
}

/** who is calling from this browser, and whether their line works */
function Me() {
  const { agent, setAgent, settings, conn, error } = usePhone();
  const team = useTeam(agent);
  const names = [...new Set([...team, ...(settings?.lines ?? []).map((l) => l.agent)])];
  const say = { off: agent ? "No line: calls go through your own phone" : "", connecting: "Connecting…", ready: "Ready to call", elsewhere: "Phone open in another tab", failed: "Not connected" }[conn];
  return (
    <div className="text-right">
      <label className="flex items-center gap-2 text-sm text-slate-600">
        I am
        <select className="input w-auto" value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">Choose your name</option>
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      {say && (
        <p role="status" title={error} className={cx("mt-1 text-xs font-medium", { off: "text-slate-500", connecting: "text-amber-700", ready: "text-emerald-700", elsewhere: "text-emerald-700", failed: "text-rose-700" }[conn])}>
          {say}
        </p>
      )}
    </div>
  );
}
