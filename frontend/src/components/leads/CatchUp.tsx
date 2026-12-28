"use client";
import { useState } from "react";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Button, Card } from "@/components/ui";
import { api, timeAgo } from "@/lib/api";
import type { LeadSettings } from "@/lib/leads";

/** Messages WATI's webhook didn't bring: the API token, "Catch up now", and how the last run went. */
export function CatchUp({ s, onChange }: { s: LeadSettings; onChange: (d: { settings: LeadSettings }) => void }) {
  const c = s.catchUp;
  const [token, setToken] = useState("");
  const [editing, setEditing] = useState(false);
  const [days, setDays] = useState(14);
  const [busy, setBusy] = useState(false);

  async function send(method: "PUT" | "POST", body: object, done: string) {
    setBusy(true);
    try {
      onChange(await api<{ settings: LeadSettings }>("/leads/settings/catch-up", { method, body }));
      toast.success(done);
      setToken("");
      setEditing(false);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!(await confirmDialog("Remove the WATI token?\n\nMissed messages are no longer fetched. Leads already here stay.", { confirmLabel: "Remove" }))) return;
    send("PUT", { token: "" }, "Token removed");
  }

  return (
    <Card title="Catch up from WATI">
      <p className="mb-3 text-sm text-slate-600">
        Brings in messages WATI didn&apos;t send us. New customers are checked every hour and all conversations once a day. It only reads: nothing is
        sent to customers or changed in WATI.
      </p>
      {!c.on || editing ? (
        <form
          className="max-w-xl"
          onSubmit={(e) => {
            e.preventDefault();
            send("PUT", { token }, "Token saved - catching up on the last 14 days");
          }}
        >
          <label className="label" htmlFor="wati-token">
            WATI API token
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="wati-token"
              className="input min-w-0 flex-1"
              type="password"
              autoComplete="off"
              placeholder="Paste the token"
              maxLength={4000}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button type="submit" loading={busy} disabled={busy || !token.trim() || !s.watiAccount}>
              Save and catch up
            </Button>
            {editing && (
              <Button type="button" variant="ghost" onClick={() => (setEditing(false), setToken(""))}>
                Cancel
              </Button>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {s.watiAccount
              ? "In WATI: Connectors → API Tokens. It is stored encrypted and never shown again."
              : "Save your WATI account number above first."}{" "}
            The AI reads recovered requests too, about a cent each, using at most 80% of the month&apos;s AI budget.
          </p>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select className="input w-auto" aria-label="How far back" value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={c.running}>
            {[3, 7, 14, 30].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
          <Button loading={busy || c.running} disabled={busy || c.running} onClick={() => send("POST", { days }, "Catching up")}>
            {c.running ? "Catching up…" : "Catch up now"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            Change token
          </Button>
          <Button size="sm" variant="ghost" onClick={remove}>
            Remove token
          </Button>
        </div>
      )}
      {c.on && (
        <p className="mt-3 text-sm text-slate-600" role="status">
          {c.running
            ? c.total
              ? `Reading conversations: ${c.checked.toLocaleString()} of ${c.total.toLocaleString()}, ${c.found.toLocaleString()} missed message${c.found === 1 ? "" : "s"} found so far. You can leave this page.`
              : "Starting: reading the list of contacts…"
            : c.finishedAt
              ? `Last run ${timeAgo(c.finishedAt)}: ${c.checked.toLocaleString()} conversation${c.checked === 1 ? "" : "s"} checked, ${c.found ? `${c.found.toLocaleString()} missed message${c.found === 1 ? "" : "s"} added` : "nothing missing"}.`
              : ""}
        </p>
      )}
      {c.on && c.error && !c.running && (
        <div className="mt-3">
          <Alert kind="warning">{c.error}</Alert>
        </div>
      )}
    </Card>
  );
}
