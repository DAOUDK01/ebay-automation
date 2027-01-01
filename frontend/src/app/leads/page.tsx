"use client";
import { ExternalLink, FileText, Loader2, MessageCircle, Plus, RefreshCw, Sparkles, Trash2, UserPlus, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { DeliveryWarning } from "@/components/leads/DeliveryWarning";
import { CallButton } from "@/components/phone/CallButton";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Pagination, Spinner, cx } from "@/components/ui";
import { api, dateTime, fetcher, money, openedChat, timeAgo } from "@/lib/api";
import { AVAIL, LEAD_STATUSES, type Availability, type Lead, type LeadMessage, type LeadSettings, type Match } from "@/lib/leads";
import { useMe } from "@/lib/me";

interface ListResponse {
  leads: Lead[];
  total: number;
  page: number;
  pageSize: number;
  open: Partial<Record<Availability, number>>;
}

const carText = (l: Lead) => [l.car.year, l.car.make, l.car.model].filter(Boolean).join(" ");
const who = (l: Lead) => l.name || (l.waId ? `+${l.waId}` : "Customer");

export default function LeadsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <Leads />
    </Suspense>
  );
}

function Leads() {
  const router = useRouter();
  const params = useSearchParams();
  const selected = params.get("id") ?? "";
  const { admin } = useMe();
  const [status, setStatus] = useState(params.get("status") ?? "open"); // "?status=new&assignee=Ali" from their dashboard
  const [availability, setAvailability] = useState("");
  const [assignee, setAssignee] = useState(params.get("assignee") ?? "");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const qs = new URLSearchParams({ status, availability, assignee, q: search, page: String(page) });
  const { data, error, mutate } = useSWR<ListResponse>(`/leads?${qs}`, fetcher, { refreshInterval: 15_000, keepPreviousData: true });
  const { data: st } = useSWR<{ settings: LeadSettings }>("/leads/settings", fetcher, { refreshInterval: 60_000 });
  const team = st?.settings.team ?? [];
  const select = (id: string) => router.replace(id ? `/leads?id=${id}` : "/leads", { scroll: false });
  const tiles: Availability[] = ["in_stock", "vendor", "possible", "not_found", "unknown"];

  return (
    <div className="space-y-4">
      {admin && st && !st.settings.lastWebhookAt && (
        <Alert kind="info">
          No WhatsApp message has arrived yet. Add the webhook address from <Link href="/leads/settings" className="font-medium underline">WATI &amp; team</Link> in WATI.
        </Alert>
      )}
      {st && <DeliveryWarning s={st.settings} link={admin} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {tiles.map((t) => (
          <button
            key={t}
            onClick={() => (setAvailability(availability === t ? "" : t), setStatus("open"), setPage(1))}
            className={cx(
              "flex items-center gap-3 rounded-lg border bg-white px-4 py-3 text-left shadow-sm transition",
              availability === t ? "border-brand-500 ring-1 ring-brand-500" : "border-slate-200 hover:border-slate-300",
            )}
          >
            <span className={cx("h-3 w-3 shrink-0 rounded-full", AVAIL[t].dot)} />
            <span>
              <span className="block text-xl font-semibold text-slate-900">{data?.open[t] ?? 0}</span>
              <span className="text-xs text-slate-500">{AVAIL[t].tile} · open</span>
            </span>
          </button>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <Card
          title={`Leads${data ? ` (${data.total.toLocaleString()})` : ""}`}
          actions={
            <Button size="sm" variant="secondary" onClick={() => setAdding(!adding)}>
              <Plus className="h-3.5 w-3.5" /> Add by hand
            </Button>
          }
        >
          {adding && (
            <AddLead
              onAdded={(l) => {
                setAdding(false);
                mutate();
                select(l.id);
              }}
              onCancel={() => setAdding(false)}
            />
          )}
          <form
            className="mb-3 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(q);
              setPage(1);
            }}
          >
            <input className="input min-w-0 flex-1" placeholder="Customer, car, part, VIN…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="input w-auto" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
              <option value="open">Open</option>
              <option value="">All</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <select className="input w-auto" value={assignee} onChange={(e) => (setAssignee(e.target.value), setPage(1))}>
              <option value="">Anyone</option>
              <option value="-">Unassigned</option>
              {[...new Set([...team, ...(assignee && assignee !== "-" ? [assignee] : [])])].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </form>
          {error && <Alert>{error.message}</Alert>}
          {!data ? (
            <Spinner />
          ) : !data.leads.length ? (
            <Empty title="No leads here">{search || availability || status !== "open" ? "Try other filters." : "WhatsApp part requests show up here."}</Empty>
          ) : (
            <>
              <ul className="-mx-5 divide-y divide-slate-100 border-y border-slate-100">
                {data.leads.map((l) => (
                  <li key={l.id}>
                    <button
                      onClick={() => select(l.id)}
                      className={cx("block w-full border-l-4 px-4 py-3 text-left hover:bg-slate-50", AVAIL[l.availability].row, selected === l.id && "bg-brand-50/60")}
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-slate-900">{who(l)}</span>
                        {l.unread > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] font-semibold text-white">{l.unread}</span>}
                        <span className="ml-auto shrink-0 text-xs text-slate-400">{timeAgo(l.lastMessageAt)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-sm text-slate-700">
                        {l.partDescription || l.partNumbers.join(", ") || <span className="text-slate-400">{l.lastMessage || "—"}</span>}
                        {carText(l) && <span className="text-slate-500"> · {carText(l)}</span>}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {l.analyzing ? (
                          <Badge>
                            <Loader2 className="mr-1 h-3 w-3 animate-spin" /> checking…
                          </Badge>
                        ) : (
                          <Badge color={AVAIL[l.availability].color}>{AVAIL[l.availability].label}</Badge>
                        )}
                        <span className="ml-auto text-xs text-slate-500">
                          {LEAD_STATUSES.find((s) => s.key === l.status)?.label}
                          {l.assignee ? ` · ${l.assignee}` : ""}
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
            </>
          )}
        </Card>

        {selected ? (
          <LeadDetail key={selected} id={selected} team={team} onChanged={() => mutate()} onClose={() => select("")} />
        ) : (
          <Card>
            <Empty title="Pick a lead">The car, the parts asked for and what we have in stock show here.</Empty>
          </Card>
        )}
      </div>
    </div>
  );
}

function AddLead({ onAdded, onCancel }: { onAdded: (l: Lead) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { lead } = await api<{ lead: Lead }>("/leads", { body: { name, phone, text } });
      toast.success("Lead added and checked");
      onAdded(lead);
    } catch (err: any) {
      toast.error(err.message);
      setBusy(false);
    }
  }
  return (
    <form onSubmit={add} className="mb-4 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <input className="input" placeholder="Customer name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input" placeholder="Phone (optional)" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </div>
      <textarea className="input" rows={3} required placeholder="What they asked for, e.g. front right headlight for a 2015 Nissan Sunny" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={!text.trim()}>
          Add and check
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function LeadDetail({ id, team, onChanged, onClose }: { id: string; team: string[]; onChanged: () => void; onClose: () => void }) {
  const router = useRouter();
  const { data, error, mutate } = useSWR<{ lead: Lead; messages: LeadMessage[] }>(`/leads/${id}`, fetcher, { refreshInterval: 15_000 });
  const { admin } = useMe();
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (data?.lead) onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.lead.id]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!data)
    return (
      <Card>
        <Spinner />
      </Card>
    );
  const l = data.lead;
  const value = (k: string, current: string) => edit[k] ?? current;
  const dirty = Object.keys(edit).length > 0;

  async function patch(body: object, ok?: string) {
    setBusy("patch");
    try {
      const r = await api<{ lead: Lead }>(`/leads/${id}`, { method: "PATCH", body });
      mutate({ ...data!, lead: r.lead }, { revalidate: false });
      onChanged();
      if (ok) toast.success(ok);
      return true;
    } catch (e: any) {
      toast.error(e.message);
      return false;
    } finally {
      setBusy(null);
    }
  }
  async function saveRequest() {
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(edit)) body[k] = k === "partNumbers" ? v.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean) : v.trim();
    if (await patch(body, "Saved and checked again")) setEdit({});
  }
  async function recheck() {
    setBusy("recheck");
    try {
      const r = await api<{ lead: Lead }>(`/leads/${id}/recheck`, { body: {} });
      mutate({ ...data!, lead: r.lead }, { revalidate: false });
      onChanged();
      toast.success("Checked again");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    if (!(await confirmDialog("Delete this lead?\n\nThis can't be undone. The chat in WATI isn't affected.", { danger: true, confirmLabel: "Delete lead" }))) return;
    try {
      await api(`/leads/${id}`, { method: "DELETE" });
      toast.success("Lead deleted");
      onChanged();
      onClose();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const field = (k: string, label: string, current: string, placeholder = "") => (
    <div>
      <label className="label">{label}</label>
      <input className="input" value={value(k, current)} placeholder={placeholder} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} />
    </div>
  );

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <span className={cx("h-3 w-3 rounded-full", AVAIL[l.availability].dot)} />
          {who(l)}
          {l.waId && l.name && <span className="text-sm font-normal text-slate-500">+{l.waId}</span>}
        </span>
      }
      actions={
        <div className="flex items-center gap-1">
          {l.watiLink && (
            <a href={l.watiLink} onClick={() => openedChat(who(l))} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-emerald-700 hover:bg-emerald-50">
              <MessageCircle className="h-4 w-4" /> Open chat in WATI
            </a>
          )}
          {l.waId && <CallButton number={`+${l.waId}`} name={who(l)} />}
          <Button
            size="sm"
            variant="secondary"
            loading={busy === "quote"}
            disabled={!!busy}
            title="New quotation with this customer, car and the parts we found"
            onClick={async () => {
              setBusy("quote");
              try {
                const { quote } = await api<{ quote: { id: string } }>("/quotes", { body: { leadId: id } });
                router.push(`/quotes/${quote.id}`);
              } catch (e: any) {
                toast.error(e.message);
                setBusy(null);
              }
            }}
          >
            <FileText className="h-4 w-4" /> Make quotation
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={busy === "customer"}
            disabled={!!busy}
            title="Keep this person, their car and request in Customers"
            onClick={async () => {
              setBusy("customer");
              try {
                const r = await api<{ customer: { id: string }; created: boolean }>("/customers/from-lead", { body: { leadId: id } });
                toast.success(r.created ? "Saved to Customers" : "Already in Customers: updated");
                router.push(`/customers/${r.customer.id}`);
              } catch (e: any) {
                toast.error(e.message);
                setBusy(null);
              }
            }}
          >
            <UserPlus className="h-4 w-4" /> Save customer
          </Button>
          {admin && (
            <Button size="sm" variant="ghost" onClick={remove} aria-label="Delete lead">
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-end gap-3">
          {l.analyzing ? (
            <Badge>
              <Loader2 className="mr-1 h-3 w-3 animate-spin" /> checking…
            </Badge>
          ) : (
            <Badge color={AVAIL[l.availability].color}>{AVAIL[l.availability].label}</Badge>
          )}
          <div>
            <label className="label">Status</label>
            <select className="input w-auto" value={l.status} disabled={!!busy} onChange={(e) => patch({ status: e.target.value })}>
              {LEAD_STATUSES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Assigned to</label>
            <select className="input w-auto" value={l.assignee} disabled={!!busy} onChange={(e) => patch({ assignee: e.target.value }, e.target.value ? `Assigned to ${e.target.value}` : "Unassigned")}>
              <option value="">Nobody</option>
              {[...new Set([...team, ...(l.assignee ? [l.assignee] : [])])].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </div>
          <Button size="sm" variant="secondary" className="ml-auto" onClick={recheck} loading={busy === "recheck"} disabled={!!busy}>
            <RefreshCw className="h-3.5 w-3.5" /> Read &amp; check again
          </Button>
        </div>

        <div className={cx("rounded-lg border p-4", l.availability === "in_stock" ? "border-emerald-200 bg-emerald-50/50" : l.availability === "not_found" ? "border-rose-200 bg-rose-50/40" : "border-slate-200 bg-slate-50")}>
          <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <Sparkles className="h-3.5 w-3.5" /> AI stock check
          </div>
          {l.analyzing ? (
            <p className="text-sm text-slate-600">Waiting for the customer to finish typing, then the AI reads the messages and checks our stock.</p>
          ) : l.ai.summary ? (
            <p className="text-sm text-slate-800">{l.ai.summary}</p>
          ) : l.availability === "unknown" ? (
            <p className="text-sm text-slate-600">Not enough to check yet: no part or car named. Ask the customer in WATI, or fill in the request below.</p>
          ) : (
            <p className="text-sm text-slate-600">No summary.</p>
          )}
          {l.ai.error && <p className="mt-1 text-xs text-amber-700">{l.ai.error}</p>}
          {l.extractError && <p className="mt-1 text-xs text-amber-700">{l.extractError}</p>}
          {l.ai.checkedAt && <p className="mt-1 text-xs text-slate-400">Checked {timeAgo(l.ai.checkedAt)}</p>}
        </div>

        {l.ai.matches.length > 0 && <Matches matches={l.ai.matches} />}

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">What the customer wants (read by AI, correct it if needed)</span>
            {dirty && (
              <div className="flex gap-2">
                <Button size="sm" loading={busy === "patch"} onClick={saveRequest}>
                  Save &amp; check
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit({})}>
                  Undo
                </Button>
              </div>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            {field("make", "Make", l.car.make, "e.g. Nissan")}
            {field("model", "Model", l.car.model, "e.g. Sunny")}
            {field("year", "Year", l.car.year, "e.g. 2015")}
            {field("vin", "VIN", l.car.vin)}
            <div className="md:col-span-2">{field("partDescription", "Parts", l.partDescription, "e.g. front right headlight")}</div>
            <div className="md:col-span-2">{field("partNumbers", "Part numbers", l.partNumbers.join(", "), "if the customer sent any")}</div>
          </div>
        </div>

        <details className="rounded-lg border border-slate-200">
          <summary className="cursor-pointer px-3 py-2 text-sm text-slate-600">Customer&apos;s messages ({data.messages.length})</summary>
          <div className="max-h-72 space-y-2 overflow-y-auto border-t border-slate-100 bg-slate-50 p-3">
            {data.messages.map((m) => (
              <div key={m.id} className="rounded-md bg-white px-3 py-2 text-sm shadow-sm">
                <div className="whitespace-pre-wrap break-words">{m.text || `[${m.type}]`}</div>
                <div className="mt-1 text-right text-[10px] text-slate-400">{dateTime(m.at)}</div>
              </div>
            ))}
          </div>
        </details>

        <div>
          <label className="label">Notes for the team</label>
          <textarea className="input" rows={2} value={notes ?? l.notes} onChange={(e) => setNotes(e.target.value)} />
          {notes !== null && notes !== l.notes && (
            <Button size="sm" className="mt-2" loading={busy === "patch"} onClick={async () => (await patch({ notes }, "Notes saved")) && setNotes(null)}>
              Save notes
            </Button>
          )}
        </div>
        <p className="text-xs text-slate-400">
          Lead started {dateTime(l.createdAt)} · {l.source === "manual" ? "added by hand" : "from WhatsApp"}
        </p>
      </div>
    </Card>
  );
}

function Matches({ matches }: { matches: Match[] }) {
  const conf = { high: { label: "Match", color: "green" }, medium: { label: "Likely", color: "yellow" }, low: { label: "Maybe", color: "gray" } } as const;
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-5 py-2">Item</th>
            <th className="px-3 py-2">Where</th>
            <th className="px-3 py-2 text-right">Qty</th>
            <th className="px-3 py-2 text-right">Price</th>
            <th className="px-3 py-2">AI</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {matches.map((m) => (
            <tr key={m.id}>
              <td className="max-w-sm px-5 py-2 align-top">
                {m.url ? (
                  <a href={m.url} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
                    {m.title} <ExternalLink className="inline h-3 w-3" />
                  </a>
                ) : (
                  <span className="font-medium text-slate-800">{m.title}</span>
                )}
                <div className="text-xs text-slate-500">
                  {[m.position, m.condition, m.partNumbers.slice(0, 3).join(", "), m.fitment].filter(Boolean).join(" · ")}
                  {m.yearOk === false && <span className="text-rose-600"> · year not covered</span>}
                  {m.positionConflict && <span className="text-rose-600"> · wrong side ({m.positionConflict})</span>}
                </div>
              </td>
              <td className="px-3 py-2 align-top">
                {m.source === "ebay" ? "eBay" : "Vendor"} · {m.where}
                {m.source === "vendor" && m.leadTimeDays !== null && <div className="text-xs text-slate-500">{m.leadTimeDays} days</div>}
              </td>
              <td className={cx("px-3 py-2 text-right align-top font-semibold", m.inStock ? "text-emerald-700" : "text-slate-400")}>
                {m.quantity ?? (m.inStock ? "yes" : "0")}
              </td>
              <td className="px-3 py-2 text-right align-top">
                {m.price !== null ? money(m.price, m.currency) : "—"}
                {m.cost !== null && <div className="text-xs text-slate-500">cost {money(m.cost)}</div>}
              </td>
              <td className="px-3 py-2 align-top text-xs">
                <Badge color={conf[m.confidence].color}>{conf[m.confidence].label}</Badge>
                {m.reason && <div className="mt-0.5 max-w-[14rem] text-slate-500">{m.reason}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
