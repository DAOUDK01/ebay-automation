"use client";
import { Check, Hourglass, MessageCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR, { mutate as mutateAll } from "swr";
import { CallButton } from "@/components/phone/CallButton";
import { toast } from "@/components/toast";
import { Badge, Button, cx } from "@/components/ui";
import { api, fetcher, openedChat, timeAgo } from "@/lib/api";
import { live } from "@/lib/live";
import { HOME } from "@/lib/nav";
import type { Promised, Promises } from "@/lib/team";

// also in the background: that is when the desktop reminder matters
export const usePromises = () => useSWR<Promises>("/team/promises", fetcher, { ...live(60_000), refreshWhenHidden: true, revalidateOnFocus: false });

/** Customers who were told "we will let you know" and heard nothing since. `showBy`: also who said it. */
export function PromiseList({ promises, showBy, empty }: { promises: Promised[]; showBy?: boolean; empty: string }) {
  const [busy, setBusy] = useState("");
  async function done(p: Promised) {
    setBusy(p.id);
    try {
      await api(`/team/promises/${p.id}/done`, { method: "POST" });
      toast.success(`${p.name} is off the list`);
    } catch (e: any) {
      toast.error(e.message);
    }
    await mutateAll("/team/promises");
    void mutateAll("/team");
    setBusy("");
  }
  if (!promises.length) return <p className="px-5 py-6 text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-900/5">
      {promises.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 text-sm">
          <div className="min-w-[14rem] flex-1">
            <p className="flex flex-wrap items-center gap-2">
              {p.customerId ? (
                <Link href={`/customers/${p.customerId}`} className="font-medium text-slate-900 hover:underline">
                  {p.name}
                </Link>
              ) : (
                <span className="font-medium text-slate-900">{p.name}</span>
              )}
              {p.due && <Badge color="red">Answer now</Badge>}
            </p>
            <p dir="auto" className="mt-0.5 line-clamp-2 break-words text-left text-slate-600">
              &ldquo;{p.text}&rdquo;
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {showBy && <span className={cx("font-medium", p.memberId ? "text-slate-700" : "text-amber-700")}>{p.by} · </span>}
              Promised {timeAgo(p.promisedAt)}
              {p.lastAt !== p.promisedAt && `, again ${timeAgo(p.lastAt)}`}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {p.chatLink && (
              <a
                href={p.chatLink}
                onClick={() => openedChat(p.name)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-sm font-medium text-emerald-700 hover:bg-emerald-50"
              >
                <MessageCircle className="h-4 w-4" /> Open chat
              </a>
            )}
            <CallButton number={p.phone} name={p.name} />
            <Button size="sm" variant="secondary" loading={busy === p.id} title="They were answered another way" onClick={() => done(p)}>
              <Check className="h-4 w-4" /> Answered
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Reminders this tab has shown already. Outside the component: every section has its own page frame. */
let reminded: Set<string> | null = null;
const canNotify = () => typeof Notification !== "undefined";

/** For members: how many customers wait for an answer they promised. A new one also shows as a message, and on the desktop if they want. */
export function PromiseBell() {
  const { data } = usePromises();
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const due = data?.promises.filter((p) => p.due) ?? [];

  useEffect(() => setPermission(canNotify() ? Notification.permission : "unsupported"), []);
  useEffect(() => {
    if (!data) return;
    const now = data.promises.filter((p) => p.due);
    const id = (p: Promised) => `${p.id}:${p.lastAt}`;
    const first = !reminded;
    const news = now.filter((p) => !reminded?.has(id(p)));
    reminded = new Set([...(reminded ?? []), ...now.map(id)]);
    if (!news.length) return;
    const text = news.length === 1 ? `${news[0].name} is still waiting for the answer you promised` : `${news.length} customers are still waiting for an answer you promised`;
    if (!first && canNotify() && Notification.permission === "granted" && document.hidden) {
      try {
        new Notification("Answer your customers", { body: text, tag: id(news[0]) });
        return;
      } catch {
        /* phones only allow this from a service worker */
      }
    }
    toast.info(text);
  }, [data]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={due.length ? `Promised answers, ${due.length} overdue` : "Promised answers"}
        className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
      >
        <Hourglass className="h-5 w-5" />
        {due.length > 0 && (
          <span aria-hidden className="absolute -right-0.5 -top-0.5 min-w-[1.125rem] rounded-full bg-rose-600 px-1 text-center text-[10px] font-bold leading-[1.125rem] tabular-nums text-white ring-2 ring-white">
            {due.length > 99 ? "99+" : due.length}
          </span>
        )}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-14 z-40 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[28rem]">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">You promised an answer</h2>
            <Link href={HOME} onClick={() => setOpen(false)} className="text-xs font-medium text-brand-700 hover:underline">
              Dashboard
            </Link>
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            <PromiseList promises={data?.promises ?? []} empty="No customer is waiting for an answer you promised." />
          </div>
          {permission === "default" && (
            <button
              type="button"
              onClick={async () => setPermission(await Notification.requestPermission())}
              className="w-full border-t border-slate-100 px-4 py-3 text-left text-xs font-medium text-brand-700 hover:bg-slate-50"
            >
              Also remind me on this computer while the Hub is open in another tab
            </button>
          )}
        </div>
      )}
    </div>
  );
}
