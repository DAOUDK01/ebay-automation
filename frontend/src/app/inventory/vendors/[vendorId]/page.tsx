"use client";
import {
  ArrowLeft, ChevronLeft, ChevronRight, Clock, FileSpreadsheet, History, Link2, Package, Pencil, RefreshCw, Search, Settings2, Trash2, Truck, Upload, X,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { ImportWizard } from "@/components/master/ImportWizard";
import { CallButton } from "@/components/phone/CallButton";
import { CallList } from "@/components/phone/CallList";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Loading, SkeletonTable, Table, cx } from "@/components/ui";
import { api, dateTime, fetcher, money, timeAgo } from "@/lib/api";
import { phonesIn, type CallRecord } from "@/lib/calls";
import { qtyText, uploadFile, type ImportPreview, type ImportResult, type Vendor, type VendorItem, type VendorSheet } from "@/lib/master";

const n = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

const REFRESH = [
  { h: 0, label: "Only when I click Refresh" },
  { h: 6, label: "Every 6 hours" },
  { h: 12, label: "Every 12 hours" },
  { h: 24, label: "Every day" },
  { h: 168, label: "Every week" },
];
const PAGE_SIZES = [10, 25, 50, 100, 250, 500];

/** files chosen together are mapped one after another */
interface Queue {
  files: File[];
  index: number;
  /** the sheet they update (one file only), or undefined = each becomes a new sheet */
  sheetId?: string;
}

/** a panel sliding in from the right (Escape or the backdrop closes it) */
function Drawer({ title, icon: Icon, onClose, children }: { title: string; icon: any; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button className="absolute inset-0 bg-slate-900/30" aria-label="Close" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Icon className="h-5 w-5 text-brand-600" /> {title}
          </h2>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </header>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </aside>
    </div>
  );
}

/** calls with this vendor and its suppliers, newest first */
function VendorCalls({ vendorId }: { vendorId: string }) {
  const { data } = useSWR<{ calls: CallRecord[]; total: number }>(`/calls?vendorId=${vendorId}`, fetcher);
  if (!data?.total) return null;
  return (
    <Card title={`Calls (${data.total})`} bodyClassName="p-0">
      <div className="max-h-80 overflow-y-auto">
        <CallList calls={data.calls} />
      </div>
    </Card>
  );
}

export default function VendorPage() {
  const { vendorId } = useParams<{ vendorId: string }>();
  const router = useRouter();
  const { data, error, mutate } = useSWR<{ vendor: Vendor }>(`/master/vendors/${vendorId}`, fetcher);
  const v = data?.vendor;
  const [panel, setPanel] = useState<"" | "history" | "edit">("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [results, setResults] = useState<{ sheet: string; r: ImportResult }[]>([]);
  const [itemsKey, setItemsKey] = useState(0);
  const [sheetFilter, setSheetFilter] = useState("");
  const addFiles = useRef<HTMLInputElement>(null);

  if (error) return <Alert>{error.message}</Alert>;
  if (!v) return <Loading label="Loading vendor…" />;
  const sheets = v.sheets ?? [];
  const lastImport = sheets.map((s) => s.lastImport).filter((x) => x?.at).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
  const failing = sheets.filter((s) => s.feed.lastError).length;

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
    setPanel("");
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link href="/inventory/vendors" className="mb-1 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
            <ArrowLeft className="h-4 w-4" /> Vendors
          </Link>
          <h2 className="flex items-center gap-2 text-xl font-semibold text-slate-900">
            <Truck className="h-5 w-5 text-brand-600" /> {v.name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
            <span className="inline-flex items-center gap-1">
              <Package className="h-4 w-4" /> {n(v.itemCount, "part")}
            </span>
            <span className="inline-flex items-center gap-1">
              <FileSpreadsheet className="h-4 w-4" /> {n(sheets.length, sheets.length === 1 ? "sheet" : "sheet")}
            </span>
            {v.leadTimeDays !== null && (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-4 w-4" /> {v.leadTimeDays} day lead time
              </span>
            )}
            {lastImport?.at && <span>updated {timeAgo(lastImport.at)}</span>}
            {v.contact && <span>{v.contact}</span>}
            {phonesIn(v.contact).map((phone) => (
              <CallButton key={phone} number={phone} name={`${v.name}, ${phone}`} />
            ))}
            {failing > 0 && <Badge color="red">{failing} link{failing === 1 ? "" : "s"} failing</Badge>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={addFiles}
            type="file"
            multiple
            accept=".csv,.tsv,.txt,.xlsx"
            className="hidden"
            onChange={(e) => {
              startFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <Button onClick={() => addFiles.current?.click()}>
            <Upload className="h-4 w-4" /> Add stock files
          </Button>
          <Button variant="secondary" onClick={() => setPanel("history")}>
            <History className="h-4 w-4" /> History &amp; sheets
          </Button>
          <Button variant="secondary" onClick={() => setPanel("edit")}>
            <Settings2 className="h-4 w-4" /> Edit
          </Button>
        </div>
      </div>

      {preview ? (
        <ImportWizard key={preview.fileId} initial={preview} queue={queueLabel} onDone={done} onCancel={next} />
      ) : (
        loadingFile && (
          <Card title={queueLabel ? `${queueLabel}: reading the file…` : "Reading the file…"}>
            <Loading label="Reading the file…" className="py-6" />
          </Card>
        )
      )}

      {results.map(({ sheet, r }, i) => (
        <Alert key={i} kind={r.skipped ? "warning" : "success"}>
          <b>{sheet}:</b> read {n(r.rows, "row")}, {n(r.items, "part")} imported
          {r.removed ? `, ${n(r.removed, "old part")} of this sheet removed` : ""}.
          {r.skipped > 0 && ` ${n(r.skipped, "row")} had no part number and ${r.skipped === 1 ? "was" : "were"} skipped (e.g. line ${r.skippedSamples.join(", ")}).`}
        </Alert>
      ))}

      {!sheets.length && !preview && !loadingFile ? (
        <Empty icon={FileSpreadsheet} title="No stock yet" action={<Button onClick={() => addFiles.current?.click()}>Add stock files</Button>}>
          Upload this vendor&apos;s stock lists (CSV or Excel), or add a Google Sheet link under History &amp; sheets. For a group of suppliers, add one file per supplier.
        </Empty>
      ) : (
        <StockCard version={itemsKey} vendor={v} sheets={sheets} sheetId={sheetFilter} onSheet={setSheetFilter} />
      )}

      <VendorCalls vendorId={vendorId} />

      {panel === "history" && (
        <Drawer title="History & sheets" icon={History} onClose={() => setPanel("")}>
          <SheetsPanel
            vendor={v}
            sheets={sheets}
            onFiles={startFiles}
            onPreview={(p) => {
              setPanel("");
              setResults([]);
              setQueue(null);
              setPreview(p);
            }}
            onChanged={refreshVendor}
            onRefreshed={(name, r, nv) => {
              setResults([{ sheet: name, r }]);
              refreshVendor(nv);
            }}
            onShowParts={(id) => {
              setSheetFilter(id);
              setPanel("");
            }}
          />
        </Drawer>
      )}
      {panel === "edit" && (
        <Drawer title={`Edit ${v.name}`} icon={Pencil} onClose={() => setPanel("")}>
          <VendorInfo
            vendor={v}
            onSaved={(nv) => {
              mutate({ vendor: nv }, { revalidate: false });
              setPanel("");
            }}
            onDeleted={() => router.replace("/inventory/vendors")}
          />
        </Drawer>
      )}
    </div>
  );
}

function VendorInfo({ vendor, onSaved, onDeleted }: { vendor: Vendor; onSaved: (v: Vendor) => void; onDeleted: () => void }) {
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
      toast.success("Saved");
      onSaved(nv);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }
  async function remove() {
    const sheets = vendor.sheets?.length ?? 0;
    if (!(await confirmDialog(`Delete ${vendor.name}, its ${n(sheets, "sheet")} and ${n(vendor.itemCount, "part")}?\n\nThis can't be undone.`, { danger: true, confirmLabel: "Delete vendor" }))) return;
    try {
      await api(`/master/vendors/${vendor.id}`, { method: "DELETE" });
      toast.success("Vendor deleted");
      onDeleted();
    } catch (e: any) {
      toast.error(e.message);
    }
  }
  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">Name</label>
          <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Contact</label>
          <input className="input" placeholder="Phone, email, rep" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} />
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
          <textarea className="input" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button loading={saving} onClick={save} disabled={!dirty || !f.name.trim()}>
          Save changes
        </Button>
      </div>
      <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-4">
        <div className="text-sm font-medium text-rose-800">Delete vendor</div>
        <p className="mt-1 text-sm text-rose-700">Removes the vendor, all its sheets and parts. This can&apos;t be undone.</p>
        <Button className="mt-3" variant="danger" size="sm" onClick={remove}>
          <Trash2 className="h-4 w-4" /> Delete {vendor.name}
        </Button>
      </div>
    </div>
  );
}

function SheetsPanel({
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
  const [q, setQ] = useState("");
  const shown = sheets
    .filter((s) => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => String(b.lastImport?.at ?? "").localeCompare(String(a.lastImport?.at ?? "")));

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
    <div className="space-y-6">
      <div className="grid gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2">
        <div>
          <div className="mb-1 text-sm font-medium text-slate-800">Add sheets from files</div>
          <p className="mb-2 text-xs text-slate-500">CSV or Excel, up to 40 MB each. Several at once: each becomes its own sheet (one per supplier).</p>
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
          <Button size="sm" onClick={() => input.current?.click()} disabled={busy}>
            <Upload className="h-3.5 w-3.5" /> Choose files
          </Button>
        </div>
        <div>
          <div className="mb-1 text-sm font-medium text-slate-800">Or from a link</div>
          <p className="mb-2 text-xs text-slate-500">A Google Sheet shared as &quot;Anyone with the link&quot;, or an https CSV / Excel link.</p>
          <div className="flex gap-2">
            <input className="input py-1.5 text-sm" placeholder="https://docs.google.com/spreadsheets/d/…" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button size="sm" variant="secondary" onClick={loadLink} loading={busy} disabled={busy || !/^https:\/\//i.test(url.trim())}>
              <Link2 className="h-3.5 w-3.5" /> Load
            </Button>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-slate-800">
            {n(sheets.length, "sheet")} · newest import first
          </div>
          {sheets.length > 8 && <input className="input w-56 py-1.5 text-sm" placeholder="Find a sheet / supplier" value={q} onChange={(e) => setQ(e.target.value)} />}
        </div>
        {!shown.length ? (
          <Empty title={sheets.length ? "No sheet matches" : "No sheets yet"} />
        ) : (
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {shown.map((s) => (
              <SheetRow key={s.id} sheet={s} onFiles={onFiles} onChanged={onChanged} onRefreshed={onRefreshed} onShowParts={onShowParts} />
            ))}
          </div>
        )}
      </div>
    </div>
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
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(sheet.name);
  const [lead, setLead] = useState(sheet.leadTimeDays?.toString() ?? "");
  const [contact, setContact] = useState(sheet.contact ?? "");
  const dirty = name.trim() !== sheet.name || lead !== (sheet.leadTimeDays?.toString() ?? "") || contact !== (sheet.contact ?? "");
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
    if (!(await confirmDialog(`Delete the sheet "${sheet.name}" and its ${n(sheet.itemCount, "part")}?\n\nThe vendor's other sheets are kept.`, { danger: true, confirmLabel: "Delete sheet" })))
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
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-[12rem] flex-1">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="font-medium text-slate-800">{sheet.name}</span>
            {sheet.feed.url && <Badge>link</Badge>}
            {sheet.feed.lastError && <Badge color="red">failing</Badge>}
            {sheet.unmappedQuantity && <Badge color="yellow">stock column not mapped</Badge>}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            <button className="font-semibold text-brand-700 hover:underline" onClick={() => onShowParts(sheet.id)}>
              {n(sheet.itemCount, "part")}
            </button>
            {li?.at
              ? ` · ${li.mode === "merge" ? "updated" : "imported"} ${dateTime(li.at)} from ${li.fileName} (${n(li.rows, "row")}${li.removed ? `, ${li.removed.toLocaleString()} removed` : ""}${li.skipped ? `, ${li.skipped.toLocaleString()} skipped` : ""})`
              : " · not imported yet"}
            {sheet.leadTimeDays !== null && ` · ${sheet.leadTimeDays} day lead time`}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {phonesIn(sheet.contact ?? "").map((phone) => (
            <CallButton key={phone} number={phone} name={`${sheet.name}, ${phone}`} />
          ))}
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
            <Upload className="h-3.5 w-3.5" /> New version
          </Button>
          {sheet.feed.url && (
            <Button size="sm" variant="secondary" onClick={refresh} loading={busy === "refresh"} disabled={!!busy || !sheet.hasMapping} title="Download the link again">
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-label="Sheet settings" title="Settings">
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" onClick={remove} disabled={!!busy} aria-label="Delete sheet" title="Delete sheet">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {sheet.unmappedQuantity && (
        <p className="mt-2 text-xs text-amber-800">
          The column &quot;{sheet.unmappedQuantity}&quot; looks like stock but isn&apos;t used. Upload a new version and map it to &quot;Quantity / in stock&quot;.
        </p>
      )}
      {sheet.feed.lastError && <p className="mt-2 text-xs text-rose-700">Last automatic import failed: {sheet.feed.lastError}</p>}
      {open && (
        <div className="mt-3 grid gap-3 rounded-lg bg-slate-50 p-3 md:grid-cols-3">
          <div>
            <label className="label">Supplier / sheet name</label>
            <input className="input py-1.5 text-sm" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label">Supplier lead time (days)</label>
            <input className="input py-1.5 text-sm" type="number" min={0} max={365} placeholder="the vendor's" value={lead} onChange={(e) => setLead(e.target.value)} />
          </div>
          <div>
            <label className="label">Supplier contact</label>
            <input className="input py-1.5 text-sm" maxLength={300} placeholder="phone, email, rep" value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          {sheet.feed.url && (
            <div className="md:col-span-3">
              <label className="label">Link</label>
              <div className="flex flex-wrap items-center gap-2">
                <span className="max-w-md truncate text-xs text-slate-500" title={sheet.feed.url}>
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
                {sheet.feed.nextAt && sheet.feed.refreshHours > 0 && <span className="text-xs text-slate-500">next: {dateTime(sheet.feed.nextAt)}</span>}
              </div>
            </div>
          )}
          <div className="md:col-span-3">
            <Button
              size="sm"
              disabled={!dirty || !name.trim()}
              onClick={() => patch({ name: name.trim(), leadTimeDays: lead.trim() ? Number(lead) : null, contact }, "Sheet saved")}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

interface Filters {
  q: string;
  show: string;
  condition: string;
  cost: string;
  minCost: string;
  maxCost: string;
  sort: string;
}
const NO_FILTERS: Filters = { q: "", show: "", condition: "", cost: "", minCost: "", maxCost: "", sort: "part" };

function StockCard({
  version,
  vendor,
  sheets,
  sheetId,
  onSheet,
}: {
  /** bumped after every import/delete: part of the request, so the list never shows a cached copy from before */
  version: number;
  vendor: Vendor;
  sheets: VendorSheet[];
  sheetId: string;
  onSheet: (id: string) => void;
}) {
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [jump, setJump] = useState("");
  const known = sheets.some((s) => s.id === sheetId) ? sheetId : "";
  const set = (patch: Partial<Filters>) => {
    setF((x) => ({ ...x, ...patch }));
    setPage(1);
  };
  const params = new URLSearchParams({ ...f, page: String(page), pageSize: String(pageSize), v: String(version), ...(known ? { sheetId: known } : {}) });
  const { data, error, isLoading } = useSWR<{ items: VendorItem[]; total: number; page: number; pageSize: number }>(`/master/vendors/${vendor.id}/items?${params}`, fetcher, {
    keepPreviousData: true,
  });
  const { data: facets } = useSWR<{ sampled?: boolean; conditions: { value: string; label: string; count: number | null }[] }>(`/master/vendors/${vendor.id}/facets?v=${version}`, fetcher, {
    revalidateOnFocus: false,
  });
  const sheetName = (id: string | null | undefined) => sheets.find((s) => s.id === id)?.name ?? "";
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const active = JSON.stringify(f) !== JSON.stringify(NO_FILTERS) || !!known;
  const go = (p: number) => setPage(Math.min(pages, Math.max(1, p)));

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Package className="h-4 w-4 text-slate-400" />
          {known ? `Stock of ${sheetName(known)}` : "Stock"}
          {data && <span className="font-normal text-slate-500">· {n(data.total, "part")}</span>}
        </span>
      }
      bodyClassName="p-0"
    >
      <div className="space-y-3 border-b border-slate-100 px-5 py-4">
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            set({ q });
          }}
        >
          <div className="relative min-w-[16rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Part number, description or fitment (e.g. Camry 2012)" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Button type="submit">Search</Button>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          {sheets.length > 1 && (
            <select className="input w-auto max-w-[16rem] py-1.5 text-sm" value={known} onChange={(e) => (onSheet(e.target.value), setPage(1))} title="Supplier / sheet">
              <option value="">All suppliers / sheets ({sheets.length})</option>
              {[...sheets]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.itemCount.toLocaleString()})
                  </option>
                ))}
            </select>
          )}
          <select className="input w-auto py-1.5 text-sm" value={f.show} onChange={(e) => set({ show: e.target.value })} title="Stock">
            <option value="">Any stock</option>
            <option value="in_stock">In stock</option>
            <option value="out_of_stock">Out of stock</option>
            <option value="unknown">No stock info</option>
          </select>
          <select className="input w-auto py-1.5 text-sm" value={f.condition} onChange={(e) => set({ condition: e.target.value })} title="Condition">
            <option value="">Any condition</option>
            {(facets?.conditions ?? []).map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
                {c.count !== null ? ` (${c.count.toLocaleString()})` : ""}
              </option>
            ))}
          </select>
          <select className="input w-auto py-1.5 text-sm" value={f.cost} onChange={(e) => set({ cost: e.target.value })} title="Cost">
            <option value="">Cost: any</option>
            <option value="yes">Has a cost</option>
            <option value="no">No cost</option>
          </select>
          <div className="flex items-center gap-1 text-sm text-slate-500">
            <input className="input w-20 py-1.5 text-sm" inputMode="decimal" placeholder="min $" value={f.minCost} onChange={(e) => set({ minCost: e.target.value.replace(/[^\d.]/g, "") })} />
            –
            <input className="input w-20 py-1.5 text-sm" inputMode="decimal" placeholder="max $" value={f.maxCost} onChange={(e) => set({ maxCost: e.target.value.replace(/[^\d.]/g, "") })} />
          </div>
          <select className="input w-auto py-1.5 text-sm" value={f.sort} onChange={(e) => set({ sort: e.target.value })} title="Sort">
            <option value="part">Sort: part number</option>
            <option value="cost_asc">Cost: low to high</option>
            <option value="cost_desc">Cost: high to low</option>
            <option value="qty_desc">Quantity: most first</option>
            <option value="updated">Recently updated</option>
            <option value="sheet">Sheet order</option>
          </select>
          {active && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setF(NO_FILTERS);
                setQ("");
                onSheet("");
                setPage(1);
              }}
            >
              <X className="h-3.5 w-3.5" /> Clear filters
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-5">
          <Alert>{error.message}</Alert>
        </div>
      )}
      {!data && isLoading ? (
        <div className="p-5">
          <SkeletonTable rows={8} cols={6} />
        </div>
      ) : !data?.items.length ? (
        <Empty icon={Package} title={active ? "No parts match these filters" : "No parts yet"} className="m-5">
          {active ? "Try other filters." : "Add this vendor's stock files."}
        </Empty>
      ) : (
        <>
          <div className={cx(isLoading && "opacity-60 transition-opacity")}>
            <Table bare>
              <thead>
                <tr>
                  <th className="table-th">Part number</th>
                  <th className="table-th">Description</th>
                  <th className="table-th">Condition</th>
                  <th className="table-th num">Qty</th>
                  <th className="table-th num">Cost</th>
                  <th className="table-th num">Price</th>
                  <th className="table-th">Fitment</th>
                  {sheets.length > 1 && !known && <th className="table-th">Supplier / sheet</th>}
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.id}>
                    <td className="table-td">
                      <Link href={`/inventory?q=${encodeURIComponent(i.partNumber)}`} className="font-medium text-brand-700 hover:underline">
                        {i.partNumber}
                      </Link>
                      {i.altPartNumbers.length > 0 && <div className="text-xs text-slate-400">{i.altPartNumbers.slice(0, 4).join(", ")}</div>}
                    </td>
                    <td className="table-td max-w-sm">
                      {i.title || "—"}
                      {(i.brand || i.location || i.vendorSku) && (
                        <div className="text-xs text-slate-500">{[i.brand, i.location, i.vendorSku && `SKU ${i.vendorSku}`].filter(Boolean).join(" · ")}</div>
                      )}
                    </td>
                    <td className="table-td">{i.condition || "—"}</td>
                    <td className="table-td num font-semibold">{qtyText(i.quantity, i.inStock)}</td>
                    <td className="table-td num">{i.cost === null ? "—" : money(i.cost)}</td>
                    <td className="table-td num">{i.price === null ? "—" : money(i.price)}</td>
                    <td className="table-td max-w-xs text-xs text-slate-600">{i.fitment ? i.fitment.slice(0, 140) : "—"}</td>
                    {sheets.length > 1 && !known && <td className="table-td text-xs text-slate-500">{sheetName(i.sheetId)}</td>}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
            <div className="flex items-center gap-2">
              Rows per page
              <select className="input w-auto py-1 text-sm" value={pageSize} onChange={(e) => (setPageSize(Number(e.target.value)), setPage(1))}>
                {PAGE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <span className="text-slate-400">
                {((data.page - 1) * data.pageSize + 1).toLocaleString()}–{Math.min(data.page * data.pageSize, data.total).toLocaleString()} of {data.total.toLocaleString()}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="secondary" disabled={data.page <= 1} onClick={() => go(1)}>
                First
              </Button>
              <Button size="sm" variant="secondary" disabled={data.page <= 1} onClick={() => go(data.page - 1)} aria-label="Previous page">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <form
                className="flex items-center gap-1 px-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (Number(jump)) go(Number(jump));
                  setJump("");
                }}
              >
                Page
                <input className="input w-16 py-1 text-center text-sm" inputMode="numeric" placeholder={String(data.page)} value={jump} onChange={(e) => setJump(e.target.value.replace(/\D/g, ""))} />
                of {pages.toLocaleString()}
              </form>
              <Button size="sm" variant="secondary" disabled={data.page >= pages} onClick={() => go(data.page + 1)} aria-label="Next page">
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button size="sm" variant="secondary" disabled={data.page >= pages} onClick={() => go(pages)}>
                Last
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
