"use client";
import { Car, Download, ExternalLink, Search, Store, Truck } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import useSWR from "swr";
import { Alert, Badge, Button, Card, Empty, SkeletonTable, Stat, Table, cx } from "@/components/ui";
import { fetcher, money } from "@/lib/api";
import { PART_TYPES, downloadCsv, qtyText } from "@/lib/master";

interface EbayRow {
  storeId: string;
  storeName: string;
  itemId: string;
  title: string;
  price: number;
  currency: string;
  quantity: number | null;
  condition: string;
  url: string;
  imageUrl: string;
  partNumbers: string[];
  fits: "yes" | "likely" | "check";
  /** listed under another name of the car (GCC Sunny = US Versa): why it probably fits */
  note: string;
  /** where the part goes ("front left") */
  position: string;
  family: string;
}
interface VendorRow {
  id: string;
  vendorName: string;
  supplier: string;
  leadTimeDays: number | null;
  partNumber: string;
  title: string;
  condition: string;
  quantity: number | null;
  inStock: boolean;
  cost: number | null;
  price: number | null;
  fitment: string;
  fits: "likely" | "check";
  note: string;
  position: string;
  family: string;
}
interface VehicleResult {
  vehicle: { year: string; make: string; model: string };
  ebay: EbayRow[];
  vendor: VendorRow[];
  families: { family: string; count: number }[];
  truncated: boolean;
}

const FIT = {
  yes: { label: "Fits (eBay table)", color: "green" },
  likely: { label: "Year range fits", color: "blue" },
  check: { label: "Check year", color: "gray" },
} as const;

/** the fit, and when it is through another name of the car, that name and why */
function FitBadge({ fits, note }: { fits: keyof typeof FIT; note: string }) {
  if (note) {
    return (
      <span title={note}>
        <Badge color="yellow">Probably fits</Badge>
        <div className="mt-0.5 max-w-[14rem] text-xs text-slate-500">{note}</div>
      </span>
    );
  }
  return <Badge color={FIT[fits].color}>{FIT[fits].label}</Badge>;
}

export default function VehiclePage() {
  return (
    <Suspense>
      <ByVehicle />
    </Suspense>
  );
}

function ByVehicle() {
  const router = useRouter();
  const params = useSearchParams();
  const q = { year: params.get("year") ?? "", make: params.get("make") ?? "", model: params.get("model") ?? "", part: params.get("part") ?? "" };
  const [f, setF] = useState(q);
  const [family, setFamily] = useState("");
  const { data: makes } = useSWR<{ makes: string[] }>("/master/vehicle/options", fetcher, { revalidateOnFocus: false });
  const { data: models } = useSWR<{ models: string[] }>(f.make.trim() ? `/master/vehicle/options?make=${encodeURIComponent(f.make.trim())}` : null, fetcher, {
    revalidateOnFocus: false,
  });
  const ready = q.make && (q.model || q.part);
  const { data, error, isLoading } = useSWR<VehicleResult>(ready ? `/master/vehicle?${new URLSearchParams(q)}` : null, fetcher, { revalidateOnFocus: false });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFamily("");
    router.replace(`/inventory/vehicle?${new URLSearchParams(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()])))}`, { scroll: false });
  }

  const ebay = (data?.ebay ?? []).filter((r) => !family || r.family === family);
  const vendor = (data?.vendor ?? []).filter((r) => !family || r.family === family);
  const car = data ? [data.vehicle.year, data.vehicle.make, data.vehicle.model].filter(Boolean).join(" ") : "";

  function exportCsv() {
    downloadCsv(`parts-${car.replace(/\s+/g, "-").toLowerCase() || "vehicle"}.csv`, [
      ["Source", "Where", "Title", "Part numbers", "Condition", "Quantity", "Price", "Vendor cost", "Fit", "Link"],
      ...ebay.map((r) => ["eBay", r.storeName, r.title, r.partNumbers.join(" "), r.condition, r.quantity, r.price, "", FIT[r.fits].label, r.url]),
      ...vendor.map((r) => ["Vendor", r.supplier ? `${r.vendorName} → ${r.supplier}` : r.vendorName, r.title, r.partNumber, r.condition, r.quantity ?? (r.inStock ? "in stock" : ""), r.price, r.cost, FIT[r.fits].label, ""]),
    ]);
  }

  return (
    <div className="space-y-6">
      <Card icon={Car} title="Find parts for a vehicle" subtitle="Everything we have for a car: our eBay listings (fitment table or title) and vendor stock (fitment text or title).">
        <form onSubmit={submit} className="grid gap-3 md:grid-cols-[6rem_1fr_1fr_1fr_auto]">
          <div>
            <label className="label">Year</label>
            <input className="input" inputMode="numeric" placeholder="2017" value={f.year} onChange={(e) => setF({ ...f, year: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
          </div>
          <div>
            <label className="label">Make *</label>
            <input className="input" list="vehicle-makes" placeholder="Honda" value={f.make} onChange={(e) => setF({ ...f, make: e.target.value, model: "" })} />
            <datalist id="vehicle-makes">{makes?.makes.map((m) => <option key={m} value={m} />)}</datalist>
          </div>
          <div>
            <label className="label">Model</label>
            <input className="input" list="vehicle-models" placeholder="Civic" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} />
            <datalist id="vehicle-models">{models?.models.map((m) => <option key={m} value={m} />)}</datalist>
          </div>
          <div>
            <label className="label">Part type (optional)</label>
            <input className="input" list="part-types" placeholder="headlight, gearbox…" value={f.part} onChange={(e) => setF({ ...f, part: e.target.value })} />
            <datalist id="part-types">{PART_TYPES.map((p) => <option key={p} value={p} />)}</datalist>
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={!f.make.trim() || (!f.model.trim() && !f.part.trim())}>
              <Search className="h-4 w-4" /> Find parts
            </Button>
          </div>
        </form>
        <p className="mt-2 text-xs text-slate-400">Make aliases work (Chevy, VW, Merc). Part types match every way vendors write them (&quot;headlight&quot; also finds &quot;Lamp, head&quot;).</p>
      </Card>

      {error && <Alert>{error.message}</Alert>}
      {ready && (isLoading || !data) && !error && <SkeletonTable rows={8} cols={6} />}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Our eBay listings" value={data.ebay.length} icon={Store} tone="brand" hint={`${data.ebay.filter((r) => (r.quantity ?? 0) > 0).length} with stock`} />
            <Stat label="Listed for this car" value={data.ebay.filter((r) => r.fits === "yes").length} icon={Car} tone="green" hint="in eBay's fitment table" />
            <Stat label="Vendor rows" value={data.vendor.length} icon={Truck} tone="blue" hint={`${data.vendor.filter((r) => r.inStock).length} available`} />
            <Stat label="Part types" value={data.families.length} hint={car} />
          </div>
          {data.truncated && <Alert kind="info">Showing the first 300 matches of each kind: add a part type to narrow it down.</Alert>}

          {data.families.length > 1 && (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => setFamily("")} className={cx("rounded-full border px-3 py-1 text-sm", !family ? "border-brand-500 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}>
                All ({data.ebay.length + data.vendor.length})
              </button>
              {data.families.map((x) => (
                <button
                  key={x.family}
                  onClick={() => setFamily(family === x.family ? "" : x.family)}
                  className={cx("rounded-full border px-3 py-1 text-sm capitalize", family === x.family ? "border-brand-500 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}
                >
                  {x.family} ({x.count})
                </button>
              ))}
            </div>
          )}

          <Card
            icon={Store}
            title={`Our eBay listings for ${car} (${ebay.length})`}
            bodyClassName="p-0"
            actions={
              <Button size="sm" variant="secondary" onClick={exportCsv} disabled={!ebay.length && !vendor.length}>
                <Download className="h-3.5 w-3.5" /> Export CSV
              </Button>
            }
          >
            {!ebay.length ? (
              <Empty icon={Store} title="No eBay listings for this car" className="m-5">
                Listings are matched by their eBay fitment table or a title naming the make and model.
              </Empty>
            ) : (
              <Table bare>
                <thead>
                  <tr>
                    <th className="table-th">Listing</th>
                    <th className="table-th">Account</th>
                    <th className="table-th num">Qty</th>
                    <th className="table-th num">Price</th>
                    <th className="table-th">Fit</th>
                  </tr>
                </thead>
                <tbody>
                  {ebay.map((r) => (
                    <tr key={`${r.storeId}:${r.itemId}`}>
                      <td className="table-td max-w-xl">
                        <a href={r.url} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
                          {r.title} <ExternalLink className="inline h-3 w-3" />
                        </a>
                        <div className="text-xs text-slate-500">{[r.position, r.condition, r.partNumbers.slice(0, 3).join(", "), r.family !== "other" && r.family].filter(Boolean).join(" · ")}</div>
                      </td>
                      <td className="table-td">{r.storeName}</td>
                      <td className={cx("table-td num font-semibold", (r.quantity ?? 0) > 0 ? "text-emerald-700" : "text-slate-400")}>{r.quantity ?? "—"}</td>
                      <td className="table-td num">{money(r.price, r.currency)}</td>
                      <td className="table-td">
                        <FitBadge fits={r.fits} note={r.note} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <Card icon={Truck} title={`Vendor stock for ${car} (${vendor.length})`} bodyClassName="p-0">
            {!vendor.length ? (
              <Empty icon={Truck} title="No vendor rows for this car" className="m-5">
                Vendor rows are matched by fitment text or a description naming the make and model.
              </Empty>
            ) : (
              <Table bare>
                <thead>
                  <tr>
                    <th className="table-th">Part</th>
                    <th className="table-th">Vendor</th>
                    <th className="table-th">Fitment</th>
                    <th className="table-th num">Qty</th>
                    <th className="table-th num">Cost</th>
                    <th className="table-th">Fit</th>
                  </tr>
                </thead>
                <tbody>
                  {vendor.map((r) => (
                    <tr key={r.id}>
                      <td className="table-td max-w-md">
                        <a href={`/inventory?q=${encodeURIComponent(r.partNumber)}`} className="font-medium text-brand-700 hover:underline">
                          {r.partNumber}
                        </a>
                        <div className="text-xs text-slate-600">{r.title}</div>
                      </td>
                      <td className="table-td">
                        <span className="font-medium text-slate-800">{r.supplier || r.vendorName}</span>
                        {r.supplier && <div className="text-xs text-slate-500">{r.vendorName}</div>}
                        {r.leadTimeDays !== null && <div className="text-xs text-slate-500">{r.leadTimeDays} days</div>}
                      </td>
                      <td className="table-td max-w-xs text-xs text-slate-600">
                        {r.fitment || "—"}
                        {r.position && <div className="text-slate-500">{r.position}</div>}
                      </td>
                      <td className={cx("table-td num font-semibold", r.inStock ? "text-emerald-700" : "text-slate-400")}>{qtyText(r.quantity, r.inStock)}</td>
                      <td className="table-td num">{money(r.cost)}</td>
                      <td className="table-td">
                        <FitBadge fits={r.fits} note={r.note} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}

      {!ready && !data && (
        <Empty icon={Car} title="Pick a car">
          Enter a make and a model (or a part type). The year is optional; with a year, parts listed for other years are left out.
        </Empty>
      )}
    </div>
  );
}
