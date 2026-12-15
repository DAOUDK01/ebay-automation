"use client";
import { ExternalLink, Plus, RefreshCw, Send, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Pagination, Spinner, cx } from "@/components/ui";
import { api, dateTime, fetcher, money, timeAgo } from "@/lib/api";
import { AVAIL, LEAD_STATUSES, type Availability, type Lead, type LeadMessage, type WatiSettings } from "@/lib/leads";

interface ListResponse {
  leads: Lead[];
  total: number;
  page: number;
  pageSize: number;
  open: Partial<Record<Availability, number>>;
}

export default function LeadsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <Inbox />
    </Suspense>
  );
}

function Inbox() {
  const router = useRouter();
  const params = useSearchParams();
  const selected = params.get("id") ?? "";
  const [status, setStatus] = useState("open");
  const [availability, setAvailability] = useState("");
  const [assignee, setAssignee] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const qs = new URLSearchParams({ status, availability, assignee, q: search, page: String(page) });
  const { data, error, mutate } = useSWR<ListResponse>(`/leads?${qs}`, fetcher, { refreshInterval: 20_000, keepPreviousData: true });
  const { data: st } = useSWR<{ settings: WatiSettings }>("/leads/settings", fetcher);
  const team = st?.settings.team ?? [];
  const select = (id: string) => router.replace(id ? `/leads?id=${id}` : "/leads", { scroll: false });

  const tiles: { key: Availability; label: string }[] = [
    { key: "in_stock", label: "We have it" },
    { key: "vendor", label: "Vendor has it" },
    { key: "not_found", label: "Not available" },
    { key: "unknown", label: "No part number yet" },
  ];

  return (
    <div className="space-y-4">
      {st && !st.settings.lastWebhookAt && (
        <Alert kind="info">
          No WhatsApp message has arrived yet. Add the webhook address in <Link href="/leads/settings" className="font-medium underline">WATI &amp; team</Link>; until then you can
          add leads by hand.
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map((t) => (
          <button
            key={t.key}
            onClick={() => (setAvailability(availability === t.key ? "" : t.key), setStatus("open"), setPage(1))}
            className={cx(
              "flex items-center gap-3 rounded-lg border bg-white px-4 py-3 text-left shadow-sm transition",
              availability === t.key ? "border-brand-500 ring-1 ring-brand-500" : "border-slate-200 hover:border-slate-300",
            )}
          >
            <span className={cx("h-3 w-3 rounded-full", AVAIL[t.key].dot)} />
            <span>
              <span className="block text-xl font-semibold text-slate-900">{data?.open[t.key] ?? 0}</span>
              <span className="text-xs text-slate-500">{t.label} · open</span>
            </span>
          </button>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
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
            <input className="input min-w-0 flex-1" placeholder="Name, number, part number…" value={q} onChange={(e) => setQ(e.target.value)} />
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
              {team.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </form>
          {error && <Alert>{error.message}</Alert>}
          {!data ? (
            <Spinner />
          ) : !data.leads.length ? (
            <Empty title="No leads here">{search || availability || status !== "open" ? "Try other filters." : "WhatsApp part requests will show up here."}</Empty>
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
                        <span className="truncate font-medium text-slate-900">{l.name || (l.waId ? `+${l.waId}` : "Customer")}</span>
                        {l.unread > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] font-semibold text-white">{l.unread}</span>}
                        <span className="ml-auto shrink-0 text-xs text-slate-400">{timeAgo(l.lastMessageAt)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-sm text-slate-600">{l.lastMessage || "—"}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <Badge color={AVAIL[l.availability].color}>{AVAIL[l.availability].label}</Badge>
                        {l.partNumbers.slice(0, 3).map((p) => (
                          <span key={p} className="rounded bg-slate-100 px-1.5 text-xs text-slate-600">
                            {p}
                          </span>
                        ))}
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
            <Empty title="Pick a lead">Its messages, the stock check for each part number and the reply show here.</Empty>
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
        <input className="input" placeholder="WhatsApp number (optional)" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </div>
      <textarea className="input" rows={3} required placeholder="What they asked for, e.g. 33100-TBA-A01 for a 2017 Honda Civic" value={text} onChange={(e) => setText(e.target.value)} />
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

interface Detail {
  lead: Lead;
  messages: LeadMessage[];
  reply: string;
  canReply: boolean;
}

function LeadDetail({ id, team, onChanged, onClose }: { id: string; team: string[]; onChanged: () => void; onClose: () => void }) {
  const { data, error, mutate } = useSWR<Detail>(`/leads/${id}`, fetcher, { refreshInterval: 20_000 });
  const [reply, setReply] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [pns, setPns] = useState<string | null>(null);
  const [vehicle, setVehicle] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // the list shows it as read once opened
  useEffect(() => {
    if (data?.lead) onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.lead.id]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return <Card><Spinner /></Card>;
  const l = data.lead;
  const replyText = reply ?? data.reply;

  async function patch(body: object, ok?: string) {
    setBusy("patch");
    try {
      const r = await api<{ lead: Lead; reply: string }>(`/leads/${id}`, { method: "PATCH", body });
      mutate({ ...data!, lead: r.lead, reply: r.reply }, { revalidate: true });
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
  async function recheck() {
    setBusy("recheck");
    try {
      const r = await api<{ lead: Lead; reply: string }>(`/leads/${id}/recheck`, { body: {} });
      mutate({ ...data!, lead: r.lead, reply: r.reply }, { revalidate: false });
      setReply(null);
      onChanged();
      toast.success("Checked again");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  async function send() {
    setBusy("send");
    try {
      await api(`/leads/${id}/reply`, { body: { text: replyText } });
      toast.success("Sent on WhatsApp");
      setReply(null);
      mutate();
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    if (!(await confirmDialog("Delete this lead and its messages?\n\nThis can't be undone.", { danger: true, confirmLabel: "Delete lead" }))) return;
    try {
      await api(`/leads/${id}`, { method: "DELETE" });
      toast.success("Lead deleted");
      onChanged();
      onClose();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <span className={cx("h-3 w-3 rounded-full", AVAIL[l.availability].dot)} />
          {l.name || (l.waId ? `+${l.waId}` : "Customer")}
          {l.waId && l.name && <span className="text-sm font-normal text-slate-500">+{l.waId}</span>}
        </span>
      }
      actions={
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={remove} aria-label="Delete lead">
            <Trash2 className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-end gap-3">
          <Badge color={AVAIL[l.availability].color}>{AVAIL[l.availability].label}</Badge>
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
          <Button size="sm" variant="secondary" className="ml-auto" onClick={recheck} loading={busy === "recheck"} disabled={!!busy || !l.partNumbers.length}>
            <RefreshCw className="h-3.5 w-3.5" /> Check stock again
          </Button>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label className="label">Part numbers</label>
            <form
              className="flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await patch({ partNumbers: (pns ?? "").split(/[,\n]+/).map((x) => x.trim()).filter(Boolean) }, "Checked")) setPns(null);
              }}
            >
              <input className="input" value={pns ?? l.partNumbers.join(", ")} onChange={(e) => setPns(e.target.value)} placeholder="Add the number the customer sent" />
              {pns !== null && (
                <Button size="sm" type="submit" loading={busy === "patch"}>
                  Check
                </Button>
              )}
            </form>
            {l.partDescription && <p className="mt-1 text-xs text-slate-500">Asked for: {l.partDescription}</p>}
            {l.extractError && <p className="mt-1 text-xs text-amber-700">{l.extractError}</p>}
          </div>
          <div>
            <label className="label">Vehicle</label>
            <form
              className="flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await patch({ vehicle: vehicle ?? "" }, "Checked")) setVehicle(null);
              }}
            >
              <input className="input" value={vehicle ?? l.vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="e.g. 2017 Honda Civic EX" />
              {vehicle !== null && (
                <Button size="sm" type="submit" loading={busy === "patch"}>
                  Check
                </Button>
              )}
            </form>
          </div>
        </div>

        {l.checks.length > 0 && (
          <div className="-mx-5 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2">Part number</th>
                  <th className="px-3 py-2">Our eBay stock</th>
                  <th className="px-3 py-2">Vendors</th>
                  {l.vehicle && <th className="px-3 py-2">Fits {l.vehicle}?</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {l.checks.map((c) => (
                  <tr key={c.partNumber}>
                    <td className="px-5 py-2 align-top">
                      <Link href={`/inventory?q=${encodeURIComponent(c.partNumber)}${l.vehicle ? `&vehicle=${encodeURIComponent(l.vehicle)}` : ""}`} className="font-medium text-brand-700 hover:underline">
                        {c.partNumber}
                      </Link>
                    </td>
                    <td className="px-3 py-2 align-top">
                      {c.ebayQuantity > 0 && c.listing ? (
                        <>
                          <span className="font-semibold text-emerald-700">{c.ebayQuantity} in stock</span>
                          <div className="text-xs text-slate-600">
                            {money(c.listing.price, c.listing.currency)} · {c.listing.storeName}
                            {c.listing.url && (
                              <a href={c.listing.url} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center text-brand-700">
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-400">none{c.ebayListings ? ` (${c.ebayListings} listing${c.ebayListings === 1 ? "" : "s"}, sold out)` : ""}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top">
                      {c.vendor ? (
                        <>
                          <span className="font-semibold text-amber-700">{c.vendorQuantity > 0 ? `${c.vendorQuantity} at ${c.vendors} vendor${c.vendors === 1 ? "" : "s"}` : "in stock"}</span>
                          <div className="text-xs text-slate-600">
                            {c.vendor.vendorName}
                            {c.vendor.cost !== null ? ` · cost ${money(c.vendor.cost)}` : ""}
                            {c.vendor.leadTimeDays !== null ? ` · ${c.vendor.leadTimeDays} days` : ""}
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-400">none</span>
                      )}
                    </td>
                    {l.vehicle && (
                      <td className="px-3 py-2 align-top text-xs">
                        <Badge color={c.fits === "yes" ? "green" : c.fits === "likely" ? "yellow" : c.fits === "no" ? "red" : "gray"}>
                          {c.fits === "yes" ? "Fits" : c.fits === "likely" ? "Probably" : c.fits === "no" ? "Not listed" : "Unknown"}
                        </Badge>
                        {c.fitsReason && <div className="mt-0.5 text-slate-500">{c.fitsReason}</div>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Conversation</div>
          <div className="max-h-80 space-y-2 overflow-y-auto rounded-lg bg-slate-50 p-3">
            {data.messages.map((m) => (
              <div key={m.id} className={cx("flex", m.direction === "out" ? "justify-end" : "justify-start")}>
                <div className={cx("max-w-[85%] rounded-lg px-3 py-2 text-sm shadow-sm", m.direction === "out" ? "bg-emerald-50 text-slate-800" : "bg-white text-slate-800")}>
                  <div className="whitespace-pre-wrap break-words">{m.text || `[${m.type}]`}</div>
                  <div className="mt-1 text-right text-[10px] text-slate-400">
                    {dateTime(m.at)}
                    {m.by ? ` · ${m.by}` : ""}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Reply</span>
            {reply !== null && (
              <button className="text-xs text-brand-700 hover:underline" onClick={() => setReply(null)}>
                Use the suggested reply
              </button>
            )}
          </div>
          <textarea className="input" rows={4} value={replyText} onChange={(e) => setReply(e.target.value)} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button onClick={send} loading={busy === "send"} disabled={!!busy || !data.canReply || !replyText.trim()}>
              <Send className="h-3.5 w-3.5" /> Send on WhatsApp
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                navigator.clipboard.writeText(replyText).then(
                  () => toast.success("Copied"),
                  () => toast.error("Couldn't copy"),
                )
              }
            >
              Copy
            </Button>
            {!data.canReply && (
              <span className="text-xs text-slate-500">
                {!l.waId
                  ? "No WhatsApp number on this lead."
                  : "More than 24 hours since the customer's last message: WhatsApp only allows a template now (send it from WATI)."}
              </span>
            )}
          </div>
        </div>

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
          Lead started {dateTime(l.createdAt)}
          {l.checkedAt ? ` · stock checked ${timeAgo(l.checkedAt)}` : ""}
          {l.source === "manual" ? " · added by hand" : " · from WhatsApp"}
        </p>
      </div>
    </Card>
  );
}
