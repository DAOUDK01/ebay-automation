"use client";
import { Headset, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { AppShell } from "@/components/AppShell";
import { toast } from "@/components/toast";
import { Alert, Button, Card, cx, Empty, Loading, PageHeader } from "@/components/ui";
import { api, fetcher, timeAgo } from "@/lib/api";
import { live } from "@/lib/live";

interface Account {
  id: string;
  name: string;
  ebayUserId: string;
  /** false: one of "All stores" that is shown here too */
  serviceOnly: boolean;
  unread: number;
  toShip: number;
  returns: number;
  checkedAt: string | null;
  error: string;
  rejectedAt: string | null;
}
interface Service {
  accounts: Account[];
  unread: number;
  others: { id: string; name: string }[];
}

function CustomerService() {
  const params = useSearchParams();
  const router = useRouter();
  const { data, error, mutate } = useSWR<Service>("/service", fetcher, live(20_000));
  const [connecting, setConnecting] = useState(false);
  const [help, setHelp] = useState(false);
  const [pasted, setPasted] = useState("");
  const connected = params.get("connected");
  const ebayError = params.get("ebayError");

  async function connect() {
    setConnecting(true);
    try {
      const { url } = await api<{ url: string }>("/ebay/connect-url?service=1");
      window.location.href = url;
    } catch (e: any) {
      toast.error(e.message);
      setConnecting(false);
    }
  }

  // eBay sent the browser back through the API's own address: finish as the signed-in user
  const code = params.get("ebayCode");
  const state = params.get("ebayState");
  const finishing = useRef(false); // the code works only once
  useEffect(() => {
    if (!code || !state || finishing.current) return;
    finishing.current = true;
    setConnecting(true);
    api<{ store: { name: string } }>("/ebay/exchange", { body: { code, state } })
      .then(({ store }) => {
        router.replace(`/service?connected=${encodeURIComponent(store.name)}`);
        mutate();
      })
      .catch((e: any) => router.replace(`/service?ebayError=${encodeURIComponent(e.message)}`))
      .finally(() => setConnecting(false));
  }, [code, state, router, mutate]);

  async function finishPasted() {
    setConnecting(true);
    try {
      const { store } = await api<{ store: { name: string } }>("/ebay/exchange", { body: { redirectUrl: pasted } });
      setPasted("");
      setHelp(false);
      router.replace(`/service?connected=${encodeURIComponent(store.name)}`);
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setConnecting(false);
    }
  }

  async function show(id: string, shown: boolean) {
    try {
      await api(`/service/${id}`, { method: "PATCH", body: { shown } });
      mutate();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const add = (
    <Button onClick={connect} loading={connecting}>
      {!connecting && <Plus className="h-4 w-4" />} Add eBay account
    </Button>
  );
  return (
    <div className="space-y-6">
      <PageHeader
        className="mb-0"
        icon={Headset}
        title="Customer Service"
        description={data?.accounts.length ? `${data.unread} unread ${data.unread === 1 ? "message" : "messages"} in ${data.accounts.length} ${data.accounts.length === 1 ? "account" : "accounts"}` : "Answer the customers of all your eBay accounts from here."}
        actions={
          <>
            <Button variant="secondary" onClick={() => setHelp((v) => !v)} aria-expanded={help}>
              How to connect
            </Button>
            {add}
          </>
        }
      />
      {ebayError && <Alert>The account was not connected: {ebayError}</Alert>}
      {connected && <Alert kind="success">{connected} is connected. Its messages and orders appear within a few minutes, its listings a little later.</Alert>}
      {error && <Alert kind={data ? "warning" : "error"}>Couldn&apos;t load the accounts: {error.message}</Alert>}
      {help && (
        <Card title="How to connect an account">
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
            <li>Click &quot;Add eBay account&quot;. eBay opens its own sign-in page.</li>
            <li>Sign in with the account you want to add, then click Agree.</li>
            <li>You come back here and the account has its card. Do the same for the next account.</li>
          </ol>
          <p className="mt-3 text-sm text-slate-500">Each account is connected once. The Hub never sees its eBay password.</p>
          <div className="mt-4 border-t border-slate-100 pt-4">
            <label htmlFor="pasted" className="text-sm text-slate-600">
              If the page after Agree doesn&apos;t load, copy its full address and paste it here:
            </label>
            <div className="mt-2 flex gap-2">
              <input id="pasted" className="input" placeholder="https://…?code=…" value={pasted} onChange={(e) => setPasted(e.target.value)} />
              <Button variant="secondary" onClick={finishPasted} disabled={!pasted.trim() || connecting}>
                Connect
              </Button>
            </div>
          </div>
        </Card>
      )}
      {!data ? (
        !error && <Loading />
      ) : data.accounts.length ? (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {data.accounts.map((a) => (
            <li key={a.id}>
              <AccountCard a={a} onHide={() => show(a.id, false)} />
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon={Headset} title="No account here yet" action={add}>
          Connect your eBay accounts one by one. Each needs its own eBay sign-in, once.
        </Empty>
      )}
      {!!data?.others.length && (
        <p className="text-sm text-slate-500">
          Not shown here:{" "}
          {data.others.map((o, i) => (
            <span key={o.id}>
              {i > 0 && ", "}
              {o.name} (
              <button type="button" onClick={() => show(o.id, true)} className="font-medium text-brand-700 hover:underline">
                show it
              </button>
              )
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function AccountCard({ a, onHide }: { a: Account; onHide: () => void }) {
  const base = `/stores/${a.id}`;
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
      <Link href={`${base}/messages`} className="border-b border-slate-200 bg-slate-50 px-4 py-3 hover:bg-slate-100">
        <span className="block truncate text-sm font-semibold text-slate-900">{a.name}</span>
        {a.name !== a.ebayUserId && <span className="block truncate text-xs text-slate-500">{a.ebayUserId}</span>}
      </Link>
      <div className="grid flex-1 grid-cols-2 divide-x divide-slate-100">
        <Count href={`${base}/messages${a.unread ? "?unread=1" : ""}`} n={a.unread} label="Unread messages" strong />
        <Count href={`${base}/orders`} n={a.toShip} label="Orders to ship" />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
        {a.rejectedAt ? (
          <Link href={`${base}/messages`} className="font-medium text-rose-700 hover:underline">
            Reconnect needed
          </Link>
        ) : a.error ? (
          <span className="truncate text-amber-700" title={a.error}>
            Last check failed
          </span>
        ) : (
          <span>{a.checkedAt ? `Checked ${timeAgo(a.checkedAt)}` : "Reading messages…"}</span>
        )}
        {a.returns > 0 && (
          <Link href={`${base}/returns`} className="shrink-0 font-medium text-slate-700 hover:underline">
            {a.returns} open {a.returns === 1 ? "return" : "returns"}
          </Link>
        )}
        {!a.serviceOnly && (
          <button type="button" onClick={onHide} className="shrink-0 hover:text-slate-800 hover:underline">
            Hide
          </button>
        )}
      </div>
    </div>
  );
}
const Count = ({ href, n, label, strong }: { href: string; n: number; label: string; strong?: boolean }) => (
  <Link href={href} className="px-4 py-3 hover:bg-slate-50">
    <span className={cx("block text-2xl font-semibold tabular-nums", n && strong ? "text-brand-700" : n ? "text-slate-900" : "text-slate-400")}>{n}</span>
    <span className="block text-xs text-slate-500">{label}</span>
  </Link>
);

export default function ServicePage() {
  return (
    <AppShell header={<span className="text-sm font-medium text-slate-900">Customer Service</span>}>
      <Suspense>
        <CustomerService />
      </Suspense>
    </AppShell>
  );
}
