"use client";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { AiCard } from "@/components/AiCard";
import { HOME } from "@/lib/nav";

export default function AiPage() {
  return (
    <div className="space-y-4">
      <Link href={HOME} className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
        <ChevronLeft className="h-4 w-4" /> Dashboard
      </Link>
      <AiCard />
    </div>
  );
}
