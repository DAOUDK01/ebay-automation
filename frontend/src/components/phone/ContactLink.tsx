"use client";
import Link from "next/link";
import { contactHref } from "@/lib/calls";
import { useMe } from "@/lib/me";
import { memberMayOpen } from "@/lib/nav";

/** A customer's or vendor's name, as a link when this person may open their page. */
export function ContactLink({ type, id, className = "", children }: { type: string; id: string; className?: string; children: React.ReactNode }) {
  const { admin } = useMe();
  const href = id ? contactHref(type, id) : "";
  if (!href || !(admin || memberMayOpen(href))) return <span className={className}>{children}</span>;
  return (
    <Link href={href} className={`${className} hover:underline`}>
      {children}
    </Link>
  );
}
