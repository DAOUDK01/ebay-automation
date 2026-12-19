"use client";
import { Upload } from "lucide-react";
import { useState } from "react";
import { toast } from "@/components/toast";
import { Alert, Button, Card, Toggle } from "@/components/ui";
import type { ImportResult } from "@/lib/customers";

/** Bring the leads over from Zoho: choose the exported file, see what would happen, then import. */
export function ImportZoho({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [look, setLook] = useState<ImportResult | null>(null);
  const [ai, setAi] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(f: File, apply: boolean) {
    setBusy(true);
    setError("");
    try {
      const q = new URLSearchParams({ name: f.name, ...(apply ? { apply: "1", ...(ai ? { ai: "1" } : {}) } : {}) });
      const res = await fetch(`/api/customers/import?${q}`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/octet-stream" }, body: f });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) throw new Error(body?.error ?? `The import failed (${res.status})`);
      if (!apply) return setLook(body);
      toast.success(`${body.added} added, ${body.updated} updated`);
      onDone();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Import leads from Zoho" className="mb-6">
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          In Zoho CRM open <b>Setup → Data Administration → Export</b>, choose <b>Leads</b> with all fields, and upload the CSV file here. Customers you already have keep their details; only empty ones are filled.
        </p>
        <input
          type="file"
          accept=".csv,.xlsx"
          aria-label="Zoho export file"
          disabled={busy}
          className="block text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-200"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            setLook(null);
            setError("");
            if (f) send(f, false);
          }}
        />
        {error && <Alert>{error}</Alert>}
        {busy && !look && <p className="text-sm text-slate-500">Reading the file…</p>}
        {look && (
          <>
            <Alert kind="info">
              {look.rows} leads in the file: <b>{look.added} new</b>, {look.updated} already here{look.skippedCount ? `, ${look.skippedCount} skipped` : ""}.
            </Alert>
            {look.skipped.length > 0 && (
              <ul className="max-h-32 list-disc overflow-y-auto pl-5 text-xs text-slate-500">
                {look.skipped.map((s) => (
                  <li key={s.row}>
                    Row {s.row}: {s.reason}
                  </li>
                ))}
              </ul>
            )}
            {look.unknownAgents.length > 0 && (
              <Alert kind="warning">
                These people answered customers but aren&apos;t in your team: {look.unknownAgents.map((a) => `${a.name} (${a.n})`).join(", ")}. Add them with exactly these names on Team progress first, and their customers are
                assigned to them.
              </Alert>
            )}
            {look.readable > 0 && (
              <Toggle
                checked={ai}
                onChange={setAi}
                label={`Let the AI read ${look.readable} customers' messages to fill in the missing car, part and city. Up to about a cent each, from the Master Inventory AI budget; it runs in the background.`}
              />
            )}
          </>
        )}
        <div className="flex gap-2">
          <Button loading={busy} disabled={!file || !look || !(look.added + look.updated)} onClick={() => file && send(file, true)}>
            <Upload className="h-4 w-4" /> Import
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Card>
  );
}
