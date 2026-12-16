"use client";
import { Building2, Landmark, ScrollText } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { toast } from "@/components/toast";
import { Button, Card, Loading } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { QuoteSettings } from "@/lib/quotes";

const Field = ({ label, children, hint, className }: { label: string; children: React.ReactNode; hint?: string; className?: string }) => (
  <label className={`block ${className ?? ""}`}>
    <span className="label">{label}</span>
    {children}
    {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
  </label>
);

export default function QuoteSettingsPage() {
  const { data, mutate } = useSWR<{ settings: QuoteSettings; currencies: string[] }>("/quotes/settings", fetcher);
  const [s, setS] = useState<QuoteSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (data && !s) setS(data.settings);
  }, [data, s]);

  if (!s || !data) return <Loading />;
  const set = <K extends keyof QuoteSettings>(k: K, v: QuoteSettings[K]) => setS({ ...s, [k]: v });
  const setBank = (k: keyof QuoteSettings["bank"], v: string) => setS({ ...s, bank: { ...s.bank, [k]: v } });
  const text = (k: keyof QuoteSettings, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input className="input" value={String(s[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} {...props} />
  );

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ settings: QuoteSettings }>("/quotes/settings", { method: "PUT", body: s });
      setS(r.settings);
      mutate({ ...data, settings: r.settings }, { revalidate: false });
      toast.success("Company details saved: new and open quotations use them");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid max-w-5xl gap-6">
      <Card title="Company" subtitle="Shown on every quotation and tax invoice" icon={Building2}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Brand">{text("brand", { maxLength: 80 })}</Field>
          <Field label="Tagline">{text("tagline", { maxLength: 200 })}</Field>
          <Field label="Legal name" className="sm:col-span-2">
            {text("legalName", { maxLength: 200 })}
          </Field>
          <Field label="Address" className="sm:col-span-2">
            <textarea className="input" rows={2} maxLength={500} value={s.address} onChange={(e) => set("address", e.target.value)} />
          </Field>
          <Field label="Phone / WhatsApp">{text("phone", { maxLength: 60 })}</Field>
          <Field label="Email">{text("email", { maxLength: 120, type: "email" })}</Field>
          <Field label="Website">{text("website", { maxLength: 120 })}</Field>
          <Field label="TRN (VAT number)">{text("trn", { maxLength: 40 })}</Field>
          <Field label="Warehouse map link" hint="Sent with self-pickup quotations" className="sm:col-span-2">
            {text("mapLink", { maxLength: 500, placeholder: "https://maps.app.goo.gl/…" })}
          </Field>
        </div>
      </Card>

      <Card title="Defaults for new quotations" icon={ScrollText}>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Currency">
            <select className="input" value={s.currency} onChange={(e) => set("currency", e.target.value)}>
              {data.currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field label="VAT %">
            <input className="input" type="number" min={0} max={30} step="0.5" value={s.vatRate} onChange={(e) => set("vatRate", Number(e.target.value))} />
          </Field>
          <Field label="Valid for (working days)">
            <input className="input" type="number" min={0} max={365} value={s.validityDays} onChange={(e) => set("validityDays", Number(e.target.value))} />
          </Field>
          <Field label="Number code" hint={`QT-${s.numberCode ? `${s.numberCode.toUpperCase()}-` : ""}YYMMDD-01`}>
            <input className="input uppercase" maxLength={8} value={s.numberCode} onChange={(e) => set("numberCode", e.target.value.replace(/[^A-Za-z0-9]/g, ""))} />
          </Field>
          <Field label="Quotation terms" className="sm:col-span-2">
            <textarea className="input" rows={5} maxLength={4000} value={s.terms} onChange={(e) => set("terms", e.target.value)} />
          </Field>
          <Field label="Invoice terms" className="sm:col-span-2">
            <textarea className="input" rows={5} maxLength={2000} value={s.invoiceTerms} onChange={(e) => set("invoiceTerms", e.target.value)} />
          </Field>
          <Field label="Guarantee title" hint="Shown when a part has a warranty" className="sm:col-span-2">
            {text("guaranteeTitle", { maxLength: 80 })}
          </Field>
          <Field label="Guarantee text" className="sm:col-span-2">
            <textarea className="input" rows={2} maxLength={1000} value={s.guarantee} onChange={(e) => set("guarantee", e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card title="Bank details" subtitle="For bank-transfer payments; leave empty to hide them on quotations" icon={Landmark}>
        <div className="grid gap-4 sm:grid-cols-2">
          {(
            [
              ["bankName", "Bank"],
              ["accountName", "Account name"],
              ["accountNumber", "Account number"],
              ["iban", "IBAN"],
              ["swift", "SWIFT / BIC"],
              ["branch", "Branch"],
            ] as const
          ).map(([k, label]) => (
            <Field key={k} label={label}>
              <input className="input" value={s.bank[k]} maxLength={k === "accountName" ? 200 : 120} onChange={(e) => setBank(k, e.target.value)} />
            </Field>
          ))}
        </div>
      </Card>

      <div className="flex justify-end">
        <Button onClick={save} loading={saving}>
          Save company details
        </Button>
      </div>
    </div>
  );
}
