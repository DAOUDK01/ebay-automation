"use client";
import { FileText, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { toast } from "@/components/toast";
import { Badge, Button, Card, Empty, Pagination, SkeletonTable, Table } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { docDate, fmt, QUOTE_STATUSES, statusOf, vehicleText, type Quote, type QuoteRow } from "@/lib/quotes";

export default function QuotesPage() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const params = new URLSearchParams({ page: String(page) });
  if (query) params.set("q", query);
  if (status) params.set("status", status);
  const { data, isLoading } = useSWR<{ quotes: QuoteRow[]; total: number; page: number; pageSize: number }>(`/quotes?${params}`, fetcher, {
    keepPreviousData: true,
  });

  const create = async () => {
    setCreating(true);
    try {
      const { quote } = await api<{ quote: Quote }>("/quotes", { body: {} });
      router.push(`/quotes/${quote.id}`);
    } catch (e: any) {
      toast.error(e.message);
      setCreating(false);
    }
  };

  return (
    <Card
      title="All quotations"
      subtitle={data ? `${data.total.toLocaleString()} ${data.total === 1 ? "quotation" : "quotations"}` : undefined}
      icon={FileText}
      bodyClassName="p-0"
      actions={
        <Button onClick={create} loading={creating}>
          <Plus className="h-4 w-4" /> New quotation
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className="input pl-9" placeholder="Search by customer, phone, QT / INV number or part" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-1">
          {[{ key: "", label: "All" }, ...QUOTE_STATUSES].map((s) => (
            <button
              key={s.key}
              onClick={() => {
                setStatus(s.key);
                setPage(1);
              }}
              className={`rounded-full px-3 py-1 text-xs font-medium ${status === s.key ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {isLoading && !data ? (
        <div className="p-5">
          <SkeletonTable rows={5} cols={6} />
        </div>
      ) : !data?.quotes.length ? (
        <Empty
          icon={FileText}
          title={query || status ? "No quotations match" : "No quotations yet"}
          className="m-5"
          action={
            !query && !status ? (
              <Button onClick={create} loading={creating}>
                <Plus className="h-4 w-4" /> New quotation
              </Button>
            ) : undefined
          }
        >
          {query || status ? "Try another search or status." : "Make one here, or open a WhatsApp lead and press “Make quotation”."}
        </Empty>
      ) : (
        <>
          <Table bare>
            <thead>
              <tr>
                <th className="table-th">Number</th>
                <th className="table-th">Customer</th>
                <th className="table-th">Parts</th>
                <th className="table-th">Status</th>
                <th className="table-th num">Total</th>
                <th className="table-th">Date</th>
              </tr>
            </thead>
            <tbody>
              {data.quotes.map((r) => {
                const st = statusOf(r.status);
                return (
                  <tr key={r.id} className="cursor-pointer" onClick={() => router.push(`/quotes/${r.id}`)}>
                    <td className="table-td">
                      <Link href={`/quotes/${r.id}`} className="font-medium text-slate-900 hover:underline" onClick={(e) => e.stopPropagation()}>
                        {r.number}
                      </Link>
                      {r.invoiceNumber && <div className="text-xs text-slate-500">{r.invoiceNumber}</div>}
                    </td>
                    <td className="table-td">
                      <div className="text-slate-900">{r.customer.name || <span className="text-slate-400">No name</span>}</div>
                      <div className="text-xs text-slate-500">{[r.customer.phone, vehicleText(r.vehicle)].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td className="table-td max-w-xs">
                      <div className="truncate">{r.firstItem || <span className="text-slate-400">—</span>}</div>
                      {r.itemCount > 1 && <div className="text-xs text-slate-500">+{r.itemCount - 1} more</div>}
                    </td>
                    <td className="table-td">
                      <Badge color={st.color}>{st.label}</Badge>
                    </td>
                    <td className="table-td num font-medium text-slate-900">{fmt(r.total, r.currency)}</td>
                    <td className="table-td whitespace-nowrap text-slate-500">
                      {docDate(r.createdAt)}
                      {r.createdBy && <div className="text-xs">{r.createdBy}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <div className="border-t border-slate-100 px-5 py-3">
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </div>
        </>
      )}
    </Card>
  );
}
