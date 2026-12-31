"use client";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Banknote,
  Check,
  Copy,
  CopyPlus,
  FileText,
  MessageCircle,
  PackageSearch,
  Plus,
  Printer,
  Receipt,
  Search,
  Trash2,
  Truck,
  User,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { QuoteDocument } from "@/components/quotes/QuoteDocument";
import { toast } from "@/components/toast";
import { Badge, Button, Card, Loading, Spinner } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { SearchResult } from "@/lib/master";
import { useMe } from "@/lib/me";
import {
  CONDITION_TYPES,
  CONDITIONS,
  emptyItem,
  fmt,
  followUpMessage,
  liveTotals,
  PAID_HOW,
  quoteMessage,
  QUOTE_STATUSES,
  statusOf,
  thankYouMessage,
  waLink,
  WARRANTIES,
  type Quote,
  type QuoteItem,
  type QuoteSettings,
} from "@/lib/quotes";

const CURRENCIES = ["AED", "SAR", "QAR", "OMR", "KWD", "BHD", "USD", "EUR", "GBP"];

/** the fields the builder edits (status and numbers change through their own actions) */
const editable = (q: Quote) => ({
  customer: q.customer,
  vehicle: q.vehicle,
  items: q.items,
  currency: q.currency,
  vatMode: q.vatMode,
  vatRate: q.vatRate,
  discount: q.discount,
  delivery: q.delivery,
  payment: q.payment,
  validityDays: q.validityDays,
  notes: q.notes,
});

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { key: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-0.5">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          onClick={() => onChange(o.key)}
          className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${value === o.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const Field = ({ label, children, className }: { label: string; children: ReactNode; className?: string }) => (
  <label className={`block ${className ?? ""}`}>
    <span className="label">{label}</span>
    {children}
  </label>
);

const num = (v: string) => (v === "" ? 0 : Math.max(0, Number(v) || 0));

export default function QuoteBuilderPage() {
  const { quoteId } = useParams<{ quoteId: string }>();
  const router = useRouter();
  const { data, error, mutate } = useSWR<{ quote: Quote; settings: QuoteSettings }>(`/quotes/${quoteId}`, fetcher, { revalidateOnFocus: false });
  const [q, setQ] = useState<Quote | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [busy, setBusy] = useState("");
  const [view, setView] = useState<"quote" | "invoice">("quote");
  const latest = useRef<Quote | null>(null);
  const savingP = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (data && !q) {
      setQ(data.quote);
      latest.current = data.quote;
      if (data.quote.invoiceNumber) setView("invoice");
    }
  }, [data, q]);

  /** keep what the server decided (numbers, status, dates) without touching the fields being typed in */
  const merge = useCallback((server: Quote) => {
    setQ((cur) =>
      cur
        ? {
            ...cur,
            number: server.number,
            invoiceNumber: server.invoiceNumber,
            status: server.status,
            sentAt: server.sentAt,
            invoicedAt: server.invoicedAt,
            paidAt: server.paidAt,
            paidHow: server.paidHow,
            updatedAt: server.updatedAt,
          }
        : server,
    );
  }, []);

  const save = useCallback(async () => {
    const cur = latest.current;
    if (!cur) return;
    setSaveState("saving");
    const run = (async () => {
      try {
        const r = await api<{ quote: Quote }>(`/quotes/${quoteId}`, { method: "PATCH", body: editable(cur) });
        merge(r.quote);
        setSaveState(latest.current === cur ? "saved" : "dirty");
      } catch (e: any) {
        setSaveState("error");
        toast.error(`Not saved: ${e.message}`);
      }
    })();
    savingP.current = run;
    await run;
  }, [quoteId, merge]);

  // autosave a moment after the last change
  useEffect(() => {
    if (saveState !== "dirty") return;
    const t = setTimeout(save, 900);
    return () => clearTimeout(t);
  }, [q, saveState, save]);

  const flush = async () => {
    if (savingP.current) await savingP.current;
    if (saveState === "dirty" || saveState === "error") await save();
  };

  const update = (fn: (d: Quote) => Quote) => {
    setQ((cur) => {
      if (!cur) return cur;
      const next = fn(cur);
      latest.current = next;
      return next;
    });
    setSaveState("dirty");
  };

  const { admin } = useMe();
  if (error) return <div className="text-sm text-rose-600">{error.status === 404 ? "This quotation doesn't exist (or was deleted)." : error.message}</div>;
  if (!q || !data) return <Loading />;
  const s = data.settings;
  const t = liveTotals(q);
  const st = statusOf(q.status);
  const setItem = (i: number, patch: Partial<QuoteItem>) => update((d) => ({ ...d, items: d.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) }));
  const moveItem = (i: number, by: number) =>
    update((d) => {
      const items = [...d.items];
      const [it] = items.splice(i, 1);
      items.splice(i + by, 0, it);
      return { ...d, items };
    });

  const action = async (name: string, path: string, body: unknown = {}) => {
    setBusy(name);
    try {
      await flush();
      const r = await api<{ quote: Quote }>(`/quotes/${quoteId}/${path}`, { body });
      merge(r.quote);
      mutate();
      return r.quote;
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const setStatus = async (status: string) => {
    setBusy("status");
    try {
      await flush();
      const r = await api<{ quote: Quote }>(`/quotes/${quoteId}`, { method: "PATCH", body: { status } });
      merge(r.quote);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const openPrint = async (kind: "quote" | "invoice") => {
    await flush();
    window.open(`/print/quotes/${quoteId}?doc=${kind}&print=1`, "_blank", "noopener");
  };
  const makeInvoice = async () => {
    const r = await action("invoice", "invoice");
    if (r) {
      setView("invoice");
      toast.success(`Tax invoice ${r.invoiceNumber} ready`);
    }
  };
  const markPaid = async (how: string) => {
    const r = await action("paid", "paid", { how });
    if (r) {
      setView("invoice");
      toast.success(how ? `Marked paid (${PAID_HOW[how]})` : "Marked as not paid");
    }
  };
  const duplicate = async () => {
    const r = await action("dup", "duplicate");
    if (r) router.push(`/quotes/${r.id}`);
  };
  const remove = async () => {
    if (!(await confirmDialog(`Delete quotation ${q.number}?`, { confirmLabel: "Delete", danger: true }))) return;
    try {
      await api(`/quotes/${quoteId}`, { method: "DELETE" });
      toast.success("Quotation deleted");
      router.push("/quotes");
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <div>
      {/* top bar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/quotes" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900" aria-label="All quotations">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">{q.number}</h1>
              {q.invoiceNumber && <span className="text-sm text-slate-500">· {q.invoiceNumber}</span>}
              <Badge color={st.color}>{st.label}</Badge>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
              {saveState === "saving" ? (
                <>
                  <Spinner className="h-3 w-3" /> Saving…
                </>
              ) : saveState === "dirty" ? (
                "Unsaved changes…"
              ) : saveState === "error" ? (
                <button className="text-rose-600 underline" onClick={save}>
                  Not saved: try again
                </button>
              ) : (
                <>
                  <Check className="h-3 w-3 text-emerald-600" /> Saved{q.createdBy ? ` · by ${q.createdBy}` : ""}
                </>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="input w-auto py-1.5 text-xs"
            value={q.status}
            disabled={busy === "status"}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Status"
          >
            {QUOTE_STATUSES.map((x) => (
              <option key={x.key} value={x.key} disabled={(x.key === "paid" || x.key === "invoiced") && !q.invoiceNumber}>
                {x.label}
              </option>
            ))}
          </select>
          <Button variant="secondary" size="sm" onClick={() => openPrint("quote")}>
            <Printer className="h-4 w-4" /> Quotation PDF
          </Button>
          {q.invoiceNumber ? (
            <Button variant="secondary" size="sm" onClick={() => openPrint("invoice")}>
              <Receipt className="h-4 w-4" /> Invoice PDF
            </Button>
          ) : (
            <Button size="sm" onClick={makeInvoice} loading={busy === "invoice"} disabled={!q.items.length}>
              <Receipt className="h-4 w-4" /> Make tax invoice
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={duplicate} loading={busy === "dup"} title="Same customer and parts, new number">
            <CopyPlus className="h-4 w-4" /> Duplicate
          </Button>
          {admin && !q.invoiceNumber && (
            <Button variant="ghost" size="sm" onClick={remove} title="Delete">
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_540px]">
        {/* ---------------------------------------------------------- form */}
        <div className="grid min-w-0 content-start gap-6">
          <Card title="Customer & vehicle" icon={User}>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Name">
                <input className="input" maxLength={120} value={q.customer.name} onChange={(e) => update((d) => ({ ...d, customer: { ...d.customer, name: e.target.value } }))} />
              </Field>
              <Field label="Phone / WhatsApp">
                <input className="input" maxLength={40} value={q.customer.phone} onChange={(e) => update((d) => ({ ...d, customer: { ...d.customer, phone: e.target.value } }))} />
              </Field>
              <Field label="Email">
                <input className="input" type="email" maxLength={120} value={q.customer.email} onChange={(e) => update((d) => ({ ...d, customer: { ...d.customer, email: e.target.value } }))} />
              </Field>
              <Field label="Company">
                <input className="input" maxLength={160} value={q.customer.company} onChange={(e) => update((d) => ({ ...d, customer: { ...d.customer, company: e.target.value } }))} />
              </Field>
              <Field label="Customer TRN">
                <input className="input" maxLength={40} value={q.customer.trn} onChange={(e) => update((d) => ({ ...d, customer: { ...d.customer, trn: e.target.value } }))} />
              </Field>
              <Field label="Address">
                <input className="input" maxLength={500} value={q.customer.address} onChange={(e) => update((d) => ({ ...d, customer: { ...d.customer, address: e.target.value } }))} />
              </Field>
            </div>
            <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-4">
              <Field label="Make">
                <input className="input" maxLength={60} placeholder="Toyota" value={q.vehicle.make} onChange={(e) => update((d) => ({ ...d, vehicle: { ...d.vehicle, make: e.target.value } }))} />
              </Field>
              <Field label="Model">
                <input className="input" maxLength={60} placeholder="Land Cruiser" value={q.vehicle.model} onChange={(e) => update((d) => ({ ...d, vehicle: { ...d.vehicle, model: e.target.value } }))} />
              </Field>
              <Field label="Year">
                <input
                  className="input"
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="2018"
                  value={q.vehicle.year}
                  onChange={(e) => update((d) => ({ ...d, vehicle: { ...d.vehicle, year: e.target.value.replace(/\D/g, "") } }))}
                />
              </Field>
              <Field label="VIN">
                <input
                  className="input uppercase"
                  maxLength={17}
                  value={q.vehicle.vin}
                  onChange={(e) => update((d) => ({ ...d, vehicle: { ...d.vehicle, vin: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") } }))}
                />
              </Field>
            </div>
          </Card>

          <Card
            title="Parts"
            subtitle={`${q.items.length} ${q.items.length === 1 ? "part" : "parts"} · ${fmt(t.total, q.currency)}`}
            icon={PackageSearch}
            bodyClassName="p-0"
            actions={
              <Button variant="secondary" size="sm" onClick={() => update((d) => ({ ...d, items: [...d.items, emptyItem()] }))} disabled={q.items.length >= 100}>
                <Plus className="h-4 w-4" /> Add part
              </Button>
            }
          >
            <StockPicker
              currency={q.currency}
              vehicle={[q.vehicle.year, q.vehicle.make, q.vehicle.model].filter(Boolean).join(" ")}
              onPick={(it) => update((d) => ({ ...d, items: [...d.items.filter((x) => x.description || x.partNumber || x.unitPrice), it] }))}
            />
            {q.items.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-slate-500">Search our stock above, or press “Add part” to type one in.</div>
            ) : (
              <ol className="divide-y divide-slate-100">
                {q.items.map((it, i) => (
                  <li key={i} className="grid gap-3 px-5 py-4">
                    <div className="flex items-start gap-3">
                      <span className="mt-2 w-5 shrink-0 text-right text-xs font-semibold text-slate-400">{i + 1}</span>
                      <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-6">
                        <Field label="Part" className="sm:col-span-4">
                          <input className="input" maxLength={500} placeholder="e.g. Front left headlight" value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} />
                        </Field>
                        <Field label="Part number" className="sm:col-span-2">
                          <input className="input" maxLength={80} value={it.partNumber} onChange={(e) => setItem(i, { partNumber: e.target.value })} />
                        </Field>
                        <Field label="Brand">
                          <input className="input" maxLength={80} placeholder="Toyota" value={it.brand} onChange={(e) => setItem(i, { brand: e.target.value })} />
                        </Field>
                        <Field label="Condition">
                          <select className="input" value={it.condition} onChange={(e) => setItem(i, { condition: e.target.value, conditionType: "" })}>
                            <option value="">—</option>
                            {CONDITIONS.map((c) => (
                              <option key={c}>{c}</option>
                            ))}
                          </select>
                        </Field>
                        <Field label="Type" className="sm:col-span-2">
                          <select className="input" value={it.conditionType} onChange={(e) => setItem(i, { conditionType: e.target.value })} disabled={!it.condition}>
                            <option value="">—</option>
                            {(CONDITION_TYPES[it.condition] ?? []).map((c) => (
                              <option key={c}>{c}</option>
                            ))}
                          </select>
                        </Field>
                        <Field label="Warranty" className="sm:col-span-2">
                          <input className="input" list="qb-warranties" maxLength={120} value={it.warranty} onChange={(e) => setItem(i, { warranty: e.target.value })} />
                        </Field>
                        <Field label="Qty">
                          <input className="input num" type="number" min={0} step="1" value={it.qty} onChange={(e) => setItem(i, { qty: num(e.target.value) })} />
                        </Field>
                        <Field label={`Unit price${q.vatMode === "included" ? " incl. VAT" : q.vatMode === "add" ? " excl. VAT" : ""}`} className="sm:col-span-2">
                          <input className="input num" type="number" min={0} step="0.01" value={it.unitPrice || ""} placeholder="0.00" onChange={(e) => setItem(i, { unitPrice: num(e.target.value) })} />
                        </Field>
                        <div className="flex flex-col justify-end sm:col-span-3">
                          <div className="pb-2 text-right text-sm">
                            <span className="text-slate-500">Line total </span>
                            <span className="font-semibold tabular-nums text-slate-900">{fmt(t.lines[i]?.gross ?? 0, q.currency)}</span>
                            {it.source && <div className="truncate text-xs text-slate-400" title={it.source}>From {it.source}</div>}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1 pt-6">
                        <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30" disabled={i === 0} onClick={() => moveItem(i, -1)} aria-label="Move up">
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30" disabled={i === q.items.length - 1} onClick={() => moveItem(i, 1)} aria-label="Move down">
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => update((d) => ({ ...d, items: d.items.filter((_, j) => j !== i) }))} aria-label="Remove part">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <datalist id="qb-warranties">
              {WARRANTIES.filter(Boolean).map((w) => (
                <option key={w} value={w} />
              ))}
            </datalist>
          </Card>

          <Card title="Pricing" icon={Banknote}>
            <div className="grid gap-4 sm:grid-cols-4">
              <Field label="VAT" className="sm:col-span-4">
                <Segmented
                  value={q.vatMode}
                  onChange={(v) => update((d) => ({ ...d, vatMode: v }))}
                  options={[
                    { key: "add", label: `+ ${q.vatRate}% VAT on top` },
                    { key: "included", label: "Prices include VAT" },
                    { key: "none", label: "No VAT (export)" },
                  ]}
                />
              </Field>
              <Field label="Currency">
                <select className="input" value={q.currency} onChange={(e) => update((d) => ({ ...d, currency: e.target.value }))}>
                  {CURRENCIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="VAT %">
                <input className="input num" type="number" min={0} max={30} step="0.5" disabled={q.vatMode === "none"} value={q.vatRate} onChange={(e) => update((d) => ({ ...d, vatRate: Math.min(30, num(e.target.value)) }))} />
              </Field>
              <Field label="Discount">
                <input className="input num" type="number" min={0} step="0.01" placeholder="0.00" value={q.discount || ""} onChange={(e) => update((d) => ({ ...d, discount: num(e.target.value) }))} />
              </Field>
              <Field label="Valid for (working days)">
                <input className="input num" type="number" min={0} max={365} value={q.validityDays} onChange={(e) => update((d) => ({ ...d, validityDays: Math.min(365, Math.round(num(e.target.value))) }))} />
              </Field>
            </div>
            <dl className="mt-4 grid gap-1 rounded-lg bg-slate-50 p-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">Parts{q.vatMode !== "none" ? " excl. VAT" : ""}</dt>
                <dd className="tabular-nums">{fmt(t.itemsNet, q.currency)}</dd>
              </div>
              {t.discountNet > 0 && (
                <div className="flex justify-between">
                  <dt className="text-slate-500">Discount</dt>
                  <dd className="tabular-nums">− {fmt(t.discountNet, q.currency)}</dd>
                </div>
              )}
              {q.delivery.method === "ship" && (
                <div className="flex justify-between">
                  <dt className="text-slate-500">Delivery</dt>
                  <dd className="tabular-nums">{q.delivery.cost === null ? "Ask for location" : fmt(t.shippingNet, q.currency)}</dd>
                </div>
              )}
              {q.vatMode !== "none" && (
                <div className="flex justify-between">
                  <dt className="text-slate-500">VAT {q.vatRate}%</dt>
                  <dd className="tabular-nums">{fmt(t.vat, q.currency)}</dd>
                </div>
              )}
              <div className="mt-1 flex justify-between border-t border-slate-200 pt-2 text-base font-semibold text-slate-900">
                <dt>Total</dt>
                <dd className="tabular-nums">{fmt(t.total, q.currency)}</dd>
              </div>
              <div className="text-right text-xs italic text-slate-500">{t.inWords}</div>
            </dl>
          </Card>

          <Card title="Delivery & payment" icon={Truck}>
            <div className="grid gap-5">
              <div className="flex flex-wrap items-end gap-4">
                <Field label="Delivery">
                  <Segmented
                    value={q.delivery.method}
                    onChange={(v) => update((d) => ({ ...d, delivery: { ...d.delivery, method: v }, payment: { ...d.payment, method: v === "pickup" && d.payment.method === "cod" ? "pickup" : v === "ship" && d.payment.method === "pickup" ? "cod" : d.payment.method } }))}
                    options={[
                      { key: "ship", label: "Ship to customer" },
                      { key: "pickup", label: "Self pickup" },
                    ]}
                  />
                </Field>
                {q.delivery.method === "ship" && (
                  <>
                    <Field label="Delivery charge">
                      <input
                        className="input num w-36"
                        type="number"
                        min={0}
                        step="0.01"
                        disabled={q.delivery.cost === null}
                        placeholder={q.delivery.cost === null ? "—" : "0 = free"}
                        value={q.delivery.cost ?? ""}
                        onChange={(e) => update((d) => ({ ...d, delivery: { ...d.delivery, cost: num(e.target.value) } }))}
                      />
                    </Field>
                    <label className="flex items-center gap-2 pb-2 text-sm text-slate-600">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-slate-300"
                        checked={q.delivery.cost === null}
                        onChange={(e) => update((d) => ({ ...d, delivery: { ...d.delivery, cost: e.target.checked ? null : 0 } }))}
                      />
                      Ask the customer to share their location
                    </label>
                  </>
                )}
              </div>
              {q.delivery.method === "ship" ? (
                <Field label="Delivery address">
                  <textarea className="input" rows={2} maxLength={500} value={q.delivery.address} onChange={(e) => update((d) => ({ ...d, delivery: { ...d.delivery, address: e.target.value } }))} />
                </Field>
              ) : (
                <p className="text-sm text-slate-500">
                  Pickup from: <span className="whitespace-pre-line text-slate-700">{s.address}</span>
                  {admin && !s.mapLink && (
                    <>
                      {" "}
                      · <Link className="text-brand-600 hover:underline" href="/quotes/settings">add a map link</Link>
                    </>
                  )}
                </p>
              )}
              <div className="flex flex-wrap items-end gap-4">
                <Field label="Payment">
                  <Segmented
                    value={q.payment.method}
                    onChange={(v) => update((d) => ({ ...d, payment: { ...d.payment, method: v } }))}
                    options={[
                      { key: "link", label: "Payment link" },
                      ...(q.delivery.method === "ship" ? [{ key: "cod" as const, label: "Cash on delivery" }] : [{ key: "pickup" as const, label: "Pay at pickup" }]),
                      { key: "transfer", label: "Bank transfer" },
                    ]}
                  />
                </Field>
                {q.payment.method === "link" && (
                  <Field label="Payment link" className="min-w-[16rem] flex-1">
                    <input className="input" maxLength={1000} placeholder="https://…" value={q.payment.link} onChange={(e) => update((d) => ({ ...d, payment: { ...d.payment, link: e.target.value.trim() } }))} />
                  </Field>
                )}
                {q.payment.method === "transfer" && !(s.bank.iban || s.bank.accountNumber) && (
                  <p className="pb-2 text-sm text-amber-700">
                    No bank details yet: {admin ? <Link className="underline" href="/quotes/settings">add them in Company details</Link> : "ask an admin to add them"}.
                  </p>
                )}
              </div>
            </div>
          </Card>

          <Card title="Notes on the quotation" icon={FileText}>
            <textarea
              className="input"
              rows={3}
              maxLength={4000}
              placeholder="Anything the customer should know (shown on the PDF)"
              value={q.notes}
              onChange={(e) => update((d) => ({ ...d, notes: e.target.value }))}
            />
          </Card>
        </div>

        {/* ---------------------------------------------------------- preview + send */}
        <div className="grid min-w-0 content-start gap-6 2xl:sticky 2xl:top-4">
          <Card
            title="Preview"
            bodyClassName="bg-[#F3F1EC] p-3"
            actions={
              q.invoiceNumber ? (
                <Segmented
                  value={view}
                  onChange={setView}
                  options={[
                    { key: "quote", label: "Quotation" },
                    { key: "invoice", label: "Tax invoice" },
                  ]}
                />
              ) : undefined
            }
          >
            <div className="overflow-hidden rounded shadow-sm">
              <div style={{ zoom: 0.6 }} className="pointer-events-none select-none">
                <QuoteDocument quote={q} settings={s} kind={view} />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => openPrint(view)}>
                <Printer className="h-4 w-4" /> Print / save as PDF
              </Button>
            </div>
          </Card>

          <Card title="Send on WhatsApp" icon={MessageCircle} subtitle={q.customer.phone ? `To ${q.customer.phone}` : "Add the customer's phone to open WhatsApp"}>
            <div className="grid gap-3">
              <MessageRow
                label="Quotation"
                text={quoteMessage(q, s)}
                phone={q.customer.phone}
                onSent={() => (q.status === "draft" ? setStatus("sent") : undefined)}
                hint="Attach the PDF in WhatsApp after it opens"
              />
              <MessageRow label="Follow-up" text={followUpMessage(q, s)} phone={q.customer.phone} />
              {q.status === "paid" && <MessageRow label="Thank you (paid)" text={thankYouMessage(q, s)} phone={q.customer.phone} />}
            </div>
          </Card>

          <Card title="Payment" icon={Receipt}>
            {q.status === "paid" ? (
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <span>
                  <Badge color="green">Paid</Badge> <span className="ml-1 text-slate-600">{PAID_HOW[q.paidHow] ?? ""}</span>
                </span>
                <Button variant="ghost" size="sm" onClick={() => markPaid("")} loading={busy === "paid"}>
                  Undo
                </Button>
              </div>
            ) : (
              <div className="grid gap-2">
                <p className="text-sm text-slate-500">When the customer pays, mark it here: the tax invoice gets its number and a PAID stamp.</p>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(PAID_HOW).map(([k, label]) => (
                    <Button key={k} variant="secondary" size="sm" onClick={() => markPaid(k)} loading={busy === "paid"} disabled={!q.items.length}>
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function MessageRow({ label, text, phone, onSent, hint }: { label: string; text: string; phone: string; onSent?: () => void; hint?: string }) {
  const [open, setOpen] = useState(false);
  const link = waLink(phone, text);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} message copied`);
      onSent?.();
    } catch {
      toast.error("Couldn't copy: select the text and copy it");
      setOpen(true);
    }
  };
  return (
    <div className="rounded-lg border border-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button className="text-sm font-medium text-slate-800 hover:underline" onClick={() => setOpen((v) => !v)}>
          {label} message
        </button>
        <div className="flex gap-1.5">
          <Button variant="ghost" size="sm" onClick={copy}>
            <Copy className="h-3.5 w-3.5" /> Copy
          </Button>
          {link && (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onSent?.()}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
            </a>
          )}
        </div>
      </div>
      {open && <pre className="max-h-64 overflow-auto whitespace-pre-wrap border-t border-slate-100 bg-slate-50 px-3 py-2 font-sans text-xs text-slate-700">{text}</pre>}
      {hint && !open && <div className="px-3 pb-2 text-xs text-slate-400">{hint}</div>}
    </div>
  );
}

/** search Master Inventory (our eBay listings + vendor sheets) and add a part with its details filled in */
function StockPicker({ onPick, currency, vehicle }: { onPick: (it: QuoteItem) => void; currency: string; vehicle: string }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams({ q: query });
  if (vehicle) params.set("vehicle", vehicle);
  const { data, isLoading, error } = useSWR<SearchResult>(query.length >= 3 ? `/master/search?${params}` : null, fetcher, { revalidateOnFocus: false });
  const cond = (c: string) => (/used/i.test(c) ? "Used" : /refurb|reman/i.test(c) ? "Refurbished" : /new/i.test(c) ? "New" : "");
  const pick = (it: QuoteItem) => {
    onPick(it);
    setQ("");
    setQuery("");
  };
  const rows = [
    ...(data?.listings ?? [])
      .filter((l) => l.quantity === null || l.quantity > 0)
      .slice(0, 6)
      .map((l) => ({
        key: `e${l.storeId}${l.itemId}`,
        title: l.title,
        meta: [l.partNumbers[0], l.condition, `eBay · ${l.storeName}`].filter(Boolean).join(" · "),
        price: `${l.currency} ${l.price.toFixed(2)}`,
        fits: l.fits,
        item: {
          ...emptyItem(),
          description: l.title,
          partNumber: l.partNumbers[0] ?? "",
          brand: l.brand,
          condition: cond(l.condition),
          unitPrice: l.currency === currency ? l.price : 0,
          source: `eBay ${l.storeName} #${l.itemId}${l.currency !== currency ? ` (${l.currency} ${l.price.toFixed(2)})` : ""}`,
        },
      })),
    ...(data?.vendorItems ?? [])
      .filter((v) => v.inStock !== false)
      .slice(0, 6)
      .map((v) => ({
        key: `v${v.id}`,
        title: v.title || v.partNumber,
        meta: [v.partNumber, v.condition, `${v.vendorName}${v.supplier ? ` · ${v.supplier}` : ""}`, v.leadTimeDays ? `${v.leadTimeDays}d lead time` : ""].filter(Boolean).join(" · "),
        price: v.price !== null ? `${v.price.toFixed(2)}` : v.cost !== null ? `cost ${v.cost.toFixed(2)}` : "",
        fits: v.fits,
        item: {
          ...emptyItem(),
          description: v.title || v.partNumber,
          partNumber: v.partNumber,
          brand: v.brand,
          condition: cond(v.condition),
          unitPrice: v.price ?? 0,
          source: `${v.vendorName}${v.supplier ? ` / ${v.supplier}` : ""}${v.cost !== null ? ` (cost ${v.cost.toFixed(2)})` : ""}`,
        },
      })),
  ];
  return (
    <div className="border-b border-slate-100 bg-slate-50/60 px-5 py-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input className="input pl-9" placeholder="Add from stock: part number or part name (eBay listings + vendors)" value={q} onChange={(e) => setQ(e.target.value)} />
        {isLoading && <Spinner className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2" />}
      </div>
      {query.length >= 3 && data && (
        <div className="mt-2 max-h-80 overflow-auto rounded-lg border border-slate-200 bg-white">
          {rows.length === 0 ? (
            <div className="px-3 py-3 text-sm text-slate-500">Nothing in stock for “{query}”. Press “Add part” to type it in.</div>
          ) : (
            rows.map((r) => (
              <button key={r.key} className="flex w-full items-start justify-between gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-brand-50/50" onClick={() => pick(r.item)}>
                <span className="min-w-0">
                  <span className="block truncate text-sm text-slate-900">{r.title}</span>
                  <span className="block truncate text-xs text-slate-500">
                    {r.meta}
                    {r.fits === true && <span className="ml-1 text-emerald-700">· fits {vehicle}</span>}
                    {r.fits === false && <span className="ml-1 text-rose-600">· not listed for {vehicle}</span>}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-sm tabular-nums text-slate-700">
                  {r.price}
                  <Plus className="h-4 w-4 text-brand-600" />
                </span>
              </button>
            ))
          )}
        </div>
      )}
      {error && <div className="mt-2 text-xs text-rose-600">{error.message}</div>}
    </div>
  );
}

