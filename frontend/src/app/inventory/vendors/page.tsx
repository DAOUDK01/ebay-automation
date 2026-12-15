"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import useSWR from "swr";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Empty, Spinner } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import type { Vendor, VendorSummary } from "@/lib/master";

export default function VendorsPage() {
  const router = useRouter();
  const { data, error } = useSWR<{ vendors: VendorSummary[] }>("/master/vendors", fetcher);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [lead, setLead] = useState("");
  const [saving, setSaving] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const { vendor } = await api<{ vendor: Vendor }>("/master/vendors", {
        body: { name, contact, leadTimeDays: lead.trim() ? Number(lead) : null },
      });
      toast.success(`${vendor.name} added - now add their stock sheets`);
      router.push(`/inventory/vendors/${vendor.id}`);
    } catch (err: any) {
      toast.error(err.message);
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card
        title="Vendors"
        actions={
          !adding && (
            <Button size="sm" onClick={() => setAdding(true)}>
              Add vendor
            </Button>
          )
        }
      >
        {adding && (
          <form onSubmit={add} className="mb-6 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-[1.2fr_1.5fr_0.7fr_auto]">
            <div>
              <label className="label">Name</label>
              <input className="input" required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label className="label">Contact (optional)</label>
              <input className="input" placeholder="Phone, email, rep" value={contact} onChange={(e) => setContact(e.target.value)} />
            </div>
            <div>
              <label className="label">Lead time (days)</label>
              <input className="input" type="number" min={0} max={365} value={lead} onChange={(e) => setLead(e.target.value)} />
            </div>
            <div className="flex items-end gap-2">
              <Button type="submit" loading={saving} disabled={!name.trim()}>
                Add
              </Button>
              <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
        {error && <Alert>{error.message}</Alert>}
        {!data ? (
          <Spinner />
        ) : !data.vendors.length ? (
          <Empty title="No vendors yet">Add a vendor, then upload their stock sheets (CSV or Excel) or paste links to them, such as Google Sheets.</Empty>
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2">Vendor</th>
                  <th className="px-3 py-2 text-right">Parts</th>
                  <th className="px-3 py-2 text-right">Sheets</th>
                  <th className="px-3 py-2">Last import</th>
                  <th className="px-3 py-2">Sheet links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.vendors.map((v) => (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2">
                      <Link href={`/inventory/vendors/${v.id}`} className="font-medium text-brand-700 hover:underline">
                        {v.name}
                      </Link>
                      <div className="text-xs text-slate-500">{[v.contact, v.leadTimeDays !== null && `${v.leadTimeDays} day lead time`].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-semibold">{v.itemCount.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right text-slate-600">{v.sheetCount}</td>
                    <td className="px-3 py-2 text-slate-600">{v.lastImport?.at ? `${timeAgo(v.lastImport.at)} · ${v.lastImport.fileName}` : <span className="text-slate-400">never</span>}</td>
                    <td className="px-3 py-2">
                      {v.links.total ? (
                        <div className="flex flex-wrap gap-1">
                          {v.links.failing > 0 && <Badge color="red">{v.links.failing} failing</Badge>}
                          {v.links.scheduled > 0 && <Badge color="green">{v.links.scheduled} automatic</Badge>}
                          {v.links.total - v.links.scheduled > 0 && <Badge>{v.links.total - v.links.scheduled} by hand</Badge>}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
