import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <AppShell ambient header={<span className="text-sm font-medium text-slate-900">Dashboard</span>}>
      {children}
    </AppShell>
  );
}
