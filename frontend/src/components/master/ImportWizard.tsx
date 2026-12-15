"use client";
import { Sparkles, X } from "lucide-react";
import { useState } from "react";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx } from "@/components/ui";
import { api } from "@/lib/api";
import { cols, FIELDS, type FieldKey, type ImportPreview, type ImportResult, type Mapping, type Vendor, type VendorSheet } from "@/lib/master";

/**
 * Step 2 of an import: pick the sheet and header row, map columns, choose replace/merge, import.
 * A file either updates one of the vendor's sheets (initial.target) or becomes a new sheet (named here).
 * `queue` = "File 2 of 3" when several files were chosen at once.
 */
export function ImportWizard({
  initial,
  queue,
  onDone,
  onCancel,
}: {
  initial: ImportPreview;
  queue?: string;
  onDone: (r: ImportResult, v: Vendor, sheet: VendorSheet) => void;
  onCancel: () => void;
}) {
  const [p, setP] = useState(initial);
  const [mapping, setMapping] = useState<Mapping>(initial.mapping);
  const [mode, setMode] = useState<"replace" | "merge">("replace");
  const [name, setName] = useState(initial.fileName.replace(/\.[a-z0-9]+$/i, ""));
  const [busy, setBusy] = useState<string | null>(null);
  const [explanation, setExplanation] = useState("");

  async function reload(opts: { sheet?: string; headerRow?: number }) {
    setBusy("reload");
    try {
      const q = new URLSearchParams({ sheet: opts.sheet ?? p.sheet, ...(opts.headerRow !== undefined ? { headerRow: String(opts.headerRow) } : {}) });
      const next = await api<ImportPreview>(`/master/imports/${p.fileId}?${q}`);
      setP(next);
      setMapping(next.mapping);
      setExplanation("");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function askClaude() {
    setBusy("claude");
    try {
      const r = await api<{ mapping: Mapping; explanation: string; costUsd: number }>(`/master/imports/${p.fileId}/suggest`, {
        body: { sheet: p.sheet, headerRow: p.headerRow },
      });
      setMapping(r.mapping);
      setExplanation(r.explanation);
      toast.success(`Claude mapped the columns ($${r.costUsd.toFixed(3)})`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    setBusy("apply");
    try {
      const r = await api<{ result: ImportResult; vendor: Vendor; sheet: VendorSheet }>(`/master/imports/${p.fileId}/apply`, {
        body: { sheet: p.sheet, headerRow: p.headerRow, mapping, mode, ...(p.target ? {} : { name: name.trim() || undefined }) },
      });
      onDone(r.result, r.vendor, r.sheet);
    } catch (e: any) {
      toast.error(e.message);
      setBusy(null);
    }
  }

  const set = (f: FieldKey, multi: boolean, value: string) =>
    setMapping((m) => {
      const n = { ...m };
      if (value === "") delete n[f];
      else if (multi) n[f] = [...new Set([...cols(m[f]), Number(value)])];
      else n[f] = Number(value);
      return n;
    });
  const removeCol = (f: FieldKey, col: number) =>
    setMapping((m) => {
      const left = cols(m[f]).filter((c) => c !== col);
      const n = { ...m };
      if (left.length) n[f] = left;
      else delete n[f];
      return n;
    });
  const usedBy = (col: number) => FIELDS.find((f) => cols(mapping[f.key]).includes(col))?.label;
  const dataRows = p.rows.slice(p.headerRow + 1).filter((r) => r.some(Boolean)).slice(0, 6);
  const mappedFields = FIELDS.filter((f) => cols(mapping[f.key]).length);

  return (
    <Card
      title={`${queue ? `${queue}: ` : ""}Map the columns of ${p.fileName}`}
      actions={
        <Button size="sm" variant="ghost" onClick={onCancel}>
          <X className="h-4 w-4" /> {queue ? "Skip this file" : "Cancel"}
        </Button>
      }
    >
      <div className="space-y-6">
        {p.target ? (
          <Alert kind="info">
            This file updates the sheet <b>{p.target.name}</b>. The vendor&apos;s other sheets are not changed.
          </Alert>
        ) : (
          <div className="max-w-md">
            <label className="label">New sheet name</label>
            <input className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Warehouse 2, Headlights" />
            <p className="mt-0.5 text-xs text-slate-400">This file becomes a new sheet of this vendor. Its other sheets are not changed.</p>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-4">
          {p.sheets.length > 1 && (
            <div>
              <label className="label">Sheet</label>
              <select className="input" value={p.sheet} onChange={(e) => reload({ sheet: e.target.value })} disabled={!!busy}>
                {p.sheets.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
          )}
          <div className="text-sm text-slate-600">
            {p.dataRowCount.toLocaleString()} rows below the header ·{" "}
            {p.mappingFrom === "saved" ? (
              <Badge color="green">using the saved mapping{p.mappingSheet && p.mappingSheet !== p.target?.name ? ` of “${p.mappingSheet}”` : ""}</Badge>
            ) : (
              <Badge>guessed from the column names</Badge>
            )}
          </div>
          <Button size="sm" variant="secondary" className="ml-auto" loading={busy === "claude"} disabled={!!busy && busy !== "claude"} onClick={askClaude}>
            <Sparkles className="h-3.5 w-3.5" /> Let Claude map the columns
          </Button>
        </div>
        {explanation && <Alert kind="info">{explanation}</Alert>}

        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            The file&apos;s first rows. The highlighted row holds the column names; click another row&apos;s number if it&apos;s wrong.
          </div>
          <div className="max-h-72 overflow-auto rounded-md border border-slate-200">
            <table className="min-w-full text-xs">
              <tbody>
                {p.rows.slice(0, 15).map((r, i) => (
                  <tr key={i} className={cx(i === p.headerRow ? "bg-brand-50 font-semibold text-brand-900" : i < p.headerRow ? "text-slate-300" : "")}>
                    <td className="sticky left-0 border-r border-slate-200 bg-white px-2 py-1 text-right">
                      <button className="text-slate-400 hover:text-brand-700" disabled={!!busy} onClick={() => reload({ headerRow: i })} title="Use this row as the column names">
                        {i + 1}
                      </button>
                    </td>
                    {p.headers.map((_, c) => (
                      <td key={c} className="whitespace-nowrap px-2 py-1">
                        {(r[c] ?? "").slice(0, 40)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2 xl:grid-cols-3">
          {FIELDS.map((f) => {
            const chosen = cols(mapping[f.key]);
            return (
              <div key={f.key}>
                <label className="label">
                  {f.label} {f.key === "partNumber" && <span className="text-rose-600">*</span>}
                </label>
                {f.multi ? (
                  <>
                    <div className="mb-1 flex flex-wrap gap-1">
                      {chosen.map((c) => (
                        <span key={c} className="inline-flex items-center gap-1 rounded bg-brand-50 px-2 py-0.5 text-xs text-brand-800">
                          {p.headers[c]}
                          <button onClick={() => removeCol(f.key, c)} aria-label="Remove">
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <select className="input" value="" onChange={(e) => set(f.key, true, e.target.value)}>
                      <option value="">{chosen.length ? "Add another column…" : "Not in this file"}</option>
                      {p.headers.map((h, c) =>
                        chosen.includes(c) ? null : (
                          <option key={c} value={c}>
                            {h}
                            {usedBy(c) ? ` (used for ${usedBy(c)})` : ""}
                          </option>
                        ),
                      )}
                    </select>
                  </>
                ) : (
                  <select className="input" value={chosen[0] ?? ""} onChange={(e) => set(f.key, false, e.target.value)}>
                    <option value="">Not in this file</option>
                    {p.headers.map((h, c) => (
                      <option key={c} value={c}>
                        {h}
                        {usedBy(c) && usedBy(c) !== f.label ? ` (used for ${usedBy(c)})` : ""}
                      </option>
                    ))}
                  </select>
                )}
                {f.hint && <p className="mt-0.5 text-xs text-slate-400">{f.hint}</p>}
              </div>
            );
          })}
        </div>

        {mappedFields.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">How the first rows will be read</div>
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-left text-slate-500">
                  <tr>
                    {mappedFields.map((f) => (
                      <th key={f.key} className="px-2 py-1">
                        {f.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dataRows.map((r, i) => (
                    <tr key={i}>
                      {mappedFields.map((f) => (
                        <td key={f.key} className="max-w-[16rem] truncate px-2 py-1">
                          {cols(mapping[f.key]).map((c) => r[c]).filter(Boolean).join(" · ")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">This file is…</div>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" className="mt-1" checked={mode === "replace"} onChange={() => setMode("replace")} />
            <span>
              <b>{p.target ? "This sheet's full list." : "A full list."}</b> Parts of {p.target ? "this sheet" : "the new sheet"} that aren&apos;t in the file are removed.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" className="mt-1" checked={mode === "merge"} onChange={() => setMode("merge")} />
            <span>
              <b>An update.</b> Add and update these parts, keep the sheet&apos;s other parts.
            </span>
          </label>
        </div>

        <div className="flex items-center gap-3 border-t border-slate-100 pt-4">
          <Button onClick={apply} loading={busy === "apply"} disabled={mapping.partNumber === undefined || (!!busy && busy !== "apply")}>
            Import {p.dataRowCount.toLocaleString()} rows
          </Button>
          {mapping.partNumber === undefined && <span className="text-sm text-rose-600">Choose the part number column first.</span>}
          <span className="text-xs text-slate-500">The mapping is saved, so this vendor&apos;s next file with the same columns maps itself.</span>
        </div>
      </div>
    </Card>
  );
}
