import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";

export default function UsersLayout({ children }: { children: ReactNode }) {
  return <AppShell header={<span className="text-sm font-medium text-slate-900">Users</span>}>{children}</AppShell>;
}
