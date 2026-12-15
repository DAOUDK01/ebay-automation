"use client";
import { ArrowLeft, Link2, RefreshCw, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { ImportWizard } from "@/components/master/ImportWizard";
import { toast } from "@/components/toast";
import { Alert, Button, Card, Empty, Pagination, Spinner } from "@/components/ui";
import { api, dateTime, fetcher, money, timeAgo } from "@/lib/api";
import { qtyText, uploadFile, type ImportPreview, type ImportResult, type Vendor, type VendorItem } from "@/lib/master";

const REFRESH = [
  { h: 0, label: "Only when I click Refresh" },
  { h: 6, label: "Every 6 hours" },
  { h: 12, label: "Every 12 hours" },
  { h: 24, label: "Every day" },
  { h: 168, label: "Every week" },
];

export default function VendorPage() {
  const { vendorId } = useParams<{ vendorId: string }>();
  const router = useRouter();
  const { data, error, mutate } = useSWR<{ vendor: Vendor }>(`/master/vendors/${vendorId}`, fetcher);
  const v = data?.vendor;
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [last, setLast] = useState<ImportResult | null>(null);
  const [itemsKey, setItemsKey] = useState(0);

  if (error) return <Alert>{error.message}</Alert>;
  if (!v)
    return (
      <div className="flex justify-center py-16 text-slate-400">
        <Spinner />
      </div>
    );

  async function remove() {
    if (!(await confirmDialog(`Delete ${v!.name} and its ${v!.itemCount.toLocaleString()} parts?\n\nThis can't be undone.`, { danger: true, confirmLabel: "Delete vendor" }))) return;
    try {
      await api(`/master/vendors/${vendorId}`, { method: "DELETE" });
      toast.success("Vendor deleted");
      router.replace("/inventory/vendors");
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const done = (r: ImportResult, nv: Vendor) => {
    setPreview(null);
    setLast(r);
    mutate({ vendor: nv }, { revalidate: false });
    setItemsKey((k) => k + 1);
    toast.success(`Imported ${r.items.toLocaleString()} parts`);
  };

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
        <ImportWizard initial={preview} onDone={done} onCancel={() => setPreview(null)} />
      ) : (
        <SheetSource vendor={v} onPreview={setPreview} onRefreshed={done} />
      )}

      {last && (
        <Alert kind={last.skipped ? "warning" : "success"}>
          Read {last.rows.toLocaleString()} rows: {last.items.toLocaleString()} parts imported
          {last.removed ? `, ${last.removed.toLocaleString()} old parts removed` : ""}.
          {last.skipped > 0 && ` ${last.skipped.toLocaleString()} rows had no part number and were skipped (e.g. line ${last.skippedSamples.join(", ")}).`}
        </Alert>
      )}

      <ItemsCard key={itemsKey} vendorId={vendorId} total={v.itemCount} />
    </div>
  );
}

function VendorInfo({ vendor, onSaved }: { vendor: Vendor; onSaved: (v: Vendor) => void }) {
  const [f, setF] = useState({ name: vendor.name, contact: vendor.contact, notes: vendor.notes, lead: vendor.leadTimeDays?.toString() ?? "", cond: vendor.defaultCondition });
  const [saving, setSaving] = useState(false);
  const dirty =
    f.name !== vendor.name || f.contact !== vendor.contact || f.notes !== vendor.notes || f.lead !== (vendor.leadTimeDays?.toString() ?? "") || f.cond !== vendor.defaultCondition;
  async function save() {
    setSaving(true);
    try {
      const { vendor: nv } = await api<{ vendor: Vendor }>(`/master/vendors/${vendor.id}`, {
        method: "PATCH",
        body: { name: f.name, contact: f.contact, notes: f.notes, leadTimeDays: f.lead.trim() ? Number(f.lead) : null, defaultCondition: f.cond },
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
        <div className="md:col-span-4">
          <label className="label">Notes</label>
          <textarea className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </div>
      </div>
    </Card>
  );
}

function SheetSource({ vendor, onPreview, onRefreshed }: { vendor: Vendor; onPreview: (p: ImportPreview) => void; onRefreshed: (r: ImportResult, v: Vendor) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(vendor.feed.url);
  const [hours, setHours] = useState(vendor.feed.refreshHours);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    setUrl(vendor.feed.url);
    setHours(vendor.feed.refreshHours);
  }, [vendor.feed.url, vendor.feed.refreshHours]);

  async function upload(file: File) {
    setBusy("upload");
    try {
      onPreview(await uploadFile<ImportPreview>(`/master/vendors/${vendor.id}/upload`, file));
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }
  async function loadLink() {
    setBusy("link");
    try {
      onPreview(await api<ImportPreview>(`/master/vendors/${vendor.id}/link`, { body: { url: url.trim() } }));
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  async function saveSchedule(h: number) {
    setHours(h);
    try {
      await api(`/master/vendors/${vendor.id}`, { method: "PATCH", body: { feed: { url: vendor.feed.url, refreshHours: h } } });
      toast.success(h ? "The link will be imported automatically" : "Automatic import off");
    } catch (e: any) {
      toast.error(e.message);
    }
  }
  async function refresh() {
    setBusy("refresh");
    try {
      const r = await api<{ result: ImportResult; vendor: Vendor }>(`/master/vendors/${vendor.id}/refresh`, { body: {} });
      onRefreshed(r.result, r.vendor);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="Stock sheet">
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <div className="mb-2 text-sm font-medium text-slate-800">Upload a file</div>
          <p className="mb-3 text-sm text-slate-500">CSV or Excel (.xlsx), up to 40 MB. You&apos;ll match its columns on the next step.</p>
          <input ref={input} type="file" accept=".csv,.tsv,.txt,.xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <Button onClick={() => input.current?.click()} loading={busy === "upload"} disabled={!!busy}>
            <Upload className="h-4 w-4" /> Choose file
          </Button>
        </div>
        <div>
          <div className="mb-2 text-sm font-medium text-slate-800">Or use a link</div>
          <p className="mb-3 text-sm text-slate-500">
            A Google Sheet shared as &quot;Anyone with the link&quot;, or an https link to a CSV / Excel file. The app can re-import it on a
            schedule.
          </p>
          <div className="flex gap-2">
            <input className="input" placeholder="https://docs.google.com/spreadsheets/d/…" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button variant="secondary" onClick={loadLink} loading={busy === "link"} disabled={!!busy || !/^https:\/\//i.test(url.trim())}>
              <Link2 className="h-4 w-4" /> Load
            </Button>
          </div>
          {vendor.feed.url && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select className="input w-auto" value={hours} disabled={!vendor.hasMapping} onChange={(e) => saveSchedule(Number(e.target.value))}>
                {REFRESH.map((r) => (
                  <option key={r.h} value={r.h}>
                    {r.label}
                  </option>
                ))}
              </select>
              <Button size="sm" variant="secondary" onClick={refresh} loading={busy === "refresh"} disabled={!!busy || !vendor.hasMapping}>
                <RefreshCw className="h-3.5 w-3.5" /> Refresh now
              </Button>
              {!vendor.hasMapping && <span className="text-xs text-slate-500">Import it once to set the columns first.</span>}
              {vendor.feed.nextAt && hours > 0 && <span className="text-xs text-slate-500">next: {dateTime(vendor.feed.nextAt)}</span>}
            </div>
          )}
          {vendor.feed.lastError && (
            <div className="mt-3">
              <Alert>Last automatic import failed: {vendor.feed.lastError}</Alert>
            </div>
          )}
        </div>
      </div>
      {vendor.lastImport?.at && (
        <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
          Last import {timeAgo(vendor.lastImport.at)}: {vendor.lastImport.fileName} · {vendor.lastImport.items.toLocaleString()} parts from{" "}
          {vendor.lastImport.rows.toLocaleString()} rows
          {vendor.lastImport.skipped ? ` (${vendor.lastImport.skipped.toLocaleString()} without a part number skipped)` : ""}
          {vendor.lastImport.mode === "replace" ? " · replaced the previous list" : " · merged"}
        </p>
      )}
    </Card>
  );
}

function ItemsCard({ vendorId, total }: { vendorId: string; total: number }) {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [show, setShow] = useState("");
  const [page, setPage] = useState(1);
  const { data } = useSWR<{ items: VendorItem[]; total: number; page: number; pageSize: number }>(
    `/master/vendors/${vendorId}/items?q=${encodeURIComponent(search)}&show=${show}&page=${page}`,
    fetcher,
    { keepPreviousData: true },
  );
  return (
    <Card title={`Parts (${total.toLocaleString()})`}>
      <form
        className="mb-4 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(q);
          setPage(1);
        }}
      >
        <input className="input max-w-sm" placeholder="Part number, description or fitment" value={q} onChange={(e) => setQ(e.target.value)} />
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
        <Empty title={total ? "No parts match" : "No parts yet"}>{total ? "Try another search." : "Import this vendor's stock sheet above."}</Empty>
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
