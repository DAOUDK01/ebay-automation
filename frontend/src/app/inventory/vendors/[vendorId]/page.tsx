"use client";
import { ArrowLeft, FileSpreadsheet, Link2, Pencil, RefreshCw, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { ImportWizard } from "@/components/master/ImportWizard";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Pagination, Spinner } from "@/components/ui";
import { api, dateTime, fetcher, money, timeAgo } from "@/lib/api";
import { qtyText, uploadFile, type ImportPreview, type ImportResult, type Vendor, type VendorItem, type VendorSheet } from "@/lib/master";

const n = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

const REFRESH = [
  { h: 0, label: "Only when I click Refresh" },
  { h: 6, label: "Every 6 hours" },
  { h: 12, label: "Every 12 hours" },
  { h: 24, label: "Every day" },
  { h: 168, label: "Every week" },
];

/** files chosen together are mapped one after another */
interface Queue {
  files: File[];
  index: number;
  /** the sheet they update (one file only), or undefined = each becomes a new sheet */
  sheetId?: string;
}

export default function VendorPage() {
  const { vendorId } = useParams<{ vendorId: string }>();
  const router = useRouter();
  const { data, error, mutate } = useSWR<{ vendor: Vendor }>(`/master/vendors/${vendorId}`, fetcher);
  const v = data?.vendor;
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [results, setResults] = useState<{ sheet: string; r: ImportResult }[]>([]);
  const [itemsKey, setItemsKey] = useState(0);
  const [sheetFilter, setSheetFilter] = useState("");

  if (error) return <Alert>{error.message}</Alert>;
  if (!v)
    return (
      <div className="flex justify-center py-16 text-slate-400">
        <Spinner />
      </div>
    );
  const sheets = v.sheets ?? [];

  async function remove() {
    if (!(await confirmDialog(`Delete ${v!.name}, its ${sheets.length} sheets and ${v!.itemCount.toLocaleString()} parts?\n\nThis can't be undone.`, { danger: true, confirmLabel: "Delete vendor" }))) return;
    try {
      await api(`/master/vendors/${vendorId}`, { method: "DELETE" });
      toast.success("Vendor deleted");
      router.replace("/inventory/vendors");
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const refreshVendor = (nv?: Vendor) => {
    if (nv) mutate({ vendor: nv }, { revalidate: false });
    else mutate();
    setItemsKey((k) => k + 1);
  };

  /** upload queue[index] and show its mapping step; past the end = done */
  async function openFile(q: Queue) {
    if (q.index >= q.files.length) {
      setQueue(null);
      setPreview(null);
      return;
    }
    setQueue(q);
    setPreview(null);
    setLoadingFile(true);
    try {
      setPreview(await uploadFile<ImportPreview>(`/master/vendors/${vendorId}/upload`, q.files[q.index], q.sheetId ? { sheetId: q.sheetId } : {}));
    } catch (e: any) {
      toast.error(`${q.files[q.index].name}: ${e.message}`);
      void openFile({ ...q, index: q.index + 1 });
    } finally {
      setLoadingFile(false);
    }
  }

  const startFiles = (files: File[], sheetId?: string) => {
    if (!files.length) return;
    setResults([]);
    void openFile({ files, index: 0, sheetId });
  };

  const next = () => (queue ? void openFile({ ...queue, index: queue.index + 1 }) : setPreview(null));

  const done = (r: ImportResult, nv: Vendor, sheet: VendorSheet) => {
    setResults((x) => [...x, { sheet: sheet.name, r }]);
    refreshVendor(nv);
    toast.success(`${sheet.name}: ${n(r.items, "part")} imported`);
    next();
  };

  const queueLabel = queue && queue.files.length > 1 ? `File ${queue.index + 1} of ${queue.files.length}` : undefined;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <Link href="/inventory/vendors" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft className="h-4 w-4" /> Vendors
        </Link>
        <Button size="sm" variant="ghost" onClick={remove}>
          <Trash2 className="h-4 w-4" /> Delete vendor
        </Button>
      </div>

      <VendorInfo vendor={v} onSaved={(nv) => mutate({ vendor: nv }, { revalidate: false })} />

      {preview ? (
        <ImportWizard key={preview.fileId} initial={preview} queue={queueLabel} onDone={done} onCancel={next} />
      ) : loadingFile ? (
        <Card title={queueLabel ? `${queueLabel}: reading the file…` : "Reading the file…"}>
          <Spinner />
        </Card>
      ) : (
        <SheetsCard
          vendor={v}
          sheets={sheets}
          onFiles={startFiles}
          onPreview={(p) => {
            setResults([]);
            setQueue(null);
            setPreview(p);
          }}
          onChanged={refreshVendor}
          onRefreshed={(name, r, nv) => {
            setResults([{ sheet: name, r }]);
            refreshVendor(nv);
          }}
          onShowParts={(id) => setSheetFilter(id)}
        />
      )}

      {results.map(({ sheet, r }, i) => (
        <Alert key={i} kind={r.skipped ? "warning" : "success"}>
          <b>{sheet}:</b> read {n(r.rows, "row")}, {n(r.items, "part")} imported
          {r.removed ? `, ${n(r.removed, "old part")} of this sheet removed` : ""}.
          {r.skipped > 0 && ` ${n(r.skipped, "row")} had no part number and ${r.skipped === 1 ? "was" : "were"} skipped (e.g. line ${r.skippedSamples.join(", ")}).`}
        </Alert>
      ))}

      <ItemsCard version={itemsKey} vendorId={vendorId} total={v.itemCount} sheets={sheets} sheetId={sheetFilter} onSheet={setSheetFilter} />
    </div>
  );
}

function VendorInfo({ vendor, onSaved }: { vendor: Vendor; onSaved: (v: Vendor) => void }) {
  const [f, setF] = useState({
    name: vendor.name,
    contact: vendor.contact,
    notes: vendor.notes,
    lead: vendor.leadTimeDays?.toString() ?? "",
    cond: vendor.defaultCondition,
    noQty: vendor.noQuantityMeans ?? "in_stock",
  });
  const [saving, setSaving] = useState(false);
  const dirty =
    f.name !== vendor.name ||
    f.contact !== vendor.contact ||
    f.notes !== vendor.notes ||
    f.lead !== (vendor.leadTimeDays?.toString() ?? "") ||
    f.cond !== vendor.defaultCondition ||
    f.noQty !== (vendor.noQuantityMeans ?? "in_stock");
  async function save() {
    setSaving(true);
    try {
      const { vendor: nv } = await api<{ vendor: Vendor }>(`/master/vendors/${vendor.id}`, {
        method: "PATCH",
        body: { name: f.name, contact: f.contact, notes: f.notes, leadTimeDays: f.lead.trim() ? Number(f.lead) : null, defaultCondition: f.cond, noQuantityMeans: f.noQty },
      });
      onSaved(nv);
      toast.success("Saved");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card
      title={vendor.name}
      actions={
        dirty && (
          <Button size="sm" loading={saving} onClick={save} disabled={!f.name.trim()}>
            Save
          </Button>
        )
      }
    >
      <div className="grid gap-4 md:grid-cols-4">
        <div>
          <label className="label">Name</label>
          <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Contact</label>
          <input className="input" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} />
        </div>
        <div>
          <label className="label">Lead time (days)</label>
          <input className="input" type="number" min={0} max={365} value={f.lead} onChange={(e) => setF({ ...f, lead: e.target.value })} />
        </div>
        <div>
          <label className="label">Condition if the sheet has none</label>
          <input className="input" placeholder="e.g. New" value={f.cond} onChange={(e) => setF({ ...f, cond: e.target.value })} />
        </div>
        <div className="md:col-span-2">
          <label className="label">Rows without a quantity</label>
          <select className="input" value={f.noQty} onChange={(e) => setF({ ...f, noQty: e.target.value as "in_stock" | "unknown" })}>
            <option value="in_stock">Count as in stock (the sheet lists what they have)</option>
            <option value="unknown">Stock unknown (don&apos;t count them as available)</option>
          </select>
          <p className="mt-0.5 text-xs text-slate-400">E.g. parts of donor cars in a yard have no quantity column but are available.</p>
        </div>
        <div className="md:col-span-2">
          <label className="label">Notes</label>
          <textarea className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </div>
      </div>
    </Card>
  );
}

function SheetsCard({
  vendor,
  sheets,
  onFiles,
  onPreview,
  onChanged,
  onRefreshed,
  onShowParts,
}: {
  vendor: Vendor;
  sheets: VendorSheet[];
  onFiles: (files: File[], sheetId?: string) => void;
  onPreview: (p: ImportPreview) => void;
  onChanged: (v?: Vendor) => void;
  onRefreshed: (sheet: string, r: ImportResult, v: Vendor) => void;
  onShowParts: (sheetId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadLink() {
    setBusy(true);
    try {
      onPreview(await api<ImportPreview>(`/master/vendors/${vendor.id}/link`, { body: { url: url.trim() } }));
      setUrl("");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={`Stock sheets / suppliers (${sheets.length})`}>
      {sheets.length > 0 ? (
        <div className="-mx-5 mb-6 divide-y divide-slate-100 border-y border-slate-100">
          {sheets.map((s) => (
            <SheetRow key={s.id} sheet={s} onFiles={onFiles} onChanged={onChanged} onRefreshed={onRefreshed} onShowParts={onShowParts} />
          ))}
        </div>
      ) : (
        <p className="mb-4 text-sm text-slate-500">
          No sheets yet. Add this vendor&apos;s stock lists below: one file or link per sheet. For a group of suppliers (e.g. dropshipping), add one sheet per
          supplier and name it after them: matches then show which supplier has the part.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <div className="mb-2 text-sm font-medium text-slate-800">Add sheets from files</div>
          <p className="mb-3 text-sm text-slate-500">
            CSV or Excel (.xlsx), up to 40 MB each. Choose several at once: each becomes its own sheet, and you match the columns one file at a
            time.
          </p>
          <input
            ref={input}
            type="file"
            multiple
            accept=".csv,.tsv,.txt,.xlsx"
            className="hidden"
            onChange={(e) => {
              onFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <Button onClick={() => input.current?.click()} disabled={busy}>
            <Upload className="h-4 w-4" /> Choose files
          </Button>
        </div>
        <div>
          <div className="mb-2 text-sm font-medium text-slate-800">Or add a sheet from a link</div>
          <p className="mb-3 text-sm text-slate-500">
            A Google Sheet shared as &quot;Anyone with the link&quot;, or an https link to a CSV / Excel file. It can be re-imported on a schedule.
          </p>
          <div className="flex gap-2">
            <input className="input" placeholder="https://docs.google.com/spreadsheets/d/…" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button variant="secondary" onClick={loadLink} loading={busy} disabled={busy || !/^https:\/\//i.test(url.trim())}>
              <Link2 className="h-4 w-4" /> Load
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

function SheetRow({
  sheet,
  onFiles,
  onChanged,
  onRefreshed,
  onShowParts,
}: {
  sheet: VendorSheet;
  onFiles: (files: File[], sheetId?: string) => void;
  onChanged: (v?: Vendor) => void;
  onRefreshed: (sheet: string, r: ImportResult, v: Vendor) => void;
  onShowParts: (sheetId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(sheet.name);
  const [lead, setLead] = useState(sheet.leadTimeDays?.toString() ?? "");
  const [contact, setContact] = useState(sheet.contact ?? "");
  const supplierDirty = lead !== (sheet.leadTimeDays?.toString() ?? "") || contact !== (sheet.contact ?? "");
  const li = sheet.lastImport;

  async function patch(body: object, ok: string) {
    try {
      await api(`/master/sheets/${sheet.id}`, { method: "PATCH", body });
      toast.success(ok);
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    }
  }
  async function refresh() {
    setBusy("refresh");
    try {
      const r = await api<{ result: ImportResult; vendor: Vendor }>(`/master/sheets/${sheet.id}/refresh`, { body: {} });
      onRefreshed(sheet.name, r.result, r.vendor);
    } catch (e: any) {
      toast.error(e.message);
      onChanged();
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    if (!(await confirmDialog(`Delete the sheet "${sheet.name}" and its ${sheet.itemCount.toLocaleString()} parts?\n\nThe vendor's other sheets are kept.`, { danger: true, confirmLabel: "Delete sheet" })))
      return;
    try {
      await api(`/master/sheets/${sheet.id}`, { method: "DELETE" });
      toast.success("Sheet deleted");
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-3 px-5 py-3">
      <div className="min-w-[14rem] flex-1">
        {renaming ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setRenaming(false);
              if (name.trim() && name.trim() !== sheet.name) void patch({ name: name.trim() }, "Renamed");
            }}
          >
            <input className="input" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            <Button size="sm" type="submit">
              Save
            </Button>
          </form>
        ) : (
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-slate-400" />
            <span className="font-medium text-slate-800">{sheet.name}</span>
            <button className="text-slate-400 hover:text-slate-700" onClick={() => setRenaming(true)} aria-label="Rename sheet" title="Rename">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className="mt-1 text-xs text-slate-500">
          <button className="font-semibold text-brand-700 hover:underline" onClick={() => onShowParts(sheet.id)}>
            {n(sheet.itemCount, "part")}
          </button>
          {li?.at ? ` · imported ${timeAgo(li.at)} from ${li.fileName}${li.skipped ? ` (${li.skipped.toLocaleString()} rows without a part number skipped)` : ""}` : " · not imported yet"}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Supplier lead time</span>
          <input
            className="input w-20 py-1 text-xs"
            type="number"
            min={0}
            max={365}
            placeholder="vendor's"
            value={lead}
            onChange={(e) => setLead(e.target.value)}
          />
          <span className="text-slate-500">days · contact</span>
          <input className="input w-56 py-1 text-xs" placeholder="phone, email, rep" maxLength={300} value={contact} onChange={(e) => setContact(e.target.value)} />
          {supplierDirty && (
            <Button size="sm" onClick={() => patch({ leadTimeDays: lead.trim() ? Number(lead) : null, contact }, "Supplier details saved")}>
              Save
            </Button>
          )}
        </div>
        {sheet.feed.url && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge>link</Badge>
            <span className="max-w-xs truncate text-xs text-slate-500" title={sheet.feed.url}>
              {sheet.feed.url}
            </span>
            <select
              className="input w-auto py-1 text-xs"
              value={sheet.feed.refreshHours}
              disabled={!sheet.hasMapping}
              onChange={(e) => {
                const h = Number(e.target.value);
                void patch({ feed: { url: sheet.feed.url, refreshHours: h } }, h ? "This sheet will be re-imported automatically" : "Automatic import off");
              }}
            >
              {REFRESH.map((r) => (
                <option key={r.h} value={r.h}>
                  {r.label}
                </option>
              ))}
            </select>
            <Button size="sm" variant="secondary" onClick={refresh} loading={busy === "refresh"} disabled={!!busy || !sheet.hasMapping}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh now
            </Button>
            {sheet.feed.nextAt && sheet.feed.refreshHours > 0 && <span className="text-xs text-slate-500">next: {dateTime(sheet.feed.nextAt)}</span>}
          </div>
        )}
        {sheet.unmappedQuantity && (
          <div className="mt-2">
            <Alert kind="warning">
              The column <b>&quot;{sheet.unmappedQuantity}&quot;</b> looks like stock but isn&apos;t used, so this sheet&apos;s quantities are unknown. Use{" "}
              <b>Upload new version</b> (or Refresh) and map it to &quot;Quantity / in stock&quot;.
            </Alert>
          </div>
        )}
        {sheet.feed.lastError && (
          <div className="mt-2">
            <Alert>Last automatic import failed: {sheet.feed.lastError}</Alert>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <input
          ref={input}
          type="file"
          accept=".csv,.tsv,.txt,.xlsx"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFiles([f], sheet.id);
            e.target.value = "";
          }}
        />
        <Button size="sm" variant="secondary" onClick={() => input.current?.click()} disabled={!!busy}>
          <Upload className="h-3.5 w-3.5" /> Upload new version
        </Button>
        <Button size="sm" variant="ghost" onClick={remove} disabled={!!busy} aria-label="Delete sheet">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function ItemsCard({
  version,
  vendorId,
  total,
  sheets,
  sheetId,
  onSheet,
}: {
  /** bumped after every import/delete: part of the request, so the list never shows a cached copy from before */
  version: number;
  vendorId: string;
  total: number;
  sheets: VendorSheet[];
  sheetId: string;
  onSheet: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [show, setShow] = useState("");
  const [page, setPage] = useState(1);
  const known = sheets.some((s) => s.id === sheetId) ? sheetId : "";
  const { data } = useSWR<{ items: VendorItem[]; total: number; page: number; pageSize: number }>(
    `/master/vendors/${vendorId}/items?q=${encodeURIComponent(search)}&show=${show}&page=${page}${known ? `&sheetId=${known}` : ""}&v=${version}`,
    fetcher,
    { keepPreviousData: true },
  );
  const sheetName = (id: string | null | undefined) => sheets.find((s) => s.id === id)?.name ?? "";
  return (
    <Card title={known ? `Parts of ${sheetName(known)}${data ? ` (${data.total.toLocaleString()})` : ""}` : `Parts (${total.toLocaleString()})`}>
      <form
        className="mb-4 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(q);
          setPage(1);
        }}
      >
        <input className="input max-w-sm" placeholder="Part number, description or fitment" value={q} onChange={(e) => setQ(e.target.value)} />
        {sheets.length > 1 && (
          <select className="input w-auto" value={known} onChange={(e) => (onSheet(e.target.value), setPage(1))}>
            <option value="">All sheets / suppliers</option>
            {sheets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <select className="input w-auto" value={show} onChange={(e) => (setShow(e.target.value), setPage(1))}>
          <option value="">All parts</option>
          <option value="in_stock">In stock</option>
        </select>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {!data ? (
        <Spinner />
      ) : !data.items.length ? (
        <Empty title={total ? "No parts match" : "No parts yet"}>{total ? "Try another search." : "Add this vendor's stock sheets above."}</Empty>
      ) : (
        <>
          <div className="-mx-5 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2">Part number</th>
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2">Condition</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2 text-right">Cost</th>
                  <th className="px-3 py-2 text-right">Price</th>
                  <th className="px-3 py-2">Fitment</th>
                  {sheets.length > 1 && <th className="px-3 py-2">Supplier / sheet</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((i) => (
                  <tr key={i.id}>
                    <td className="px-5 py-2 align-top">
                      <Link href={`/inventory?q=${encodeURIComponent(i.partNumber)}`} className="font-medium text-brand-700 hover:underline">
                        {i.partNumber}
                      </Link>
                      {i.altPartNumbers.length > 0 && <div className="text-xs text-slate-400">{i.altPartNumbers.join(", ")}</div>}
                    </td>
                    <td className="max-w-sm px-3 py-2 align-top">
                      {i.title || "—"}
                      <div className="text-xs text-slate-500">{[i.brand, i.location, i.vendorSku && `SKU ${i.vendorSku}`].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td className="px-3 py-2 align-top">{i.condition || "—"}</td>
                    <td className="px-3 py-2 text-right align-top font-semibold">{qtyText(i.quantity, i.inStock)}</td>
                    <td className="px-3 py-2 text-right align-top">{i.cost === null ? "—" : money(i.cost)}</td>
                    <td className="px-3 py-2 text-right align-top">{i.price === null ? "—" : money(i.price)}</td>
                    <td className="max-w-xs px-3 py-2 align-top text-xs text-slate-600">{i.fitment ? i.fitment.slice(0, 140) : "—"}</td>
                    {sheets.length > 1 && <td className="px-3 py-2 align-top text-xs text-slate-500">{sheetName(i.sheetId)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </>
      )}
    </Card>
  );
}
