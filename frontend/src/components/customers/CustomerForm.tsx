"use client";
import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import useSWR from "swr";
import { Alert, Button } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { CONDITIONS, emptyCar, INTERESTS, LOST_REASONS, PART_CATEGORIES, SOURCES, STAGES, TYPES, type CustomerCar, type CustomerFields } from "@/lib/customers";
import type { LeadSettings } from "@/lib/leads";

/** the team's names, kept in Leads > WATI & team */
export function useTeam(current = ""): string[] {
  const { data } = useSWR<{ settings: LeadSettings }>("/leads/settings", fetcher);
  return [...new Set([...(data?.settings.team ?? []), current].filter(Boolean))];
}

const Field = ({ label, children, className }: { label: string; children: ReactNode; className?: string }) => (
  <label className={`block ${className ?? ""}`}>
    <span className="label">{label}</span>
    {children}
  </label>
);

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset>
    <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</legend>
    {children}
  </fieldset>
);

/** Every detail of a customer: used to add one and to edit one. */
export function CustomerForm({
  initial,
  id,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: CustomerFields;
  /** the customer being edited (its own number isn't a duplicate) */
  id?: string;
  submitLabel: string;
  /** rejects with the message to show */
  onSubmit: (f: CustomerFields) => Promise<void>;
  onCancel: () => void;
}) {
  const [f, setF] = useState(initial);
  const [tags, setTags] = useState(initial.tags.join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [known, setKnown] = useState<{ id: string; name: string } | null>(null);
  const team = useTeam(f.assignee);
  const set = (patch: Partial<CustomerFields>) => setF((cur) => ({ ...cur, ...patch }));
  const setCar = (i: number, patch: Partial<CustomerCar>) => set({ vehicles: f.vehicles.map((v, n) => (n === i ? { ...v, ...patch } : v)) });

  const input = (k: keyof CustomerFields, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, className?: string) => (
    <Field label={label} className={className}>
      <input className="input" value={f[k] as string} onChange={(e) => set({ [k]: e.target.value })} {...props} />
    </Field>
  );
  const select = (k: keyof CustomerFields, label: string, options: { key: string; label: string }[]) => (
    <Field label={label}>
      <select className="input" value={f[k] as string} onChange={(e) => set({ [k]: e.target.value })}>
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );

  /** warn before the form is filled in for somebody already saved */
  async function checkPhone() {
    setKnown(null);
    if (!f.phone.trim()) return;
    try {
      const { customer } = await api<{ customer: { id: string; name: string } | null }>(`/customers/lookup?phone=${encodeURIComponent(f.phone)}`);
      if (customer && customer.id !== id) setKnown(customer);
    } catch {
      /* saving checks again */
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSubmit({
        ...f,
        tags: [...new Set(tags.split(",").map((t) => t.trim()).filter(Boolean))],
        vehicles: f.vehicles.filter((v) => v.make.trim() || v.model.trim() || v.year.trim() || v.vin.trim()),
      });
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <Group title="Contact">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {input("name", "Name", { autoFocus: true, maxLength: 120 })}
          {input("phone", "Phone / WhatsApp", { type: "tel", placeholder: "+971 50 123 4567", maxLength: 40, onBlur: checkPhone })}
          {input("otherPhone", "Other phone", { type: "tel", maxLength: 40 })}
          {input("company", "Company", { maxLength: 160 })}
          {select("type", "Type of customer", TYPES)}
          {input("email", "Email", { type: "email", maxLength: 120 })}
        </div>
        <label className="mt-3 inline-flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.doNotCall} onChange={(e) => set({ doNotCall: e.target.checked })} /> Do not call (they asked us not to)
        </label>
        {known && (
          <div className="mt-3">
            <Alert kind="warning">
              This number is already saved for{" "}
              <Link href={`/customers/${known.id}`} className="font-medium underline">
                {known.name}
              </Link>
              .
            </Alert>
          </div>
        )}
      </Group>

      <Group title="What they need">
        <Field label="Parts they want or usually buy">
          <textarea className="input" rows={2} maxLength={1000} placeholder="e.g. front bumper and left headlight, used original" value={f.lookingFor} onChange={(e) => set({ lookingFor: e.target.value })} />
        </Field>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {select("partCategory", "Kind of part", [{ key: "", label: "Not known" }, ...PART_CATEGORIES])}
          {input("partSide", "Side", { placeholder: "e.g. front right", maxLength: 60 })}
          {select("partCondition", "New or used", [{ key: "", label: "Not said" }, ...CONDITIONS])}
        </div>
        <div className="mt-3 space-y-2">
          <span className="label">Their vehicles</span>
          {f.vehicles.map((v, i) => (
            <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_5rem_1.5fr_auto]">
              <input className="input" aria-label="Make" placeholder="Make" maxLength={60} value={v.make} onChange={(e) => setCar(i, { make: e.target.value })} />
              <input className="input" aria-label="Model" placeholder="Model" maxLength={60} value={v.model} onChange={(e) => setCar(i, { model: e.target.value })} />
              <input className="input" aria-label="Year" placeholder="Year" inputMode="numeric" maxLength={4} value={v.year} onChange={(e) => setCar(i, { year: e.target.value })} />
              <input className="input" aria-label="VIN" placeholder="VIN / chassis no." maxLength={17} value={v.vin} onChange={(e) => setCar(i, { vin: e.target.value })} />
              <Button type="button" variant="ghost" size="sm" aria-label="Remove vehicle" onClick={() => set({ vehicles: f.vehicles.filter((_, n) => n !== i) })}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button type="button" variant="secondary" size="sm" onClick={() => set({ vehicles: [...f.vehicles, emptyCar()] })}>
            <Plus className="h-3.5 w-3.5" /> Add vehicle
          </Button>
        </div>
      </Group>

      <Group title="Sales">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {select("stage", "Stage", STAGES)}
          {select("interest", "Interest", INTERESTS)}
          {select("source", "How they found us", SOURCES)}
          {select("assignee", "Assigned to", [{ key: "", label: "Nobody" }, ...team.map((t) => ({ key: t, label: t }))])}
          <Field label="Deal value (AED)">
            <input className="input" type="number" min={0} step="any" placeholder="uses their quotation" value={f.dealValue || ""} onChange={(e) => set({ dealValue: Math.max(0, Number(e.target.value) || 0) })} />
          </Field>
          {input("closeOn", "Expected to close on", { type: "date" })}
          {input("followUpOn", "Follow up on", { type: "date" })}
          {input("followUpNote", "Follow-up reminder", { placeholder: "e.g. send the price", maxLength: 300 })}
          {f.stage === "lost" && input("lostReason", "Why lost", { placeholder: "e.g. price too high", maxLength: 300, list: "lost-reasons" }, "sm:col-span-2 lg:col-span-3")}
        </div>
      </Group>

      <datalist id="lost-reasons">
        {LOST_REASONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      <Group title="Address and billing">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {input("city", "City / emirate", { maxLength: 80 })}
          {input("country", "Country", { maxLength: 60 })}
          {input("language", "Language they prefer", { placeholder: "e.g. Arabic", maxLength: 40 })}
          {input("address", "Delivery address", { maxLength: 500 }, "sm:col-span-2")}
          {input("trn", "TRN (VAT number)", { maxLength: 40 })}
        </div>
      </Group>

      <Group title="Other">
        <div className="space-y-3">
          <Field label="Tags, separated by commas">
            <input className="input" placeholder="e.g. VIP, bulk buyer" value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
          <Field label="Notes">
            <textarea className="input" rows={3} maxLength={4000} value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
        </div>
      </Group>

      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" loading={busy}>
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
