"use client";
import { CheckCircle2, Download, ExternalLink, FileUp, ListChecks, Store, Truck, XCircle } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Stat, Table, cx } from "@/components/ui";
import { api, money } from "@/lib/api";
import { downloadCsv } from "@/lib/master";

interface BulkRow {
  input: string;
  normalized: string;
  status: "in_stock" | "vendor" | "not_found";
  ebayListings: number;
  ebayQuantity: number;
  ebayPrice: number | null;
  ebayUrl: string;
  ebayTitle: string;
  storeName: string;
  vendorRows: number;
  vendorQuantity: number;
  bestVendor: string;
  bestVendorCost: number | null;
  bestVendorLeadTime: number | null;
  bestVendorInStock: boolean;
  margin: number | null;
}

const STATUS = {
  in_stock: { label: "On eBay", color: "green" },
  vendor: { label: "Vendor has it", color: "yellow" },
  not_found: { label: "Not found", color: "red" },
} as const;

export default function BulkPage() {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<BulkRow[] | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState<"" | BulkRow["status"]>("");
  const file = useRef<HTMLInputElement>(null);

  async function run() {
    setBusy(true);
    try {
      const r = await api<{ rows: BulkRow[]; skipped: number; max: number }>("/master/bulk", { body: { text } });
      setRows(r.rows);
      setSkipped(r.skipped);
      setShow("");
      if (r.skipped) toast.error(`Only the first ${r.max} numbers were checked`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  /** a CSV / TXT file: its text goes into the box (each cell is read as a possible part number) */
  async function load(f: File) {
    if (f.size > 5 * 1024 * 1024) return toast.error("Use a file under 5 MB (CSV or TXT)");
    const t = await f.text();
    setText(t.replace(/[\t;]/g, "\n").replace(/,/g, "\n"));
    toast.success(`Loaded ${f.name} - click Check stock`);
  }

  const shown = (rows ?? []).filter((r) => !show || r.status === show);
  const count = (s: BulkRow["status"]) => (rows ?? []).filter((r) => r.status === s).length;

  function exportCsv() {
    downloadCsv("bulk-lookup.csv", [
      ["Part number", "Status", "eBay qty", "eBay listings", "Our price", "Account", "eBay link", "Vendor rows", "Vendor qty", "Best vendor", "Vendor cost", "Vendor has stock", "Lead time (days)", "Margin"],
      ...shown.map((r) => [
        r.input, STATUS[r.status].label, r.ebayQuantity, r.ebayListings, r.ebayPrice, r.storeName, r.ebayUrl, r.vendorRows, r.vendorQuantity,
        r.bestVendor, r.bestVendorCost, r.bestVendor ? (r.bestVendorInStock ? "yes" : "no") : "", r.bestVendorLeadTime, r.margin,
      ]),
    ]);
  }

  return (
    <div className="space-y-6">
      <Card icon={ListChecks} title="Check many part numbers at once" subtitle="Paste a customer's list, a quote request or a column from a sheet: one number per line, or separated by commas. Up to 500.">
        <textarea className="input font-mono" rows={7} placeholder={"33100-TBA-A01\n90919-02240\n8K0941029AA"} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button onClick={run} loading={busy} disabled={busy || !text.trim()}>
            Check stock
          </Button>
          <input ref={file} type="file" accept=".csv,.txt,.tsv" className="hidden" onChange={(e) => (e.target.files?.[0] && load(e.target.files[0]), (e.target.value = ""))} />
          <Button variant="secondary" onClick={() => file.current?.click()}>
            <FileUp className="h-4 w-4" /> Load CSV / TXT
          </Button>
          {text && (
            <Button variant="ghost" onClick={() => (setText(""), setRows(null))}>
              Clear
            </Button>
          )}
          <span className="text-xs text-slate-400">Exact numbers (dashes and spaces don&apos;t matter). Use Search parts for interchange numbers.</span>
        </div>
      </Card>

      {rows && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Checked" value={rows.length} icon={ListChecks} hint={skipped ? `${skipped} over the limit skipped` : undefined} />
            <Stat label="On our eBay" value={count("in_stock")} icon={Store} tone="green" href={undefined} />
            <Stat label="Only at vendors" value={count("vendor")} icon={Truck} tone="yellow" />
            <Stat label="Not found" value={count("not_found")} icon={XCircle} tone="red" />
          </div>

          <Card
            title={`Results (${shown.length})`}
            bodyClassName="p-0"
            actions={
              <>
                <select className="input w-auto py-1 text-xs" value={show} onChange={(e) => setShow(e.target.value as any)}>
                  <option value="">All</option>
                  <option value="in_stock">On eBay</option>
                  <option value="vendor">Only at vendors</option>
                  <option value="not_found">Not found</option>
                </select>
                <Button size="sm" variant="secondary" onClick={exportCsv} disabled={!shown.length}>
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </Button>
              </>
            }
          >
            {!shown.length ? (
              <Empty title="Nothing in this filter" className="m-5" />
            ) : (
              <Table bare>
                <thead>
                  <tr>
                    <th className="table-th">Part number</th>
                    <th className="table-th">Status</th>
                    <th className="table-th num">eBay qty</th>
                    <th className="table-th num">Our price</th>
                    <th className="table-th">Best vendor</th>
                    <th className="table-th num">Vendor cost</th>
                    <th className="table-th num">Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.normalized}>
                      <td className="table-td">
                        <a href={`/inventory?q=${encodeURIComponent(r.input)}`} className="font-medium text-brand-700 hover:underline">
                          {r.input}
                        </a>
                        {r.ebayTitle && (
                          <div className="max-w-sm truncate text-xs text-slate-500" title={r.ebayTitle}>
                            {r.ebayTitle}
                          </div>
                        )}
                      </td>
                      <td className="table-td">
                        <Badge color={STATUS[r.status].color}>{STATUS[r.status].label}</Badge>
                      </td>
                      <td className={cx("table-td num font-semibold", r.ebayQuantity ? "text-emerald-700" : "text-slate-400")}>
                        {r.ebayListings ? r.ebayQuantity : "—"}
                        {r.ebayListings > 1 && <div className="text-xs font-normal text-slate-400">{r.ebayListings} listings</div>}
                      </td>
                      <td className="table-td num">
                        {r.ebayPrice !== null ? (
                          <a href={r.ebayUrl} target="_blank" rel="noreferrer" className="hover:underline">
                            {money(r.ebayPrice)} <ExternalLink className="inline h-3 w-3 text-slate-400" />
                          </a>
                        ) : (
                          "—"
                        )}
                        {r.storeName && <div className="text-xs text-slate-400">{r.storeName}</div>}
                      </td>
                      <td className="table-td">
                        {r.bestVendor ? (
                          <span className="inline-flex items-center gap-1">
                            {r.bestVendorInStock ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <XCircle className="h-3.5 w-3.5 text-slate-300" />}
                            {r.bestVendor}
                          </span>
                        ) : (
                          "—"
                        )}
                        {r.bestVendorLeadTime !== null && <div className="text-xs text-slate-400">{r.bestVendorLeadTime} days</div>}
                      </td>
                      <td className="table-td num">{money(r.bestVendorCost)}</td>
                      <td className={cx("table-td num font-semibold", r.margin === null ? "text-slate-400" : r.margin < 0 ? "text-rose-600" : "text-emerald-700")}>{money(r.margin)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
          {rows.some((r) => r.margin !== null && r.margin < 0) && <Alert kind="warning">Some parts are listed on eBay for less than the vendor cost (red margin).</Alert>}
        </>
      )}
    </div>
  );
}
