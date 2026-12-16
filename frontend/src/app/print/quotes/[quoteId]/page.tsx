"use client";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import useSWR from "swr";
import { QuoteDocument } from "@/components/quotes/QuoteDocument";
import { fetcher } from "@/lib/api";
import type { Quote, QuoteSettings } from "@/lib/quotes";

/** The quotation / tax invoice alone, A4, for printing or "Save as PDF". ?doc=invoice, ?print=1 opens the print dialog. */
function PrintQuote() {
  const { quoteId } = useParams<{ quoteId: string }>();
  const sp = useSearchParams();
  const kind = sp.get("doc") === "invoice" ? "invoice" : "quote";
  const { data, error } = useSWR<{ quote: Quote; settings: QuoteSettings }>(`/quotes/${quoteId}`, fetcher, { revalidateOnFocus: false });

  useEffect(() => {
    if (!data) return;
    const name = kind === "invoice" && data.quote.invoiceNumber ? data.quote.invoiceNumber : data.quote.number;
    document.title = `${name}${data.quote.customer.name ? ` - ${data.quote.customer.name}` : ""}`;
    if (sp.get("print") !== "1") return;
    // wait for the logo before printing
    const img = document.querySelector<HTMLImageElement>("article img");
    const go = () => setTimeout(() => window.print(), 150);
    if (!img || img.complete) go();
    else img.addEventListener("load", go, { once: true });
  }, [data, kind, sp]);

  if (error) return <p className="p-10 text-sm text-rose-600">{error.status === 401 ? "Please sign in to the tool first." : error.message}</p>;
  if (!data) return <p className="p-10 text-sm text-slate-500">Loading…</p>;
  return (
    <>
      <style>{`
        @page { size: A4; margin: 0; }
        html, body { background: #F3F1EC; }
        @media print {
          html, body { background: #fff; }
          .no-print { display: none !important; }
          article { box-shadow: none !important; margin: 0 !important; }
          * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>
      <div className="no-print sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[#D8D4CC] bg-[#FAF9F6] px-5 py-2.5 text-sm text-[#3D4144]">
        <span>
          {kind === "invoice" ? "Tax invoice" : "Quotation"} <b className="text-[#121416]">{kind === "invoice" ? data.quote.invoiceNumber : data.quote.number}</b>
          <span className="ml-2 text-[#686B6E]">In the print window choose “Save as PDF” to get the file for WhatsApp.</span>
        </span>
        <button onClick={() => window.print()} className="rounded bg-[#121416] px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-white hover:bg-[#2B2F32]">
          Print / Save PDF
        </button>
      </div>
      <div className="py-6 print:py-0">
        <div className="mx-auto w-fit shadow-[0_2px_24px_rgba(18,20,22,0.12)] print:shadow-none">
          <QuoteDocument quote={data.quote} settings={data.settings} kind={kind} />
        </div>
      </div>
    </>
  );
}

export default function PrintQuotePage() {
  return (
    <Suspense>
      <PrintQuote />
    </Suspense>
  );
}
