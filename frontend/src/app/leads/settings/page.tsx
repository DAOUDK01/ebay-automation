"use client";
import { Copy, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Spinner, Toggle } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import type { WatiSettings } from "@/lib/leads";

function copy(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied"),
    () => toast.error("Couldn't copy - select the text and copy it"),
  );
}

export default function LeadSettingsPage() {
  const { data, error, mutate } = useSWR<{ settings: WatiSettings }>("/leads/settings", fetcher);
  const s = data?.settings;
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");
  const [team, setTeam] = useState<string[]>([]);
  const [person, setPerson] = useState("");
  const [redTo, setRedTo] = useState("");
  const [useClaude, setUseClaude] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!s) return;
    setEndpoint(s.endpoint);
    setTeam(s.team);
    setRedTo(s.unavailableAssignee);
    setUseClaude(s.useClaude);
  }, [s]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!s) return <Spinner />;

  async function save(body: Partial<{ endpoint: string; token: string; team: string[]; unavailableAssignee: string; useClaude: boolean }>, ok = "Saved") {
    setBusy(true);
    try {
      const r = await api<{ settings: WatiSettings }>("/leads/settings", { method: "PUT", body });
      mutate(r, { revalidate: false });
      toast.success(ok);
      setToken("");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function newWebhook() {
    if (!(await confirmDialog("Make a new webhook address?\n\nThe current one stops working: paste the new one into WATI.", { confirmLabel: "New address" }))) return;
    try {
      mutate(await api<{ settings: WatiSettings }>("/leads/settings/new-webhook", { body: {} }), { revalidate: false });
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
  const teamDirty = JSON.stringify(team) !== JSON.stringify(s.team) || redTo !== s.unavailableAssignee || useClaude !== s.useClaude;

  return (
    <div className="space-y-6">
      <Card title="1. Receive WhatsApp messages from WATI">
        <p className="mb-3 text-sm text-slate-600">
          In WATI, add a webhook for the <b>Message Received</b> event with this address. Every customer message then shows up in the inbox within
          seconds. Keep the address private: anyone who has it can post messages into your inbox.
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
        <p className="mt-3 text-xs text-slate-500">
          {s.lastWebhookAt ? `Last message received ${timeAgo(s.lastWebhookAt)}.` : "No message received yet: send a test WhatsApp message to your WATI number after adding the webhook."}
        </p>
        {s.lastError && (
          <div className="mt-3">
            <Alert>The last message couldn&apos;t be processed: {s.lastError}</Alert>
          </div>
        )}
      </Card>

      <Card title="2. Reply from this app (optional)" actions={s.connected ? <Badge color="green">connected</Badge> : <Badge>not connected</Badge>}>
        <p className="mb-4 text-sm text-slate-600">
          To send replies from a lead, add WATI&apos;s <b>API Endpoint</b> and <b>Access Token</b> (in WATI under API Docs / Developers). The token is stored
          encrypted and never shown again.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="label">API Endpoint</label>
            <input className="input" placeholder="https://live-mt-server.wati.io/123456" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
          </div>
          <div>
            <label className="label">Access token</label>
            <input
              className="input"
              type="password"
              autoComplete="off"
              placeholder={s.hasToken ? "Saved - type a new one to replace it" : "Paste the token"}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <Button loading={busy} disabled={busy || (endpoint.trim() === s.endpoint && !token.trim())} onClick={() => save({ endpoint: endpoint.trim(), ...(token.trim() ? { token: token.trim() } : {}) })}>
            Save
          </Button>
          {s.hasToken && (
            <Button
              variant="ghost"
              onClick={async () => {
                try {
                  mutate(await api<{ settings: WatiSettings }>("/leads/settings/token", { method: "DELETE" }), { revalidate: false });
                  toast.success("Token removed");
                } catch (e: any) {
                  toast.error(e.message);
                }
              }}
            >
              Remove token
            </Button>
          )}
        </div>
      </Card>

      <Card
        title="3. Team and procurement"
        actions={
          teamDirty && (
            <Button size="sm" loading={busy} onClick={() => save({ team, unavailableAssignee: redTo, useClaude })}>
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
              <label className="label">Red leads (nobody has the part) go to</label>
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
              label="Let Claude read messages without a clear part number (a fraction of a cent each, from the Master Inventory budget)"
            />
          </div>
        </div>
      </Card>
    </div>
  );
}
