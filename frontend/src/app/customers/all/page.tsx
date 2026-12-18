"use client";
import { CalendarClock, Download, Plus, Search, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import useSWR from "swr";
import { CustomerForm, useTeam } from "@/components/customers/CustomerForm";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, cx, Empty, Pagination, SkeletonTable, Table } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import { carText, dayText, emptyCustomer, INTERESTS, labelOf, nameOf, SOURCES, stageOf, STAGES, TYPES, type Customer, type CustomerList } from "@/lib/customers";

const NO_FILTERS = { stage: "", type: "", source: "", interest: "", assignee: "", due: "" };

export default function AllCustomersPage() {
  return (
    <Suspense fallback={<SkeletonTable rows={5} cols={5} />}>
      <AllCustomers />
    </Suspense>
  );
}

function AllCustomers() {
  const router = useRouter();
  // "?assignee=Ali&stage=closing" from the team's progress
  const search = useSearchParams();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(() => Object.fromEntries(Object.keys(NO_FILTERS).map((k) => [k, search.get(k) ?? ""])) as typeof NO_FILTERS);
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const team = useTeam(filters.assignee === "-" ? "" : filters.assignee);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const set = (patch: Partial<typeof NO_FILTERS>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const params = new URLSearchParams(Object.entries({ ...filters, q: query }).filter(([, v]) => v));
  const { data, error, isLoading } = useSWR<CustomerList>(`/customers?${params}${params.size ? "&" : ""}page=${page}`, fetcher, { keepPreviousData: true });
  const filtered = params.size > 0;
  const all = Object.values(data?.stages ?? {}).reduce((a, n) => a + (n ?? 0), 0);

  const pick = (k: "type" | "source" | "interest" | "assignee", any: string, options: { key: string; label: string }[]) => (
    <select className="input w-auto" aria-label={any} value={filters[k]} onChange={(e) => set({ [k]: e.target.value })}>
      <option value="">{any}</option>
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
        </option>
      ))}
    </select>
  );
  const chip = (active: boolean) => cx("rounded-full px-3 py-1 text-xs font-medium", active ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200");

  return (
    <>
      <div className="mb-4 flex flex-wrap justify-end gap-2">
            {!!data?.total && (
              <a
                href={`/api/customers/export.csv?${params}`}
                download
                className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-white px-4 py-1.5 text-sm font-medium text-slate-700 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50"
              >
                <Download className="h-4 w-4" /> Export
              </a>
            )}
            <Button onClick={() => setAdding(true)} disabled={adding}>
              <Plus className="h-4 w-4" /> Add customer
            </Button>
      </div>

      {adding && (
        <Card title="New customer" className="mb-6">
          <CustomerForm
            initial={emptyCustomer()}
            submitLabel="Save customer"
            onCancel={() => setAdding(false)}
            onSubmit={async (f) => {
              const { customer } = await api<{ customer: Customer }>("/customers", { body: f });
              toast.success("Customer saved");
              router.push(`/customers/${customer.id}`);
            }}
          />
        </Card>
      )}

      <Card bodyClassName="p-0">
        <div className="space-y-3 border-b border-slate-100 px-5 py-4">
          <div className="flex flex-wrap gap-1">
            <button className={chip(!filters.stage && !filters.due)} onClick={() => set({ stage: "", due: "" })}>
              All {all}
            </button>
            <button className={chip(!!filters.due)} onClick={() => set({ stage: "", due: filters.due ? "" : "1" })}>
              <CalendarClock className="mr-1 inline h-3.5 w-3.5" />
              Follow-up due {data?.due ?? 0}
            </button>
            {STAGES.map((s) => (
              <button key={s.key} className={chip(filters.stage === s.key)} onClick={() => set({ stage: s.key, due: "" })}>
                {s.label} {data?.stages[s.key] ?? 0}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[14rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input className="input pl-9" aria-label="Search customers" placeholder="Name, phone, car, VIN, part, tag…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {pick("interest", "Any interest", INTERESTS)}
            {pick("type", "Any type", TYPES)}
            {pick("source", "Any source", SOURCES)}
            {pick("assignee", "Anyone", [{ key: "-", label: "Unassigned" }, ...team.map((t) => ({ key: t, label: t }))])}
          </div>
        </div>

        {error ? (
          <div className="p-5">
            <Alert>{error.message}</Alert>
          </div>
        ) : isLoading && !data ? (
          <div className="p-5">
            <SkeletonTable rows={5} cols={5} />
          </div>
        ) : !data?.customers.length ? (
          <Empty
            icon={Users}
            title={filtered ? "No customers match" : "No customers yet"}
            className="m-5"
            action={
              !filtered && !adding ? (
                <Button onClick={() => setAdding(true)}>
                  <Plus className="h-4 w-4" /> Add customer
                </Button>
              ) : undefined
            }
          >
            {filtered ? "Try another search or filter." : "Add one here, or open a WhatsApp lead and press “Save customer”."}
          </Empty>
        ) : (
          <>
            <Table bare>
              <thead>
                <tr>
                  <th className="table-th">Customer</th>
                  <th className="table-th">Looking for</th>
                  <th className="table-th">Stage</th>
                  <th className="table-th">Follow up</th>
                  <th className="table-th">Assigned to</th>
                </tr>
              </thead>
              <tbody>
                {data.customers.map((c) => (
                  <tr key={c.id} className="cursor-pointer" onClick={() => router.push(`/customers/${c.id}`)}>
                    <td className="table-td">
                      <Link href={`/customers/${c.id}`} className="font-medium text-slate-900 hover:underline" onClick={(e) => e.stopPropagation()}>
                        {nameOf(c)}
                      </Link>
                      <div className="text-xs text-slate-500">{[c.name && c.company, c.phone, c.city].filter(Boolean).join(" · ")}</div>
                      <div className="text-xs text-slate-400">{[labelOf(TYPES, c.type), ...c.tags].join(" · ")}</div>
                    </td>
                    <td className="table-td max-w-xs">
                      <div className="truncate">{c.lookingFor || <span className="text-slate-400">—</span>}</div>
                      <div className="truncate text-xs text-slate-500">{c.vehicles.map(carText).join(", ")}</div>
                    </td>
                    <td className="table-td">
                      <div className="flex flex-wrap gap-1">
                        <Badge color={stageOf(c.stage).color}>{stageOf(c.stage).label}</Badge>
                        {c.interest === "hot" && c.stage !== "lost" && <Badge color="red">Hot</Badge>}
                      </div>
                    </td>
                    <td className="table-td">
                      {c.followUpOn ? (
                        <>
                          <div className={cx("whitespace-nowrap", c.followUpOn <= data.today && c.stage !== "lost" ? "font-medium text-rose-700" : "text-slate-700")}>{dayText(c.followUpOn)}</div>
                          <div className="max-w-[12rem] truncate text-xs text-slate-500">{c.followUpNote}</div>
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="table-td">
                      {c.assignee || <span className="text-slate-400">Nobody</span>}
                      <div className="whitespace-nowrap text-xs text-slate-500">{c.lastContactAt ? `contacted ${timeAgo(c.lastContactAt)}` : "not contacted yet"}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="border-t border-slate-100 px-5 pb-3">
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
            </div>
          </>
        )}
      </Card>
    </>
  );
}
