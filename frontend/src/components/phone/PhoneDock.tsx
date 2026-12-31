"use client";
/** The call on screen, over whatever page is open: answer, mute, hold, keys, transfer, and the note afterwards. */
import { Grid3x3, Mic, MicOff, Pause, Phone, PhoneForwarded, PhoneIncoming, PhoneOff, Play, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import useSWR, { mutate } from "swr";
import { toast } from "@/components/toast";
import { Button, cx } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { CALL_STATUS, clock, OUTCOMES, type CallRecord } from "@/lib/calls";
import { addDays } from "@/lib/customers";
import { ContactLink } from "./ContactLink";
import { Keypad } from "./Keypad";
import { usePhone, type Live } from "./PhoneProvider";

export function PhoneDock() {
  const { live, conn, error } = usePhone();
  const pathname = usePathname();
  if (live)
    return (
      <section aria-label="Phone call" className="fixed inset-x-3 bottom-3 z-40 max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl print:hidden sm:left-auto sm:right-4 sm:w-80">
        {live.state === "ended" ? <After key={live.id} live={live} /> : live.via === "mobile" ? <OnMobile live={live} /> : <OnLine live={live} />}
      </section>
    );
  if (conn === "off" || pathname.startsWith("/calls")) return null;
  const dot = { ready: "bg-emerald-500", elsewhere: "bg-emerald-500", connecting: "bg-amber-400", failed: "bg-rose-500" }[conn];
  const say = { ready: "Phone ready", elsewhere: "Phone open in another tab", connecting: "Phone connecting", failed: error || "Phone not connected" }[conn];
  return (
    <Link href="/calls" title={say} aria-label={`${say}. Open the dialer`} className="fixed bottom-4 right-4 z-30 flex h-12 w-12 items-center justify-center rounded-full bg-slate-900 text-white shadow-lg hover:bg-slate-700 print:hidden">
      <Phone className="h-5 w-5" />
      <span className={cx("absolute right-0 top-0 h-3.5 w-3.5 rounded-full ring-2 ring-white", dot)} />
    </Link>
  );
}

function Who({ live, children }: { live: Live; children?: ReactNode }) {
  const c = live.contact;
  return (
    <div className="min-w-0">
      {c ? (
        <ContactLink type={c.type} id={c.id} className="block truncate text-base font-semibold text-slate-900">
          {c.name}
        </ContactLink>
      ) : (
        <p className="truncate text-base font-semibold text-slate-900">{live.number}</p>
      )}
      {c && <p className="text-xs text-slate-500">{c.phone || live.number}</p>}
      {c?.detail && <p className="line-clamp-2 text-xs text-slate-500">{c.detail}</p>}
      {children}
    </div>
  );
}

function Timer({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{clock(Math.max(0, (now - since) / 1000))}</span>;
}

function OnLine({ live }: { live: Live }) {
  const p = usePhone();
  const [open, setOpen] = useState<"" | "keys" | "transfer">("");
  const talking = live.state === "talking";
  const mates = (p.settings?.lines ?? []).filter((l) => l.agent !== p.agent);
  const tool = (label: string, icon: ReactNode, on: boolean, click: () => void) => (
    <button type="button" aria-pressed={on} onClick={click} className={cx("flex flex-1 flex-col items-center gap-1 rounded-lg py-2 text-xs font-medium", on ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200")}>
      {icon}
      {label}
    </button>
  );
  return (
    <div className="p-4">
      <p role="status" className={cx("mb-1 flex items-center gap-1.5 text-xs font-medium", talking ? "text-emerald-700" : "text-slate-500")}>
        {live.direction === "in" && !talking && <PhoneIncoming className="h-3.5 w-3.5" />}
        {talking ? live.held ? "On hold" : "Talking" : live.direction === "in" ? "Calling you" : "Calling…"}
        {talking && live.since && <Timer since={live.since} />}
      </p>
      <Who live={live} />
      {talking && (
        <div className="mt-4 flex gap-1.5">
          {tool(live.muted ? "Unmute" : "Mute", live.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />, live.muted, p.mute)}
          {tool(live.held ? "Resume" : "Hold", live.held ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />, live.held, p.hold)}
          {tool("Keys", <Grid3x3 className="h-4 w-4" />, open === "keys", () => setOpen(open === "keys" ? "" : "keys"))}
          {mates.length > 0 && tool("Transfer", <PhoneForwarded className="h-4 w-4" />, open === "transfer", () => setOpen(open === "transfer" ? "" : "transfer"))}
        </div>
      )}
      {talking && open === "keys" && <Keypad className="mt-3" onKey={p.key} />}
      {talking && open === "transfer" && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {mates.map((m) => (
            <Button key={m.user} size="sm" variant="secondary" onClick={() => p.transfer(m.user)}>
              {m.agent}
            </Button>
          ))}
        </div>
      )}
      <div className="mt-4 flex gap-2">
        {live.direction === "in" && !talking && (
          <Button variant="success" className="flex-1" onClick={p.answer}>
            <Phone className="h-4 w-4" /> Answer
          </Button>
        )}
        <Button variant="danger" className="flex-1" onClick={p.hangUp}>
          <PhoneOff className="h-4 w-4" /> {talking ? "Hang up" : live.direction === "in" ? "Decline" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}

/** no line: the agent dials on their own phone and says here how it went */
function OnMobile({ live }: { live: Live }) {
  const p = usePhone();
  return (
    <div className="p-4">
      <p className="mb-1 text-xs font-medium text-slate-500">Call on your own phone</p>
      <Who live={live} />
      <a href={`tel:${live.tel}`} className="mt-3 flex items-center justify-center gap-2 rounded-lg bg-slate-100 py-2.5 text-base font-semibold tabular-nums text-slate-900 hover:bg-slate-200">
        <Phone className="h-4 w-4" /> {live.tel}
      </a>
      <p className="mb-2 mt-4 text-xs font-medium text-slate-500">Did they answer?</p>
      <div className="flex gap-2">
        <Button size="sm" className="flex-1" onClick={() => p.finish("answered")}>
          Yes
        </Button>
        <Button size="sm" variant="secondary" className="flex-1" onClick={() => p.finish("no_answer")}>
          No
        </Button>
        <Button size="sm" variant="ghost" onClick={() => p.finish("cancelled")}>
          Didn&apos;t call
        </Button>
      </div>
    </div>
  );
}

/** what came of it, and when to get back to them */
function After({ live }: { live: Live }) {
  const p = usePhone();
  const { data } = useSWR<{ today: string }>("/customers/followups", fetcher, { revalidateOnFocus: false });
  const [outcome, setOutcome] = useState("");
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const c = live.contact;
  const talked = live.status === "answered";
  const canSave = !c && /\d{7}/.test(live.number.replace(/\D/g, ""));

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      let customer = c?.type === "customer";
      if (canSave && name.trim()) {
        const { call } = await api<{ call: CallRecord }>(`/calls/${live.id}/customer`, { body: { name } });
        p.saved({ type: "customer", id: call.contactId, name, detail: "", phone: live.number, phoneKey: "", doNotCall: false });
        customer = true;
      }
      if (outcome || note.trim() || (customer && next))
        await api(`/calls/${live.id}`, { method: "PATCH", body: { ...(outcome ? { outcome } : {}), note, ...(customer && next ? { followUpOn: next, followUpNote: note.slice(0, 300) } : {}) } });
      void mutate((k) => typeof k === "string" && (k.startsWith("/calls") || k.startsWith("/customers")));
      toast.success("Call saved");
      p.close();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }
  const chip = (on: boolean) => cx("rounded-full px-2.5 py-1 text-xs font-medium", on ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200");

  return (
    <form onSubmit={save} className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <Who live={live}>
          <p role="status" className="mt-1 text-xs font-medium text-slate-600">
            {CALL_STATUS[live.status].label}
            {live.seconds > 0 && ` · ${clock(live.seconds)}`}
          </p>
          {live.reason && <p className="text-xs text-rose-700">{live.reason}</p>}
        </Who>
        <button type="button" aria-label="Close without a note" onClick={p.close} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <X className="h-4 w-4" />
        </button>
      </div>
      {canSave && <input className="input" aria-label="Save this number as a customer" placeholder="Name, to save as a customer" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}
      {talked && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="How it went">
          {OUTCOMES.map((o) => (
            <button key={o.key} type="button" aria-pressed={outcome === o.key} onClick={() => setOutcome(outcome === o.key ? "" : o.key)} className={chip(outcome === o.key)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
      <textarea className="input" rows={2} maxLength={1000} aria-label="Note" placeholder="What was said or agreed?" value={note} onChange={(e) => setNote(e.target.value)} />
      {(c?.type === "customer" || (canSave && name.trim())) && data?.today && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-500">Follow up</span>
          {([["Tomorrow", 1], ["3 days", 3], ["1 week", 7]] as const).map(([label, n]) => {
            const day = addDays(data.today, n);
            return (
              <button key={n} type="button" aria-pressed={next === day} onClick={() => setNext(next === day ? "" : day)} className={chip(next === day)}>
                {label}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="flex-1" loading={busy} disabled={!live.id || (!outcome && !note.trim() && !next && !name.trim())}>
          Save
        </Button>
        {live.direction === "out" && !talked && (
          <Button
            size="sm"
            variant="secondary"
            type="button"
            onClick={() => {
              p.close();
              p.call(live.number, live.via);
            }}
          >
            Call again
          </Button>
        )}
      </div>
    </form>
  );
}
