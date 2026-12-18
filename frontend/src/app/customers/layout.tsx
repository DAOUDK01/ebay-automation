"use client";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";

export default function CustomersLayout({ children }: { children: ReactNode }) {
  return <AppShell header={<span className="text-sm font-medium text-slate-900">Customers</span>}>{children}</AppShell>;
}
