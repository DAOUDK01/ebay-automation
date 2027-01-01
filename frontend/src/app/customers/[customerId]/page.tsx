"use client";
import { ArrowLeft, CalendarClock, FileText, MessageCircle, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import useSWR from "swr";
import { confirmDialog } from "@/components/confirm";
import { AskDetails, Filled, Heat, LostDialog } from "@/components/customers/bits";
import { CustomerForm, useTeam } from "@/components/customers/CustomerForm";
import { CallButton } from "@/components/phone/CallButton";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx, Loading } from "@/components/ui";
import { api, dateTime, fetcher, openedChat, timeAgo } from "@/lib/api";
import {
  ACTIVITIES, addDays, carText, CONDITIONS, dayText, fieldsOf, INTERESTS, labelOf, nameOf, PART_CATEGORIES, SOURCES, stageOf, STAGES, TYPES,
  type Activity, type Customer, type CustomerPage, type LogType,
} from "@/lib/customers";
import { AVAIL, LEAD_STATUSES } from "@/lib/leads";
import { useMe } from "@/lib/me";
import { docDate, fmt, statusOf } from "@/lib/quotes";

const linkButton = "inline-flex min-h-9 items-center gap-2 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50";

export default function CustomerDetailPage() {
  const { customerId: id } = useParams<{ customerId: string }>();
  const router = useRouter();
  const { data, error, mutate } = useSWR<CustomerPage>(`/customers/${id}`, fetcher);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [losing, setLosing] = useState(false);
  const { admin } = useMe();

  const back = (
    <Link href="/customers/all" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
      <ArrowLeft className="h-4 w-4" /> Leads &amp; customers
    </Link>
  );
  if (error && !data)
    return (
      <>
        {back}
        <Alert>{error.message}</Alert>
      </>
    );
  if (!data) return <Loading />;
  const c = data.customer;
  const keep = (customer: Customer) => mutate({ ...data, customer: { ...customer, chatLink: c.chatLink } }, { revalidate: false });

  /** one action at a time, its error as a toast; true when it worked */
  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try {
      await fn();
      return true;
    } catch (e: any) {
      toast.error(e.message);
      return false;
    } finally {
      setBusy("");
    }
  }
  const patch = (body: object, ok?: string) =>
    run("patch", async () => {
      keep((await api<{ customer: Customer }>(`/customers/${id}`, { method: "PATCH", body })).customer);
      if (ok) toast.success(ok);
    });

  async function remove() {
    if (!(await confirmDialog(`Delete ${nameOf(c)}?\n\nTheir details and contact log are removed for good. Their WhatsApp leads and quotations stay.`, { danger: true, confirmLabel: "Delete customer" }))) return;
    await run("delete", async () => {
      await api(`/customers/${id}`, { method: "DELETE" });
      toast.success("Customer deleted");
      router.push("/customers/all");
    });
  }

  if (editing)
    return (
      <>
        {back}
        <Card title={`Edit ${nameOf(c)}`}>
          <CustomerForm
            initial={fieldsOf(c)}
            id={id}
            submitLabel="Save changes"
            onCancel={() => setEditing(false)}
            onSubmit={async (f) => {
              await api(`/customers/${id}`, { method: "PATCH", body: f });
              await mutate(); // the phone may have changed: leads and quotations too
              toast.success("Saved");
              setEditing(false);
            }}
          />
        </Card>
      </>
    );

  const overdue = !!c.followUpOn && c.followUpOn <= data.today && c.stage !== "lost";
  const details: [string, ReactNode][] = [
    ["Company", c.company],
    ["Type", labelOf(TYPES, c.type)],
    ["Other phone", c.otherPhone],
    ["Email", c.email],
    ["Language", c.language],
    ["Address", [c.address, c.city, c.country].filter(Boolean).join(", ")],
    ["TRN", c.trn],
    ["Found us by", labelOf(SOURCES, c.source)],
    [
      "Ad or post",
      c.adSource && (
        <a href={c.adSource} target="_blank" rel="noreferrer" className="break-all text-brand-700 hover:underline">
          {c.adSource.replace(/^https:\/\/(www\.)?/, "")}
        </a>
      ),
    ],
    ["Tags", c.tags.join(", ")],
    ["Added", `${docDate(c.createdAt)}${c.createdBy ? ` by ${c.createdBy}` : ""}`],
  ];

  return (
    <>
      {back}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold text-slate-900">{nameOf(c)}</h1>
            <Badge color={stageOf(c.stage).color}>{stageOf(c.stage).label}</Badge>
            <Heat interest={c.interest} stage={c.stage} />
            <Filled missing={c.missing} className="ml-1" />
          </div>
          <p className="text-sm text-slate-500">{[c.phone, c.lastContactAt ? `last contact ${timeAgo(c.lastContactAt)}` : "not contacted yet"].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.waNumber && (
            <>
              <a className={linkButton} href={c.chatLink || `https://wa.me/${c.waNumber}`} onClick={() => openedChat(nameOf(c))} target="_blank" rel="noreferrer">
                <MessageCircle className="h-4 w-4 text-emerald-600" /> {c.chatLink ? "Chat in WATI" : "WhatsApp"}
              </a>
              {c.doNotCall ? <Badge color="red">Do not call</Badge> : <CallButton number={c.phone} name={nameOf(c)} label="Call" />}
            </>
          )}
          <Button variant="secondary" onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4" /> Edit
          </Button>
          <Button
            loading={busy === "quote"}
            disabled={!!busy}
            onClick={() =>
              run("quote", async () => {
                const { quote } = await api<{ quote: { id: string } }>("/quotes", { body: { customerId: id } });
                router.push(`/quotes/${quote.id}`);
              })
            }
          >
            <FileText className="h-4 w-4" /> Make quotation
          </Button>
          {admin && (
            <Button variant="ghost" aria-label="Delete customer" disabled={!!busy} onClick={remove}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <LogCard c={c} today={data.today} onSaved={keep} />

          <Card title={`Quotations (${data.quotes.length})`} subtitle={Object.entries(data.bought).map(([cur, n]) => `${fmt(n, cur)} paid`).join(" · ") || undefined}>
            {!data.quotes.length ? (
              <p className="text-sm text-slate-500">None yet.</p>
            ) : (
              <ul className="-my-2 divide-y divide-slate-100">
                {data.quotes.map((q) => (
                  <li key={q.id}>
                    <Link href={`/quotes/${q.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-brand-700">
                      <span className="min-w-0">
                        <span className="font-medium">{q.invoiceNumber || q.number}</span> <span className="text-xs text-slate-500">{docDate(q.createdAt)}</span>
                        <span className="block truncate text-xs text-slate-500">{q.firstItem}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {fmt(q.total, q.currency)} <Badge color={statusOf(q.status).color}>{statusOf(q.status).label}</Badge>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {data.messages.length > 0 && (
            <Card title={`What they wrote (${c.messages > data.messages.length ? `last ${data.messages.length}` : data.messages.length})`}>
              <ul className="max-h-80 space-y-2 overflow-y-auto">
                {data.messages.map((m, i) => (
                  <li key={i} className="rounded-md bg-slate-50 px-3 py-2 text-sm">
                    <p dir="auto" className="whitespace-pre-wrap break-words text-slate-800">{m.text}</p>
                    {m.at && <p className="mt-0.5 text-xs text-slate-400">{dateTime(m.at)}</p>}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title={`WhatsApp requests (${data.leads.length})`}>
            {!data.leads.length ? (
              <p className="text-sm text-slate-500">No lead with this phone number.</p>
            ) : (
              <ul className="-my-2 divide-y divide-slate-100">
                {data.leads.map((l) => (
                  <li key={l.id}>
                    <Link href={`/leads?id=${l.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-brand-700">
                      <span className="min-w-0">
                        <span className="block truncate">{l.request || "—"}</span>
                        <span className="text-xs text-slate-500">{[l.vehicle, docDate(l.at), LEAD_STATUSES.find((s) => s.key === l.status)?.label].filter(Boolean).join(" · ")}</span>
                      </span>
                      <Badge color={AVAIL[l.availability].color}>{AVAIL[l.availability].label}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {c.followUpOn && (
            <div className={cx("rounded-xl border p-4", overdue ? "border-rose-200 bg-rose-50" : "border-slate-200 bg-white shadow-sm")}>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <CalendarClock className="h-4 w-4" /> Follow up {c.followUpOn === data.today ? "today" : dayText(c.followUpOn)}
                {c.followUpOn < data.today && overdue && <Badge color="red">overdue</Badge>}
              </div>
              {c.followUpNote && <p className="mt-1 text-sm text-slate-700">{c.followUpNote}</p>}
              <Button size="sm" variant="secondary" className="mt-3" disabled={!!busy} onClick={() => patch({ followUpOn: "", followUpNote: "" }, "Follow-up done")}>
                Mark done
              </Button>
            </div>
          )}

          <Card title="Details to get">
            {c.reading && <p className="mb-2 text-sm text-slate-500">The AI is about to read their messages and fill in what it finds.</p>}
            <AskDetails c={c} />
          </Card>

          <Card title="Sales">
            <div className="space-y-3">
              <Quick label="Stage" value={c.stage} options={STAGES} disabled={!!busy} onChange={(stage) => (stage === "lost" ? setLosing(true) : patch({ stage }))} />
              <Quick label="Interest" value={c.interest} options={INTERESTS} disabled={!!busy} onChange={(interest) => patch({ interest })} />
              {(c.dealValue > 0 || c.closeOn) && (
                <p className="text-sm text-slate-600">{[c.dealValue > 0 && fmt(c.dealValue, "AED"), c.closeOn && `expected to close ${dayText(c.closeOn)}`].filter(Boolean).join(" · ")}</p>
              )}
              <Assign value={c.assignee} disabled={!!busy} onChange={(assignee) => patch({ assignee })} />
              {c.stage === "lost" && c.lostReason && <p className="text-sm text-slate-600">Lost because: {c.lostReason}</p>}
            </div>
          </Card>

          <Card title="What they need">
            <p className="whitespace-pre-wrap text-sm text-slate-800">{c.lookingFor || <span className="text-slate-400">Nothing noted yet.</span>}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1">
              {[c.partCategory && labelOf(PART_CATEGORIES, c.partCategory), c.partSide, c.partCondition && labelOf(CONDITIONS, c.partCondition)].filter(Boolean).map((x) => (
                <Badge key={x}>{x}</Badge>
              ))}
              {c.availability && <Badge color={AVAIL[c.availability].color}>{AVAIL[c.availability].label}</Badge>}
            </div>
            {c.stockNote && <p className="mt-2 text-xs text-slate-500">{c.stockNote}</p>}
            {c.vehicles.length > 0 && (
              <ul className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-sm">
                {c.vehicles.map((v, i) => (
                  <li key={i}>
                    <div className="font-medium text-slate-800">{carText(v)}</div>
                    {v.vin && carText(v) !== v.vin && <div className="text-xs text-slate-500">VIN {v.vin}</div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Details">
            <dl className="space-y-2 text-sm">
              {details
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="flex gap-3">
                    <dt className="w-24 shrink-0 text-slate-500">{k}</dt>
                    <dd className="min-w-0 break-words text-slate-800">{v}</dd>
                  </div>
                ))}
            </dl>
            {c.notes && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{c.notes}</p>}
          </Card>
        </div>
      </div>
      {losing && (
        <LostDialog
          name={nameOf(c)}
          onCancel={() => setLosing(false)}
          onPick={(lostReason) => {
            setLosing(false);
            patch({ stage: "lost", lostReason });
          }}
        />
      )}
    </>
  );
}

function Quick({ label, value, options, disabled, onChange }: { label: string; value: string; options: { key: string; label: string }[]; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Assign({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (v: string) => void }) {
  const team = useTeam(value);
  return <Quick label="Assigned to" value={value} disabled={disabled} onChange={onChange} options={[{ key: "", label: "Nobody" }, ...team.map((t) => ({ key: t, label: t }))]} />;
}

/** Write down a call, message, visit or note, and when to get back to them. */
function LogCard({ c, today, onSaved }: { c: Customer; today: string; onSaved: (c: Customer) => void }) {
  const team = useTeam();
  const { admin } = useMe();
  const [type, setType] = useState<LogType>("call");
  const [text, setText] = useState("");
  const [by, setBy] = useState("");
  const [next, setNext] = useState("");
  const [nextNote, setNextNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { type, text, by, ...(next ? { followUpOn: next, followUpNote: nextNote } : {}) };
      onSaved((await api<{ customer: Customer }>(`/customers/${c.id}/activities`, { body })).customer);
      setText("");
      setNext("");
      setNextNote("");
      toast.success(next ? `Saved, follow up on ${dayText(next)}` : "Saved to the log");
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(a: Activity) {
    if (!(await confirmDialog("Delete this log entry?", { danger: true, confirmLabel: "Delete entry" }))) return;
    try {
      onSaved((await api<{ customer: Customer }>(`/customers/${c.id}/activities/${a.id}`, { method: "DELETE" })).customer);
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  return (
    <Card title="Contact log">
      <form onSubmit={add} className="space-y-3">
        <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-0.5">
          {ACTIVITIES.map((a) => (
            <button
              key={a.key}
              type="button"
              aria-pressed={type === a.key}
              onClick={() => setType(a.key)}
              className={cx("rounded-md px-3 py-1.5 text-xs font-medium", type === a.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}
            >
              {a.label}
            </button>
          ))}
        </div>
        <textarea className="input" rows={2} maxLength={2000} aria-label="What happened" placeholder="What was said or agreed?" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="label">Next follow-up</span>
            <input type="date" className="input w-auto" min={today} value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          <div className="flex gap-1 pb-1">
            {([["Tomorrow", 1], ["3 days", 3], ["1 week", 7]] as const).map(([label, n]) => (
              <Button key={n} type="button" size="sm" variant="ghost" onClick={() => setNext(addDays(today, n))}>
                {label}
              </Button>
            ))}
          </div>
          {next && (
            <label className="block min-w-[12rem] flex-1">
              <span className="label">Reminder</span>
              <input className="input" maxLength={300} placeholder="e.g. send the price" value={nextNote} onChange={(e) => setNextNote(e.target.value)} />
            </label>
          )}
          {admin && team.length > 0 && (
            <label className="block">
              <span className="label">Who</span>
              <select className="input w-auto" value={by} onChange={(e) => setBy(e.target.value)}>
                <option value="">{c.assignee || "Me"}</option>
                {team.filter((t) => t !== c.assignee).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
          )}
          <Button type="submit" loading={busy} disabled={!text.trim()}>
            Save to log
          </Button>
        </div>
      </form>
      {c.activities.length > 0 && (
        <ul className="mt-5 space-y-4 border-t border-slate-100 pt-4">
          {c.activities.map((a) => (
            <li key={a.id} className="flex items-start justify-between gap-3 text-sm">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{a.type === "stage" ? `${stageOf(a.from).label} → ${stageOf(a.to).label}` : labelOf(ACTIVITIES, a.type)}</span> · {dateTime(a.at)}
                  {a.by && ` · ${a.by}`}
                </div>
                {a.text && <p className="mt-0.5 whitespace-pre-wrap break-words text-slate-800">{a.text}</p>}
              </div>
              {admin && a.type !== "stage" && (
                <Button size="sm" variant="ghost" aria-label="Delete log entry" onClick={() => remove(a)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
