"use client";
import { CheckCircle2, CircleHelp, Copy, ExternalLink, Sparkles, XCircle } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Stat, cx } from "@/components/ui";
import { api, money, timeAgo } from "@/lib/api";
import { qtyText, type Fits, type ListingHit, type MatchKind, type Research, type SearchResult, type VendorHit } from "@/lib/master";

const MATCH: Record<MatchKind, { label: string; color: "green" | "blue" | "yellow" | "gray" }> = {
  exact: { label: "Exact", color: "green" },
  related: { label: "Same part", color: "blue" },
  possible: { label: "Unverified number", color: "yellow" },
  partial: { label: "Similar number", color: "yellow" },
  keyword: { label: "Keyword", color: "gray" },
};

function MatchBadge({ m, via }: { m: MatchKind; via: string }) {
  return (
    <span
      title={
        m === "related"
          ? `Shares the number ${via} with an exact match`
          : m === "possible"
            ? `${via} was named only by Claude's research (not seen on eBay listings or our data) - check before quoting`
            : m === "partial"
              ? `Number starts the same: ${via}`
              : undefined
      }
    >
      <Badge color={MATCH[m].color}>{MATCH[m].label}</Badge>
    </span>
  );
}

const FIT_STYLE: Record<Fits, { kind: "success" | "warning" | "error" | "info"; icon: ReactNode; title: string }> = {
  yes: { kind: "success", icon: <CheckCircle2 className="h-5 w-5" />, title: "Fits" },
  likely: { kind: "warning", icon: <CircleHelp className="h-5 w-5" />, title: "Probably fits" },
  no: { kind: "error", icon: <XCircle className="h-5 w-5" />, title: "Not listed for this vehicle" },
  unknown: { kind: "info", icon: <CircleHelp className="h-5 w-5" />, title: "Fitment unknown" },
};

function FitDot({ fits, note }: { fits?: boolean | null; note?: string }) {
  if (fits === null || fits === undefined) return null;
  if (fits && note) {
    return (
      <span title={note}>
        <Badge color="yellow">probably fits</Badge>
      </span>
    );
  }
  return fits ? <Badge color="green">fits</Badge> : <Badge color="red">no match</Badge>;
}

/** where the part goes, and a warning when it's the other side from what was asked */
function Position({ position, conflict }: { position: string; conflict: string }) {
  if (conflict) {
    return (
      <span title={conflict}>
        <Badge color="red">wrong side: {position}</Badge>
      </span>
    );
  }
  return position ? <span className="text-xs text-slate-500">{position}</span> : null;
}

/** Plain text the staff can paste into a reply. */
function customerText(d: SearchResult): string {
  const a = d.availability;
  const lines: string[] = [];
  const name = d.research?.result?.part_name ? `${d.research.result.part_name} (${d.query})` : `Part ${d.query}`;
  if (a.ebayQuantity > 0) lines.push(`${name}: in stock, ${a.ebayQuantity} available.`);
  else if (a.vendorQuantity > 0 || a.vendorInStockNoCount > 0) {
    const lead = d.vendorItems.map((v) => v.leadTimeDays).filter((n): n is number => typeof n === "number");
    lines.push(`${name}: we can get it from our supplier${lead.length ? ` (usually ${Math.min(...lead)}-${Math.max(...lead) + 2} days)` : ""}.`);
  } else lines.push(`${name}: not in stock right now.`);
  if (d.vehicle) {
    const v = d.vehicle;
    lines.push(
      v.fits === "yes" ? `It fits your ${v.text}.` : v.fits === "likely" ? `It should fit your ${v.text} - please confirm with your VIN.` : v.fits === "no" ? `It isn't listed for a ${v.text}.` : `We couldn't confirm the fit for a ${v.text} - please send your VIN.`,
    );
  }
  if (d.compatibility.vehicles.length) {
    const top = d.compatibility.vehicles.slice(0, 8).map((x) => `${x.years} ${x.vehicle}`);
    lines.push(`Fits: ${top.join("; ")}${d.compatibility.vehicles.length > 8 ? "; and more" : ""}.`);
  }
  return lines.join(" ");
}

function copy(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied"),
    () => toast.error("Couldn't copy - select the text and copy it"),
  );
}

export function SearchResults({ data, onSearch, onChanged }: { data: SearchResult; onSearch: (pn: string) => void; onChanged: () => void }) {
  const a = data.availability;
  const nothing = !data.listings.length && !data.vendorItems.length;
  const isPn = data.kind === "part_number";
  const [loading, setLoading] = useState<string | null>(null);

  async function loadDetails(h: ListingHit) {
    setLoading(h.itemId);
    try {
      const r = await api<{ compatCount: number }>(`/master/listings/${h.storeId}/${h.itemId}/details`, { body: {} });
      toast.success(`Read from eBay: ${r.compatCount} fitment rows`);
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="On our eBay listings" value={a.ebayQuantity} hint={`${a.ebayListings} active listing${a.ebayListings === 1 ? "" : "s"}`} />
        <Stat
          label="At vendors"
          value={a.vendorQuantity + (a.vendorInStockNoCount ? "+" : "")}
          hint={a.vendors ? `${a.vendors} vendor${a.vendors === 1 ? "" : "s"} have it${a.vendorInStockNoCount ? ` (${a.vendorInStockNoCount} say "in stock" without a count)` : ""}` : "no vendor has it in stock"}
        />
        <Stat label="Fits" value={data.compatibility.vehicles.length} hint={`models from ${data.compatibility.rowCount} eBay fitment rows`} />
        <div className="flex flex-col justify-center gap-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <Button variant="secondary" onClick={() => copy(customerText(data))} disabled={nothing && !data.research}>
            <Copy className="h-4 w-4" /> Copy answer for customer
          </Button>
          <p className="text-xs text-slate-500">Stock and fitment in a few sentences, ready to paste.</p>
        </div>
      </div>

      {data.vehicle && (
        <Alert kind={FIT_STYLE[data.vehicle.fits].kind}>
          <div className="flex gap-3">
            {FIT_STYLE[data.vehicle.fits].icon}
            <div>
              <div className="font-semibold">
                {FIT_STYLE[data.vehicle.fits].title}: {data.vehicle.text}
              </div>
              {data.vehicle.vin && (
                <div className="text-xs">
                  VIN {data.vehicle.vin.vin}
                  {data.vehicle.vin.make ? ` → ${[data.vehicle.vin.year, data.vehicle.vin.make, data.vehicle.vin.model, data.vehicle.vin.liters && `${data.vehicle.vin.liters}L`].filter(Boolean).join(" ")}` : ""}
                  {data.vehicle.vin.source === "vin" ? " (from the VIN's codes)" : " (NHTSA)"}
                </div>
              )}
              <div>{data.vehicle.reason}</div>
              {data.vehicle.position && <div className="text-xs">Side / position asked for: {data.vehicle.position}</div>}
              {data.vehicle.matches.length > 0 && (
                <div className="mt-1 text-xs">
                  {data.vehicle.matches.slice(0, 6).map((r, i) => (
                    <div key={i}>{[r.Year, r.Make, r.Model, r.Trim, r.Engine].filter(Boolean).join(" · ")}</div>
                  ))}
                  {data.vehicle.matches.length > 6 && <div>…and {data.vehicle.matches.length - 6} more trims/engines</div>}
                </div>
              )}
            </div>
          </div>
        </Alert>
      )}

      {!!data.readNow && (
        <Alert kind="success">
          Read {data.readNow} listing{data.readNow === 1 ? "" : "s"} from eBay just now for their fitment.
        </Alert>
      )}

      {data.missingDetails > 0 && (
        <Alert kind="info">
          {data.missingDetails} matching listing{data.missingDetails === 1 ? " hasn't" : "s haven't"} been read in full from eBay yet, so
          their fitment isn&apos;t included. Use <b>Load fitment</b> below, or wait for the background sync.
        </Alert>
      )}

      {nothing ? (
        <Empty title={`Nothing found for "${data.query}"`}>
          Not on any of our eBay listings or vendor sheets.{isPn ? " Research it to find out what it is and what it fits." : ""}
        </Empty>
      ) : (
        <>
          <ListingsCard hits={data.listings} showFit={!!data.vehicle} loading={loading} onLoad={loadDetails} />
          <VendorsCard hits={data.vendorItems} showFit={!!data.vehicle} />
        </>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <CompatibilityCard data={data} />
        {isPn && <ResearchCard query={data.query} research={data.research} onDone={onChanged} onSearch={onSearch} />}
      </div>
    </div>
  );
}

function ListingsCard({ hits, showFit, loading, onLoad }: { hits: ListingHit[]; showFit: boolean; loading: string | null; onLoad: (h: ListingHit) => void }) {
  return (
    <Card title={`Our eBay listings (${hits.length})`}>
      {!hits.length ? (
        <p className="text-sm text-slate-500">None of our eBay accounts list this part.</p>
      ) : (
        <div className="-mx-5 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2">Match</th>
                <th className="px-3 py-2">Listing</th>
                <th className="px-3 py-2">Account</th>
                <th className="px-3 py-2 text-right">Available</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="px-3 py-2">Fitment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {hits.map((h) => (
                <tr key={`${h.storeId}:${h.itemId}`} className={cx(h.status !== "active" && "opacity-60")}>
                  <td className="px-5 py-2 align-top">
                    <MatchBadge m={h.match} via={h.via} />
                  </td>
                  <td className="max-w-md px-3 py-2 align-top">
                    <a href={h.url} target="_blank" rel="noreferrer" className="font-medium text-slate-800 hover:text-brand-700">
                      {h.title} <ExternalLink className="inline h-3 w-3" />
                    </a>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {[h.condition, h.brand, h.sku && `SKU ${h.sku}`, h.status !== "active" && h.status].filter(Boolean).join(" · ")}
                    </div>
                    {h.partNumbers.length > 0 && <div className="mt-0.5 text-xs text-slate-400">Numbers: {h.partNumbers.join(", ")}</div>}
                    <Position position={h.position} conflict={h.positionConflict} />
                  </td>
                  <td className="px-3 py-2 align-top text-slate-600">{h.storeName}</td>
                  <td className="px-3 py-2 text-right align-top font-semibold">
                    <span className={cx((h.quantity ?? 0) > 0 && h.status === "active" ? "text-emerald-700" : "text-slate-400")}>
                      {h.status === "active" ? qtyText(h.quantity) : 0}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right align-top">{money(h.price, h.currency)}</td>
                  <td className="px-3 py-2 align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {h.detailsLoaded ? <span className="text-slate-600">{h.compatCount} rows</span> : <span className="text-slate-400">not read yet</span>}
                      {showFit && <FitDot fits={h.fits} note={h.fitNote} />}
                      {h.status === "active" && (
                        <Button size="sm" variant="ghost" loading={loading === h.itemId} onClick={() => onLoad(h)}>
                          {h.detailsLoaded ? "Re-read" : "Load fitment"}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function VendorsCard({ hits, showFit }: { hits: VendorHit[]; showFit: boolean }) {
  return (
    <Card title={`Vendor stock (${hits.length})`}>
      {!hits.length ? (
        <p className="text-sm text-slate-500">No vendor sheet has this part.</p>
      ) : (
        <div className="-mx-5 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2">Match</th>
                <th className="px-3 py-2">Vendor</th>
                <th className="px-3 py-2">Part</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2 text-right">Cost</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="px-3 py-2">Fitment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {hits.map((h) => (
                <tr key={h.id}>
                  <td className="px-5 py-2 align-top">
                    <MatchBadge m={h.match} via={h.via} />
                  </td>
                  <td className="px-3 py-2 align-top">
                    <div className="font-medium text-slate-800">{h.supplier || h.vendorName}</div>
                    {h.supplier && <div className="text-xs text-slate-500">{h.vendorName}</div>}
                    <div className="text-xs text-slate-500">
                      {[h.leadTimeDays !== null && `${h.leadTimeDays} day lead time`, h.location, `updated ${timeAgo(h.updatedAt)}`].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="max-w-md px-3 py-2 align-top">
                    <div className="font-medium text-slate-800">{h.partNumber}</div>
                    <div className="text-xs text-slate-500">{[h.title, h.brand, h.condition, h.vendorSku && `SKU ${h.vendorSku}`].filter(Boolean).join(" · ")}</div>
                    {h.altPartNumbers.length > 0 && <div className="text-xs text-slate-400">Also: {h.altPartNumbers.join(", ")}</div>}
                    <Position position={h.position} conflict={h.positionConflict} />
                  </td>
                  <td className="px-3 py-2 text-right align-top font-semibold">
                    <span className={cx((h.quantity ?? 0) > 0 || (h.quantity === null && h.inStock) ? "text-emerald-700" : "text-slate-400")}>{qtyText(h.quantity, h.inStock)}</span>
                  </td>
                  <td className="px-3 py-2 text-right align-top">{h.cost === null ? "—" : money(h.cost)}</td>
                  <td className="px-3 py-2 text-right align-top">{h.price === null ? "—" : money(h.price)}</td>
                  <td className="max-w-xs px-3 py-2 align-top text-xs text-slate-600">
                    {showFit && <FitDot fits={h.fits} note={h.fitNote} />} {h.fitment ? h.fitment.slice(0, 160) + (h.fitment.length > 160 ? "…" : "") : "—"}
                    {showFit && h.fitNote && <div className="text-slate-500">{h.fitNote}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function CompatibilityCard({ data }: { data: SearchResult }) {
  const [filter, setFilter] = useState("");
  const c = data.compatibility;
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? c.vehicles.filter((v) => `${v.years} ${v.vehicle}`.toLowerCase().includes(f)) : c.vehicles;
  }, [c.vehicles, filter]);
  return (
    <Card
      title="Compatibility from our listings"
      actions={c.vehicles.length > 8 && <input className="input h-8 w-44 py-1 text-xs" placeholder="Filter, e.g. civic" value={filter} onChange={(e) => setFilter(e.target.value)} />}
    >
      {!c.vehicles.length && !c.vendorText.length ? (
        <p className="text-sm text-slate-500">
          No fitment on our listings or vendor sheets for this part{data.missingDetails ? " yet (some listings aren't read in full)" : ""}.
          {data.kind === "part_number" && " Research it to see what other eBay sellers list it for."}
        </p>
      ) : (
        <div className="space-y-4">
          {c.vehicles.length > 0 && (
            <div className="max-h-96 overflow-y-auto">
              <table className="min-w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  {shown.map((v) => (
                    <tr key={v.vehicle}>
                      <td className="py-1.5 pr-3 font-medium text-slate-800">{v.vehicle}</td>
                      <td className="py-1.5 text-slate-600">{v.years}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-slate-500">
                From the eBay compatibility tables of {c.fromListings} of our listing{c.fromListings === 1 ? "" : "s"} ({c.rowCount} rows with trims/engines).
              </p>
            </div>
          )}
          {c.vendorText.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Vendor fitment notes</div>
              <ul className="space-y-1 text-sm">
                {c.vendorText.map((t, i) => (
                  <li key={i}>
                    <span className="text-slate-500">{t.vendorName}:</span> {t.text}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

const SOURCE: Record<string, string> = { ebay_listings: "other eBay listings", our_data: "our data", knowledge: "Claude's knowledge" };

function ResearchCard({ query, research, onDone, onSearch }: { query: string; research: Research | null; onDone: () => void; onSearch: (pn: string) => void }) {
  const [busy, setBusy] = useState(false);
  const r = research?.result;
  async function run(force: boolean) {
    setBusy(true);
    try {
      await api("/master/research", { body: { partNumber: query, force } });
      onDone();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card
      title={
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-4 w-4 text-brand-600" /> Research: other eBay sellers + Claude
        </span>
      }
      actions={
        <Button size="sm" variant={r ? "secondary" : "primary"} loading={busy} onClick={() => run(!!r)}>
          {r ? "Research again" : "Research this part"}
        </Button>
      }
    >
      {!r ? (
        <p className="text-sm text-slate-500">
          Reads up to 8 other eBay listings with this number (their compatibility tables) and asks Claude what the part is, its
          interchange numbers and what it fits. Takes about a minute and costs a few cents.
        </p>
      ) : (
        <div className="space-y-4 text-sm">
          <div>
            <div className="font-semibold text-slate-900">{r.part_name || "Unknown part"}</div>
            <div className="text-slate-500">
              {[r.part_type, r.brand, r.origin !== "unknown" && (r.origin === "oem" ? "OEM" : "Aftermarket")].filter(Boolean).join(" · ")} ·{" "}
              <Badge color={r.confidence === "high" ? "green" : r.confidence === "medium" ? "yellow" : "gray"}>{r.confidence} confidence</Badge>
            </div>
          </div>
          {r.caution && <Alert kind="warning">{r.caution}</Alert>}
          {r.interchange_numbers.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Interchange numbers</div>
              <div className="flex flex-wrap gap-1.5">
                {r.interchange_numbers.map((n) => (
                  <button
                    key={n.number}
                    onClick={() => onSearch(n.number)}
                    title={`${SOURCE[n.source] ?? n.source}, ${n.confidence} confidence - click to search`}
                    className="rounded-md border border-slate-200 px-2 py-0.5 text-xs hover:border-brand-400 hover:text-brand-700"
                  >
                    {n.number}
                    {n.brand && <span className="text-slate-400"> {n.brand}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}
          {r.fitment.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Fitment</div>
              <table className="min-w-full">
                <tbody className="divide-y divide-slate-100">
                  {r.fitment.map((f, i) => (
                    <tr key={i}>
                      <td className="py-1 pr-2 font-medium">
                        {f.make} {f.model}
                      </td>
                      <td className="py-1 pr-2">{f.years}</td>
                      <td className="py-1 pr-2 text-xs text-slate-500">{f.notes}</td>
                      <td className="py-1 text-right">
                        <Badge color={f.source === "knowledge" ? "yellow" : "blue"}>{SOURCE[f.source] ?? f.source}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {r.customer_answer && (
            <div className="rounded-md bg-slate-50 p-3">
              <div className="mb-1 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
                Suggested reply
                <button onClick={() => copy(r.customer_answer)} className="inline-flex items-center gap-1 normal-case text-brand-700">
                  <Copy className="h-3 w-3" /> Copy
                </button>
              </div>
              {r.customer_answer}
            </div>
          )}
          {research!.references.length > 0 && (
            <div className="text-xs text-slate-500">
              Based on:{" "}
              {research!.references.map((x, i) => (
                <span key={x.itemId}>
                  {i > 0 && ", "}
                  <a href={x.url} target="_blank" rel="noreferrer" className="underline hover:text-brand-700" title={x.title}>
                    listing {i + 1}
                  </a>{" "}
                  ({x.rowCount} vehicles)
                </span>
              ))}
            </div>
          )}
          <div className="text-xs text-slate-400">
            Researched {timeAgo(research!.updatedAt)} · ${research!.costUsd.toFixed(3)}
          </div>
        </div>
      )}
    </Card>
  );
}
