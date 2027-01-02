"use client";
import { Copy, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { CatchUp } from "@/components/leads/CatchUp";
import { DeliveryWarning } from "@/components/leads/DeliveryWarning";
import { toast } from "@/components/toast";
import { Alert, Button, Card, Spinner, Toggle } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import type { LeadSettings } from "@/lib/leads";
import { WORK_MODELS } from "@/lib/models";

function copy(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied"),
    () => toast.error("Couldn't copy - select the text and copy it"),
  );
}

export default function LeadSettingsPage() {
  const { data, error, mutate } = useSWR<{ settings: LeadSettings }>("/leads/settings", fetcher, {
    refreshInterval: (d) => (d?.settings.catchUp.running ? 4000 : 60_000),
  });
  const s = data?.settings;
  const [account, setAccount] = useState("");
  const [team, setTeam] = useState<string[]>([]);
  const [person, setPerson] = useState("");
  const [redTo, setRedTo] = useState("");
  const [useClaude, setUseClaude] = useState(true);
  const [aiModel, setAiModel] = useState("");
  const [busy, setBusy] = useState(false);

  // only when these change: the page refreshes itself, and that mustn't undo what somebody is typing
  const stored = s && JSON.stringify([s.watiAccount, s.team, s.unavailableAssignee, s.useClaude, s.aiModel]);
  useEffect(() => {
    if (!s) return;
    setAccount(s.watiAccount);
    setTeam(s.team);
    setRedTo(s.unavailableAssignee);
    setUseClaude(s.useClaude);
    setAiModel(s.aiModel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!s) return <Spinner />;

  async function save(body: Partial<{ watiAccount: string; team: string[]; unavailableAssignee: string; useClaude: boolean; aiModel: string }>) {
    setBusy(true);
    try {
      mutate(await api<{ settings: LeadSettings }>("/leads/settings", { method: "PUT", body }), { revalidate: false });
      toast.success("Saved");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function newWebhook() {
    if (!(await confirmDialog("Make a new webhook address?\n\nThe current one stops working: paste the new one into WATI.", { confirmLabel: "New address" }))) return;
    try {
      mutate(await api<{ settings: LeadSettings }>("/leads/settings/new-webhook", { body: {} }), { revalidate: false });
      toast.success("New webhook address - update it in WATI");
    } catch (e: any) {
      toast.error(e.message);
    }
  }
  const addPerson = () => {
    const p = person.trim();
    if (p && !team.includes(p)) setTeam([...team, p]);
    setPerson("");
  };
  const dirty = JSON.stringify(team) !== JSON.stringify(s.team) || redTo !== s.unavailableAssignee || useClaude !== s.useClaude || aiModel !== s.aiModel;

  return (
    <div className="space-y-6">
      <DeliveryWarning s={s} />
      <Card title="WhatsApp messages from WATI">
        <p className="mb-3 text-sm text-slate-600">
          In WATI (Webhooks), this address receives the <b>Message Received</b> event. Each customer message is read by the AI and checked against
          our stock. Nothing is sent back to the customer or to other tools. Keep the address private.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 break-all rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-800">{s.webhookUrl}</code>
          <Button size="sm" variant="secondary" onClick={() => copy(s.webhookUrl)}>
            <Copy className="h-3.5 w-3.5" /> Copy
          </Button>
          <Button size="sm" variant="ghost" onClick={newWebhook}>
            <RefreshCw className="h-3.5 w-3.5" /> New address
          </Button>
        </div>
        <p className="mt-3 text-xs text-slate-500">{s.lastWebhookAt ? `Last message received ${timeAgo(s.lastWebhookAt)}.` : "No message received yet."}</p>
        {s.lastError && (
          <div className="mt-3">
            <Alert>The last message couldn&apos;t be processed: {s.lastError}</Alert>
          </div>
        )}
        <p className="mt-2 text-sm text-slate-600">
          {s.lastReplyAt ? (
            <>Agents&apos; replies in WATI are counted in the CRM. Last one {timeAgo(s.lastReplyAt)}.</>
          ) : (
            <>
              To count agents&apos; WhatsApp replies in the CRM, also tick the <b>Session Message Sent</b> event for this address in WATI.
            </>
          )}
        </p>
        <div className="mt-4 max-w-sm">
          <label className="label">WATI account number (for &quot;Open chat in WATI&quot; links)</label>
          <div className="flex gap-2">
            <input className="input" inputMode="numeric" placeholder="e.g. 10253005" value={account} onChange={(e) => setAccount(e.target.value.replace(/\D/g, ""))} />
            <Button variant="secondary" loading={busy} disabled={busy || account === s.watiAccount} onClick={() => save({ watiAccount: account })}>
              Save
            </Button>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">The number in your WATI address: live.wati.io/<b>10253005</b>/…</p>
        </div>
      </Card>

      <CatchUp s={s} onChange={(d) => mutate(d, { revalidate: false })} />

      <Card
        title="Team and AI"
        actions={
          dirty && (
            <Button size="sm" loading={busy} onClick={() => save({ team, unavailableAssignee: redTo, useClaude, aiModel })}>
              Save
            </Button>
          )
        }
      >
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <label className="label">People who handle leads</label>
            <div className="mb-2 flex flex-wrap gap-1">
              {team.map((p) => (
                <span key={p} className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-sm text-slate-700">
                  {p}
                  <button onClick={() => setTeam(team.filter((x) => x !== p))} aria-label={`Remove ${p}`}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {!team.length && <span className="text-sm text-slate-400">Nobody yet</span>}
            </div>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                addPerson();
              }}
            >
              <input className="input" placeholder="Name" maxLength={60} value={person} onChange={(e) => setPerson(e.target.value)} />
              <Button type="submit" variant="secondary" disabled={!person.trim()}>
                Add
              </Button>
            </form>
          </div>
          <div className="space-y-4">
            <div>
              <label className="label">&quot;Not in stock&quot; leads go to (procurement)</label>
              <select className="input" value={redTo} onChange={(e) => setRedTo(e.target.value)}>
                <option value="">Nobody - assign by hand</option>
                {team.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <p className="mt-0.5 text-xs text-slate-400">They&apos;re also moved to &quot;Sourcing&quot;.</p>
            </div>
            <Toggle
              checked={useClaude}
              onChange={setUseClaude}
              label="AI reads the messages (car, parts, part numbers) and judges the stock matches, from the Master Inventory budget. Off = part numbers only."
            />
            <div>
              <label className="label" htmlFor="ai-model">AI model</label>
              <select id="ai-model" className="input" value={aiModel} onChange={(e) => setAiModel(e.target.value)}>
                {WORK_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <p className="mt-0.5 text-xs text-slate-400">Also used for imported customers, part research, vendor sheet columns and the team summary.</p>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
