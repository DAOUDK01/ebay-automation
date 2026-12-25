"use client";
import { PhoneIncoming, PhoneOutgoing } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { dateTime } from "@/lib/api";
import { CALL_STATUS, clock, contactHref, OUTCOMES, type CallRecord } from "@/lib/calls";
import { labelOf } from "@/lib/customers";
import { CallButton } from "./CallButton";

export function CallList({ calls }: { calls: CallRecord[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {calls.map((c) => {
        const Icon = c.direction === "in" ? PhoneIncoming : PhoneOutgoing;
        const name = c.contactName || c.number;
        return (
          <li key={c.id} className="flex items-center gap-3 px-5 py-3 text-sm">
            <Icon aria-label={c.direction === "in" ? "They called" : "We called"} className="h-4 w-4 shrink-0 text-slate-400" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {c.contactId ? (
                  <Link href={contactHref(c.contactType, c.contactId)} className="font-medium text-slate-900 hover:underline">
                    {name}
                  </Link>
                ) : (
                  <span className="font-medium text-slate-900">{name}</span>
                )}
                <Badge color={CALL_STATUS[c.status].color}>{CALL_STATUS[c.status].label}</Badge>
                {c.seconds > 0 && <span className="text-xs tabular-nums text-slate-500">{clock(c.seconds)}</span>}
              </div>
              <p className="text-xs text-slate-500">{[dateTime(c.at), c.agent, c.contactName && c.number].filter(Boolean).join(" · ")}</p>
              {(c.outcome || c.note || c.reason) && <p className="mt-0.5 break-words text-slate-700">{[c.outcome && labelOf(OUTCOMES, c.outcome), c.note, c.reason].filter(Boolean).join(". ")}</p>}
            </div>
            {/\d{3}/.test(c.number) && <CallButton number={c.number} name={name} />}
          </li>
        );
      })}
    </ul>
  );
}
