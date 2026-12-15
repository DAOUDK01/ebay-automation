"use client";
import { ArrowLeft, Banknote, CalendarDays, Landmark, ReceiptText } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { PayoutStatus } from "@/components/finances/PayoutsTable";
import { TransactionRows } from "@/components/finances/TransactionsTable";
import { Alert, Card, Empty, Skeleton, SkeletonStats, Stat } from "@/components/ui";
import { dateTime, fetcher, money } from "@/lib/api";
import { TYPE_LABEL, type PayoutDetail } from "@/lib/finances";

export default function PayoutPage() {
  const { id, payoutId } = useParams<{ id: string; payoutId: string }>();
  const { data, error } = useSWR<PayoutDetail>(`/stores/${id}/finances/payouts/${payoutId}`, fetcher);

  return (
    <div className="space-y-6">
      <Link href={`/stores/${id}/finances?tab=payouts`} className="group inline-flex items-center gap-1 rounded text-sm font-medium text-slate-500 hover:text-slate-900">
        <ArrowLeft className="h-4 w-4 transition group-hover:-translate-x-0.5" /> All payouts
      </Link>
      {error ? (
        <Alert>{error.message}</Alert>
      ) : !data ? (
        <div className="space-y-6" aria-busy>
          <Skeleton className="h-7 w-64" />
          <SkeletonStats />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">Payout {money(data.payout.amount, data.payout.currency)}</h1>
            <PayoutStatus status={data.payout.status} />
          </div>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Date" icon={CalendarDays} value={<span className="text-base">{dateTime(data.payout.payoutDate)}</span>} />
            <Stat
              label="Sent to"
              icon={Landmark}
              value={<span className="text-base">{data.payout.instrument?.nickname ?? "Bank account"}</span>}
              hint={data.payout.instrument?.last4 ? `ending ${data.payout.instrument.last4}` : undefined}
            />
            <Stat label="Transactions" icon={ReceiptText} value={data.payout.transactionCount} hint={<span className="font-mono">{data.payout.payoutId}</span>} />
            <Stat label="Amount" icon={Banknote} tone="green" value={money(data.payout.amount, data.payout.currency)} />
          </div>
          {Object.keys(data.byType).length > 0 && (
            <div className="flex flex-wrap gap-2 text-sm">
              {Object.entries(data.byType).map(([type, b]) => (
                <span key={type} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-600 shadow-sm">
                  {TYPE_LABEL[type] ?? type} × {b.count}: <b className="text-slate-900">{money(b.amount, data.payout.currency)}</b>
                </span>
              ))}
            </div>
          )}
          <Card title="Transactions in this payout" icon={ReceiptText}>
            {data.transactions.length ? (
              <TransactionRows storeId={id} rows={data.transactions} showPayout={false} />
            ) : (
              <Empty icon={ReceiptText} title="No transactions loaded for this payout yet">They are read from eBay on the next Finances refresh.</Empty>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
