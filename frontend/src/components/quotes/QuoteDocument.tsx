/**
 * The quotation / tax invoice as the customer sees it, in the PartsBazar360 look (warm paper, near-black ink,
 * bronze accent, light display headings, spaced small caps). One A4 page wide; prints as is.
 */
import { docDate, fmt, liveTotals, PAID_HOW, validUntil, vehicleText, type Quote, type QuoteSettings } from "@/lib/quotes";

const INK = "#121416";
const TEXT = "#3D4144";
const MUTED = "#686B6E";
const LINE = "#D8D4CC";
const SAND = "#F3F1EC";
const BRONZE = "#9C6B3C";

const Label = ({ children, ar }: { children: string; ar?: string }) => (
  <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[9px] font-semibold uppercase tracking-[0.18em]" style={{ color: MUTED }}>
    <span>{children}</span>
    {ar && (
      <span dir="rtl" className="text-[10px] normal-case tracking-normal">
        {ar}
      </span>
    )}
  </div>
);

export function QuoteDocument({ quote: q, settings: s, kind }: { quote: Quote; settings: QuoteSettings; kind: "quote" | "invoice" }) {
  const t = liveTotals(q);
  const invoice = kind === "invoice";
  const paid = invoice && q.status === "paid";
  const vat = q.vatMode !== "none";
  const withVat = q.vatMode === "add" || q.vatMode === "included";
  const veh = vehicleText(q.vehicle);
  const issued = invoice ? (q.invoicedAt ?? q.updatedAt) : q.createdAt;
  const guarantee = q.items.some((i) => i.warranty && i.warranty !== "No warranty") && (s.guarantee || s.guaranteeTitle);
  const bank = s.bank;
  const hasBank = !paid && (bank.iban || bank.accountNumber || bank.bankName);
  const deliveryText =
    q.delivery.method === "pickup"
      ? "Self pickup from our warehouse"
      : q.delivery.cost === null
        ? "Delivery: charge confirmed once you share your location"
        : `Delivery to your address${q.delivery.cost ? "" : " (free)"}`;
  const payText = paid
    ? PAID_HOW[q.paidHow] ?? "Paid"
    : q.payment.method === "link"
      ? "Pay online (secure payment link)"
      : q.payment.method === "cod"
        ? "Cash on delivery"
        : q.payment.method === "pickup"
          ? "Pay at pickup"
          : "Bank transfer";

  return (
    <article
      className="relative mx-auto flex min-h-[297mm] w-[210mm] flex-col bg-white px-[14mm] pb-[10mm] pt-[12mm] text-[11px] leading-relaxed"
      style={{ color: TEXT, fontFamily: '"Helvetica Neue", Helvetica, Arial, "Segoe UI", sans-serif' }}
    >
      {/* header */}
      <header className="flex items-start justify-between gap-6">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/pb360.svg" alt={s.brand} className="h-[15mm] w-auto" />
          <div className="mt-2 text-[8.5px] font-semibold uppercase tracking-[0.2em]" style={{ color: MUTED }}>
            {s.brand} · Motor parts marketplace
          </div>
        </div>
        <div className="text-right">
          <div className="text-[30px] font-light leading-none tracking-tight" style={{ color: INK }}>
            {invoice ? "Tax Invoice" : "Quotation"}
          </div>
          <div dir="rtl" className="mt-1 text-[12px]" style={{ color: MUTED }}>
            {invoice ? "فاتورة ضريبية" : "عرض سعر"}
          </div>
          <table className="ml-auto mt-3 text-[10.5px]">
            <tbody>
              <tr>
                <td className="pr-3 text-right" style={{ color: MUTED }}>
                  {invoice ? "Invoice no." : "Quotation no."}
                </td>
                <td className="text-right font-semibold" style={{ color: INK }}>
                  {invoice ? q.invoiceNumber || "—" : q.number}
                </td>
              </tr>
              {invoice && (
                <tr>
                  <td className="pr-3 text-right" style={{ color: MUTED }}>
                    Quotation ref.
                  </td>
                  <td className="text-right">{q.number}</td>
                </tr>
              )}
              <tr>
                <td className="pr-3 text-right" style={{ color: MUTED }}>
                  Date
                </td>
                <td className="text-right">{docDate(issued)}</td>
              </tr>
              {!invoice && q.validityDays > 0 && (
                <tr>
                  <td className="pr-3 text-right" style={{ color: MUTED }}>
                    Valid until
                  </td>
                  <td className="text-right">{docDate(validUntil(q.createdAt, q.validityDays))}</td>
                </tr>
              )}
              {s.trn && vat && (
                <tr>
                  <td className="pr-3 text-right" style={{ color: MUTED }}>
                    TRN
                  </td>
                  <td className="text-right">{s.trn}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </header>
      <div className="mt-5 h-px" style={{ background: BRONZE }} />

      {/* who / how */}
      <section className="mt-5 grid grid-cols-2 gap-4">
        <div className="rounded-sm p-3.5" style={{ background: SAND }}>
          <Label ar={invoice ? "فاتورة إلى" : "عرض سعر إلى"}>{invoice ? "Bill to" : "Quotation for"}</Label>
          <div className="text-[13px] font-semibold" style={{ color: INK }}>
            {q.customer.name || "Customer"}
          </div>
          {q.customer.company && <div>{q.customer.company}</div>}
          {q.customer.phone && <div>{q.customer.phone}</div>}
          {q.customer.email && <div>{q.customer.email}</div>}
          {q.customer.address && <div className="whitespace-pre-line">{q.customer.address}</div>}
          {q.customer.trn && <div>TRN {q.customer.trn}</div>}
          {(veh || q.vehicle.vin) && (
            <div className="mt-2 border-t pt-2" style={{ borderColor: LINE }}>
              <span style={{ color: MUTED }}>Vehicle </span>
              <span className="font-medium" style={{ color: INK }}>
                {veh}
              </span>
              {q.vehicle.vin && <span style={{ color: MUTED }}> · VIN {q.vehicle.vin}</span>}
            </div>
          )}
        </div>
        <div className="rounded-sm p-3.5" style={{ background: SAND }}>
          <Label ar="التوصيل والدفع">Delivery & payment</Label>
          <div className="font-medium" style={{ color: INK }}>
            {deliveryText}
          </div>
          {q.delivery.method === "ship" && q.delivery.address && <div className="whitespace-pre-line">{q.delivery.address}</div>}
          {q.delivery.method === "pickup" && <div className="whitespace-pre-line">{s.address}</div>}
          <div className="mt-2 border-t pt-2" style={{ borderColor: LINE }}>
            <span style={{ color: MUTED }}>Payment </span>
            <span className="font-medium" style={{ color: INK }}>
              {payText}
            </span>
            {paid && q.paidAt && <span style={{ color: MUTED }}> · {docDate(q.paidAt)}</span>}
          </div>
          {!paid && q.payment.method === "link" && q.payment.link && (
            <a href={q.payment.link} className="mt-1 block break-all underline" style={{ color: BRONZE }}>
              {q.payment.link}
            </a>
          )}
        </div>
      </section>

      {/* parts */}
      <table className="mt-6 w-full border-collapse text-[10.5px]">
        <thead>
          <tr className="text-left text-[8.5px] font-semibold uppercase tracking-[0.16em]" style={{ color: "#fff", background: INK }}>
            <th className="w-7 px-2 py-2 font-semibold">#</th>
            <th className="px-2 py-2 font-semibold">Description</th>
            <th className="w-10 px-2 py-2 text-right font-semibold">Qty</th>
            <th className="w-[24mm] px-2 py-2 text-right font-semibold">Unit price</th>
            {vat && <th className="w-[18mm] px-2 py-2 text-right font-semibold">VAT {q.vatRate}%</th>}
            <th className="w-[26mm] px-2 py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {q.items.length === 0 && (
            <tr>
              <td colSpan={6} className="px-2 py-6 text-center" style={{ color: MUTED }}>
                No parts yet
              </td>
            </tr>
          )}
          {q.items.map((it, i) => {
            const line = t.lines[i];
            const unitNet = it.qty > 0 ? (line?.net ?? 0) / it.qty : 0;
            const meta = [it.partNumber && `Part no. ${it.partNumber}`, it.brand, it.conditionType || it.condition].filter(Boolean).join(" · ");
            return (
              <tr key={i} className="align-top" style={{ borderBottom: `1px solid ${LINE}` }}>
                <td className="px-2 py-2.5" style={{ color: MUTED }}>
                  {i + 1}
                </td>
                <td className="px-2 py-2.5">
                  <div className="font-medium" style={{ color: INK }}>
                    {it.description || "Part"}
                  </div>
                  {meta && <div style={{ color: MUTED }}>{meta}</div>}
                  {it.warranty && (
                    <div className="mt-0.5 text-[9.5px] font-semibold uppercase tracking-[0.12em]" style={{ color: BRONZE }}>
                      Warranty: {it.warranty}
                    </div>
                  )}
                </td>
                <td className="px-2 py-2.5 text-right">{it.qty}</td>
                <td className="px-2 py-2.5 text-right">{fmt(withVat ? unitNet : it.unitPrice, q.currency).replace(`${q.currency} `, "")}</td>
                {vat && <td className="px-2 py-2.5 text-right">{(line?.vat ?? 0).toFixed(2)}</td>}
                <td className="px-2 py-2.5 text-right font-medium" style={{ color: INK }}>
                  {fmt(vat ? (line?.gross ?? 0) : (line?.net ?? 0), q.currency).replace(`${q.currency} `, "")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* totals */}
      <section className="mt-4 flex items-start justify-between gap-6">
        <div className="max-w-[95mm] pt-1">
          <Label ar="المبلغ بالحروف">Amount in words</Label>
          <div className="font-medium italic" style={{ color: INK }}>
            {t.inWords}
          </div>
          {!vat && <div className="mt-2 text-[10px]" style={{ color: MUTED }}>No VAT charged (export / outside the UAE).</div>}
          {paid && (
            <div
              className="ml-4 mt-5 inline-block rotate-[-8deg] rounded-md border-[3px] px-5 py-1.5 text-center"
              style={{ borderColor: "#1F7A4D", color: "#1F7A4D" }}
            >
              <div className="text-[24px] font-bold leading-tight tracking-[0.2em]">PAID</div>
              <div className="text-[8.5px] font-semibold uppercase tracking-[0.16em]">
                {docDate(q.paidAt)} · {PAID_HOW[q.paidHow] ?? ""}
              </div>
            </div>
          )}
        </div>
        <table className="w-[72mm] text-[10.5px]">
          <tbody>
            <tr>
              <td className="py-1" style={{ color: MUTED }}>
                Subtotal{vat ? " (excl. VAT)" : ""}
              </td>
              <td className="py-1 text-right">{fmt(t.itemsNet, q.currency)}</td>
            </tr>
            {t.discountNet > 0 && (
              <tr>
                <td className="py-1" style={{ color: MUTED }}>
                  Discount
                </td>
                <td className="py-1 text-right">− {fmt(t.discountNet, q.currency)}</td>
              </tr>
            )}
            {q.delivery.method === "ship" && (
              <tr>
                <td className="py-1" style={{ color: MUTED }}>
                  Delivery
                </td>
                <td className="py-1 text-right">{q.delivery.cost === null ? "To be confirmed" : t.shippingNet ? fmt(t.shippingNet, q.currency) : "Free"}</td>
              </tr>
            )}
            {vat && (
              <tr>
                <td className="py-1" style={{ color: MUTED }}>
                  VAT {q.vatRate}%
                </td>
                <td className="py-1 text-right">{fmt(t.vat, q.currency)}</td>
              </tr>
            )}
            <tr style={{ background: INK, color: "#fff" }}>
              <td className="px-2 py-2 text-[9px] font-semibold uppercase tracking-[0.16em]">Total{vat ? " incl. VAT" : ""}</td>
              <td className="px-2 py-2 text-right text-[14px] font-semibold">{fmt(t.total, q.currency)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      {/* fit guarantee */}
      {guarantee && (
        <section className="mt-6 flex gap-4 rounded-sm border p-3.5" style={{ borderColor: BRONZE }}>
          <div className="shrink-0 text-[9px] font-semibold uppercase tracking-[0.18em]" style={{ color: BRONZE }}>
            {s.guaranteeTitle || "Fit guarantee"}
          </div>
          <div>
            <div className="text-[12.5px] font-light" style={{ color: INK }}>
              If it fits, it&apos;s yours. If it doesn&apos;t, it&apos;s ours.
            </div>
            {s.guarantee && <div style={{ color: MUTED }}>{s.guarantee}</div>}
          </div>
        </section>
      )}

      {/* bank + terms */}
      <section className="mt-6 grid grid-cols-2 gap-6">
        {hasBank ? (
          <div>
            <Label ar="تفاصيل البنك">Bank details</Label>
            <table className="text-[10px]">
              <tbody>
                {(
                  [
                    ["Bank", bank.bankName],
                    ["Account name", bank.accountName],
                    ["Account no.", bank.accountNumber],
                    ["IBAN", bank.iban],
                    ["SWIFT / BIC", bank.swift],
                    ["Branch", bank.branch],
                  ] as const
                )
                  .filter(([, v]) => v)
                  .map(([k, v]) => (
                    <tr key={k}>
                      <td className="pr-3 align-top" style={{ color: MUTED }}>
                        {k}
                      </td>
                      <td className="break-all font-medium" style={{ color: INK }}>
                        {v}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {(invoice ? s.invoiceTerms : s.terms) && (
          <div className={hasBank ? "" : "col-span-2"}>
            <Label ar="الشروط والأحكام">Terms & conditions</Label>
            <div className="whitespace-pre-line text-[9.5px]" style={{ color: MUTED }}>
              {!invoice && q.validityDays > 0 && `This quotation is valid for ${q.validityDays} working days.\n`}
              {invoice ? s.invoiceTerms : s.terms}
            </div>
          </div>
        )}
      </section>

      {q.notes && (
        <section className="mt-5">
          <Label>Notes</Label>
          <div className="whitespace-pre-line">{q.notes}</div>
        </section>
      )}

      {/* footer */}
      <footer className="mt-auto pt-8">
        <div className="mb-3 text-center text-[12px] font-light" style={{ color: INK }}>
          Thank you for choosing {s.brand}.{" "}
          <span style={{ color: MUTED }}>{s.tagline}</span>
        </div>
        <div className="flex items-end justify-between gap-6 border-t pt-3 text-[9px]" style={{ borderColor: LINE, color: MUTED }}>
          <div>
            <div className="font-semibold uppercase tracking-[0.14em]" style={{ color: INK }}>
              {s.legalName}
            </div>
            <div className="whitespace-pre-line">{s.address}</div>
          </div>
          <div className="shrink-0 text-right">
            <div className="font-semibold" style={{ color: INK }}>
              {s.phone}
            </div>
            {s.email && <div>{s.email}</div>}
            {s.website && <div>{s.website}</div>}
            {s.trn && <div>TRN {s.trn}</div>}
          </div>
        </div>
      </footer>
    </article>
  );
}
