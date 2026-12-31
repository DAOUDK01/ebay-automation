import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { TeamTabs } from "./TeamTabs";

export default function TeamLayout({ children }: { children: ReactNode }) {
  return (
    <AppShell ambient header={<span className="text-sm font-medium text-slate-900">Team</span>}>
      <TeamTabs />
      {children}
    </AppShell>
  );
}
