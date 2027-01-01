"use client";
import { useState } from "react";
import { PromiseList, usePromises } from "@/components/team/Promises";
import { Alert, Card, Loading, Stat } from "@/components/ui";

export default function PromisesPage() {
  const { data, error } = usePromises();
  const [by, setBy] = useState("");
  const [dueOnly, setDueOnly] = useState(false);
  if (error && !data) return <Alert>{error.message}</Alert>;
  if (!data) return <Loading />;
  const names = [...new Set(data.promises.map((p) => p.by))].sort((a, b) => a.localeCompare(b));
  const shown = data.promises.filter((p) => (!by || p.by === by) && (!dueOnly || p.due));
  const day = data.promises.filter((p) => Date.now() - Date.parse(p.lastAt) > 24 * 3600_000).length;
  return (
    <div className="space-y-6">
      {error && <Alert kind="warning">Couldn&apos;t refresh: {error.message}</Alert>}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Customers waiting" value={data.promises.length} hint="Told “we will let you know”" />
        <Stat label={`Longer than ${data.afterHours} hours`} value={data.promises.filter((p) => p.due).length} tone={data.promises.some((p) => p.due) ? "red" : "default"} hint="The member is reminded" />
        <Stat label="Longer than a day" value={day} tone={day ? "red" : "default"} />
      </div>
      <Card
        title="Promised an answer, still waiting"
        subtitle="A member wrote something like “we are checking and will let you know”, and no real answer followed. Longest waiting first."
        bodyClassName="p-0"
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} /> Overdue only
            </label>
            <select className="input w-auto" aria-label="Who promised" value={by} onChange={(e) => setBy(e.target.value)}>
              <option value="">Everybody</option>
              {names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </div>
        }
      >
        <PromiseList promises={shown} showBy empty={data.promises.length ? "Nobody matches." : "No customer is waiting for a promised answer."} />
      </Card>
      <p className="text-xs text-slate-500">
        A customer leaves this list by a real answer in WATI, a call, or &quot;Answered&quot;. The Hub recognises the usual phrases in English, Arabic and Urdu, so an unusual wording can be missed.
      </p>
    </div>
  );
}
