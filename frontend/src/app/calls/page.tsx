"use client";
import { Delete, Phone } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { ContactLink } from "@/components/phone/ContactLink";
import { Keypad } from "@/components/phone/Keypad";
import { CallButton } from "@/components/phone/CallButton";
import { usePhone } from "@/components/phone/PhoneProvider";
import { Alert, Badge, Button, Card, cx } from "@/components/ui";
import { fetcher, timeAgo } from "@/lib/api";
import { clock, uaeHour, uaeTime, type Contact } from "@/lib/calls";
import { dayText, type CrmCard, type FollowUps } from "@/lib/customers";
import { useMe } from "@/lib/me";

export default function CallsPage() {
  const { agent, conn, error } = usePhone();
  const { admin } = useMe();
  const hour = uaeHour();
  return (
    <div className="space-y-5">
      {conn === "failed" && <Alert kind="error">{error}</Alert>}
      {!agent && <Alert kind="info">Choose your name at the top, so your calls count for you.</Alert>}
      {(hour < 9 || hour >= 18) && (
        <Alert kind="warning">It&apos;s {uaeTime()} in the UAE. Marketing calls there are only allowed from 9 am to 6 pm.</Alert>
      )}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Dialer />
        <div className="space-y-6">
          <ToCall />
          {admin && <Today />}
        </div>
      </div>
    </div>
  );
}

function Dialer() {
  const { call, conn, live } = usePhone();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const { data } = useSWR<{ contacts: Contact[] }>(`/calls/contacts?q=${encodeURIComponent(q)}`, fetcher, { keepPreviousData: true });
  const isNumber = /^[+\d][\d\s().-]*$/.test(text.trim()) && text.replace(/\D/g, "").length >= 3;
  const busy = !!live && live.state !== "ended";
  const dial = (via?: "mobile") => isNumber && call(text.trim(), via);

  return (
    <Card bodyClassName="p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          dial();
        }}
      >
        <div className="relative">
          <input className="input pr-10 text-lg tabular-nums" aria-label="Name or phone number" placeholder="Name or number" maxLength={60} value={text} onChange={(e) => setText(e.target.value)} />
          {text && (
            <button type="button" aria-label="Delete the last digit" onClick={() => setText(text.slice(0, -1))} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <Delete className="h-4 w-4" />
            </button>
          )}
        </div>
        <Keypad className="mt-3" onKey={(k) => setText((t) => t + k)} />
        <Button type="submit" variant="success" className="mt-3 w-full" disabled={!isNumber || busy}>
          <Phone className="h-4 w-4" /> {conn === "off" ? "Call on my phone" : "Call"}
        </Button>
        {conn !== "off" && isNumber && (
          <Button type="button" variant="ghost" size="sm" className="mt-1 w-full" disabled={busy} onClick={() => dial("mobile")}>
            Call on my own phone instead
          </Button>
        )}
      </form>
      {!!data?.contacts.length && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <h2 className="text-xs font-medium text-slate-500">{q ? "Found" : "Vendors"}</h2>
          <ul className="mt-1 max-h-72 divide-y divide-slate-100 overflow-y-auto">
            {data.contacts.map((c) => (
              <li key={`${c.id}${c.phoneKey}`} className="flex items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <ContactLink type={c.type} id={c.id} className="block truncate font-medium text-slate-900">
                    {c.name}
                  </ContactLink>
                  <p className="truncate text-xs text-slate-500">{[c.phone, c.detail].filter(Boolean).join(" · ")}</p>
                </div>
                {c.doNotCall ? <Badge color="red">Do not call</Badge> : <CallButton number={c.phone} name={c.name} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {q && data && !data.contacts.length && !isNumber && <p className="mt-4 text-sm text-slate-500">Nobody with this name has a phone number saved.</p>}
      {!q && data && !data.contacts.length && <p className="mt-4 text-sm text-slate-500">Vendors show here once their phone number is in their contact details.</p>}
    </Card>
  );
}

/** follow-ups that are due, then customers waiting for an answer */
function ToCall() {
  const { agent } = usePhone();
  const [mine, setMine] = useState(true);
  const only = mine && agent;
  const { data } = useSWR<FollowUps>(`/customers/followups${only ? `?assignee=${encodeURIComponent(agent)}` : ""}`, fetcher, { keepPreviousData: true, refreshInterval: 60_000 });
  const seen = new Set<string>();
  const rows: { c: CrmCard; why: string; late: boolean }[] = [];
  const add = (list: CrmCard[], why: (c: CrmCard) => string, late: boolean) => {
    for (const c of list) if (c.phone && !seen.has(c.id) && seen.add(c.id)) rows.push({ c, why: why(c), late });
  };
  if (data) {
    add(data.overdue.rows, (c) => `Follow-up missed: ${dayText(c.followUpOn)}${c.followUpNote ? `, ${c.followUpNote}` : ""}`, true);
    add(data.due.rows, (c) => `Follow up today${c.followUpNote ? `: ${c.followUpNote}` : ""}`, false);
    add(data.waiting.rows, (c) => `Waiting since ${timeAgo(c.lastInboundAt)}`, false);
  }
  return (
    <Card
      title={`To call (${rows.length})`}
      subtitle="Follow-ups due and customers waiting for an answer"
      bodyClassName="p-0"
      actions={
        agent ? (
          <select className="input w-auto py-1 text-xs" aria-label="Whose customers" value={mine ? "mine" : "all"} onChange={(e) => setMine(e.target.value === "mine")}>
            <option value="mine">My customers</option>
            <option value="all">Everybody&apos;s</option>
          </select>
        ) : undefined
      }
    >
      {!data ? null : !rows.length ? (
        <p className="px-5 py-6 text-sm text-slate-500">{only ? "Nobody is waiting for you." : "Nobody is waiting for a call."}</p>
      ) : (
        <ul className="max-h-[28rem] divide-y divide-slate-100 overflow-y-auto">
          {rows.map(({ c, why, late }) => (
            <li key={c.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
              <div className="min-w-0">
                <Link href={`/customers/${c.id}`} className="font-medium text-slate-900 hover:underline">
                  {c.name}
                </Link>
                <p className="truncate text-xs text-slate-600">{[c.lookingFor, c.vehicle].filter(Boolean).join(" · ") || c.lastMessage}</p>
                <p className={cx("text-xs", late ? "font-medium text-rose-700" : "text-slate-500")}>{why}</p>
              </div>
              <CallButton number={c.phone} name={c.name} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Today() {
  const { data } = useSWR<{ agents: { agent: string; made: number; answered: number; missed: number; seconds: number }[] }>("/calls/day", fetcher, { refreshInterval: 60_000 });
  if (!data?.agents.length) return null;
  return (
    <Card title="Calls today" bodyClassName="p-0">
      <div className="overflow-x-auto">
        <table className="data-table min-w-full text-sm">
          <thead>
            <tr>
              <th className="table-th">Agent</th>
              <th className="table-th num">Made</th>
              <th className="table-th num">Answered</th>
              <th className="table-th num">Missed</th>
              <th className="table-th num">Talking</th>
            </tr>
          </thead>
          <tbody>
            {data.agents.map((a) => (
              <tr key={a.agent}>
                <td className="table-td font-medium text-slate-900">{a.agent || "No name chosen"}</td>
                <td className="table-td num">{a.made}</td>
                <td className="table-td num">{a.answered}</td>
                <td className="table-td num">{a.missed}</td>
                <td className="table-td num">{clock(a.seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
