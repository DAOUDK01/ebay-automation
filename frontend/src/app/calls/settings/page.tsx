"use client";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import useSWR, { mutate } from "swr";
import { useTeam } from "@/components/customers/CustomerForm";
import { usePhone } from "@/components/phone/PhoneProvider";
import { toast } from "@/components/toast";
import { Alert, Button, Card, Loading } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { PhoneSettings } from "@/lib/calls";

export default function CallSettingsPage() {
  const { data, error } = useSWR<{ settings: PhoneSettings }>("/calls/settings", fetcher);
  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <Loading />;
  return <Form key={data.settings.updatedAt ?? "new"} settings={data.settings} />;
}

const FORMATS = [
  { key: "plus", label: "+971501234567" },
  { key: "zeros", label: "00971501234567" },
  { key: "local", label: "0501234567 (as dialled inside the UAE)" },
];

function Form({ settings }: { settings: PhoneSettings }) {
  const { conn, error, agent } = usePhone();
  const team = useTeam();
  const [f, setF] = useState({ server: settings.server, domain: settings.domain, callerNumber: settings.callerNumber, dialFormat: settings.dialFormat });
  const [lines, setLines] = useState(settings.lines.map((l) => ({ ...l, password: "" })));
  const [busy, setBusy] = useState(false);
  const setLine = (i: number, patch: object) => setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  async function save() {
    setBusy(true);
    try {
      const saved = await api<{ settings: PhoneSettings }>("/calls/settings", {
        method: "PUT",
        body: { ...f, lines: lines.map(({ agent, user, password }) => ({ agent, user, ...(password ? { password } : {}) })) },
      });
      toast.success("Phone line saved");
      await mutate("/calls/settings", saved, { revalidate: false });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      {conn === "ready" && <Alert kind="success">{agent}&apos;s line is connected. Calls go out from this browser.</Alert>}
      {conn === "failed" && <Alert kind="error">{error}</Alert>}
      {!settings.lines.length && (
        <Alert kind="info">
          Without a phone line, agents can already call on their own phones and the calls are written down here. For calls in the browser, get a business line from du or e& (Etisalat) with a phone system that
          supports <b>WebRTC (SIP over secure WebSocket)</b>, and fill in what they give you.
        </Alert>
      )}
      <Card title="Phone system" subtitle="Your phone company or phone system supplier gives you these">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="label">Secure WebSocket address</span>
            <input className="input" placeholder="wss://pbx.example.ae:8089/ws" value={f.server} onChange={(e) => setF({ ...f, server: e.target.value })} />
          </label>
          <label className="block">
            <span className="label">SIP domain</span>
            <input className="input" placeholder="pbx.example.ae" value={f.domain} onChange={(e) => setF({ ...f, domain: e.target.value })} />
          </label>
          <label className="block">
            <span className="label">Your number, as customers see it</span>
            <input className="input" type="tel" placeholder="+971 4 000 0000" value={f.callerNumber} onChange={(e) => setF({ ...f, callerNumber: e.target.value })} />
          </label>
          <label className="block sm:col-span-2">
            <span className="label">How the phone system wants numbers</span>
            <select className="input" value={f.dialFormat} onChange={(e) => setF({ ...f, dialFormat: e.target.value as PhoneSettings["dialFormat"] })}>
              {FORMATS.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Card title="Agents' lines" subtitle="Each agent needs their own extension. Passwords are stored encrypted and never shown again.">
        <ul className="space-y-3">
          {lines.map((l, i) => (
            <li key={i} className="flex flex-wrap items-end gap-2">
              <label className="block min-w-[9rem] flex-1">
                <span className="label">Agent</span>
                <select className="input" value={l.agent} onChange={(e) => setLine(i, { agent: e.target.value })}>
                  <option value="">Choose</option>
                  {[...new Set([...team, l.agent].filter(Boolean))].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label className="block min-w-[7rem] flex-1">
                <span className="label">Extension</span>
                <input className="input" autoComplete="off" placeholder="101" value={l.user} onChange={(e) => setLine(i, { user: e.target.value })} />
              </label>
              <label className="block min-w-[9rem] flex-1">
                <span className="label">Password</span>
                <input className="input" type="password" autoComplete="new-password" placeholder={l.hasPassword ? "Saved" : ""} value={l.password} onChange={(e) => setLine(i, { password: e.target.value })} />
              </label>
              <Button variant="ghost" aria-label={`Remove ${l.agent || "this line"}`} onClick={() => setLines(lines.filter((_, n) => n !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
        <Button size="sm" variant="secondary" className={lines.length ? "mt-3" : ""} onClick={() => setLines([...lines, { agent: "", user: "", password: "", hasPassword: false }])}>
          <Plus className="h-3.5 w-3.5" /> Add a line
        </Button>
        {!team.length && <p className="mt-3 text-sm text-slate-500">Add your team first, under CRM, Team progress.</p>}
      </Card>
      <Button loading={busy} onClick={save}>
        Save phone line
      </Button>
    </div>
  );
}
