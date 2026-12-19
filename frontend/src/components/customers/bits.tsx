"use client";
/** Small pieces shared by the CRM pages. */
import { Copy, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/components/toast";
import { Badge, Button, cx } from "@/components/ui";
import { askText, DETAILS, filledPct, LOST_REASONS, type Customer, type Detail } from "@/lib/customers";

/** how many of the details we need are known */
export function Filled({ missing, className }: { missing: Detail[]; className?: string }) {
  const pct = filledPct(missing);
  const label = missing.length ? `Missing: ${missing.map((d) => DETAILS[d]).join(", ")}` : "All details are there";
  return (
    <div className={cx("flex items-center gap-2", className)} title={label}>
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200" role="img" aria-label={`${pct}% filled in. ${label}`}>
        <div className={cx("h-full rounded-full", pct === 100 ? "bg-emerald-500" : pct >= 60 ? "bg-amber-400" : "bg-rose-400")} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs tabular-nums text-slate-500">{pct}%</span>
    </div>
  );
}

export const Heat = ({ interest, stage }: { interest: string; stage: string }) =>
  interest === "hot" && stage !== "lost" && stage !== "customer" ? <Badge color="red">Hot</Badge> : null;

/** what is still missing, and a ready message asking the customer for it in their language */
export function AskDetails({ c }: { c: Customer }) {
  const ask = askText(c.missing, c.language === "Arabic");
  const [text, setText] = useState(ask);
  useEffect(() => setText(ask), [ask]);
  if (!c.missing.length) return <p className="text-sm text-emerald-700">Everything we need to find the part is filled in.</p>;
  async function copy(open?: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(open ? "Message copied: paste it in the chat" : "Message copied");
    } catch {
      toast.error("Couldn't copy: select the text and copy it");
    }
    if (open) window.open(open, "_blank", "noopener");
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {c.missing.map((d) => (
          <Badge key={d} color="yellow">
            {DETAILS[d]}
          </Badge>
        ))}
      </div>
      {ask && (
        <>
          <textarea className="input" dir="auto" rows={5} aria-label="Message asking for the missing details" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            {c.chatLink && (
              <Button size="sm" onClick={() => copy(c.chatLink)}>
                <MessageCircle className="h-3.5 w-3.5" /> Copy and open chat
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => copy()}>
              <Copy className="h-3.5 w-3.5" /> Copy
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** asks why before a deal is marked lost */
export function LostDialog({ name, onPick, onCancel }: { name: string; onPick: (reason: string) => void; onCancel: () => void }) {
  const [other, setOther] = useState("");
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onCancel}>
      <div role="dialog" aria-modal="true" aria-label={`Why was ${name} lost?`} className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-sm font-semibold text-slate-900">Why was {name} lost?</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {LOST_REASONS.map((r, i) => (
            <Button key={r} size="sm" variant="secondary" autoFocus={i === 0} onClick={() => onPick(r)}>
              {r}
            </Button>
          ))}
        </div>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (other.trim()) onPick(other.trim());
          }}
        >
          <input className="input" aria-label="Another reason" placeholder="Another reason" maxLength={300} value={other} onChange={(e) => setOther(e.target.value)} />
          <Button type="submit" disabled={!other.trim()}>
            Save
          </Button>
        </form>
        <Button variant="ghost" size="sm" className="mt-3" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** "Anyone / Nobody / Ali ..." */
export function AgentFilter({ value, team, onChange }: { value: string; team: string[]; onChange: (v: string) => void }) {
  return (
    <select className="input w-auto" aria-label="Agent" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All agents</option>
      <option value="-">Not assigned</option>
      {team.map((t) => (
        <option key={t}>{t}</option>
      ))}
    </select>
  );
}
