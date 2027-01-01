"use client";
import { ExternalLink, MailOpen, Mail } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { DeadlineBadge } from "@/components/returns/DeadlineBadge";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Spinner, cx } from "@/components/ui";
import { api, dateTime, fetcher, money } from "@/lib/api";
import { ebayItemUrl, RECENT_MESSAGES, type HistoryMessage, type HistoryResponse, type ThreadDetailResponse } from "@/lib/messages";
import { humanize } from "@/lib/returns";
import { Assistant } from "./Assistant";
import { ReplyBox } from "./ReplyBox";

export function ThreadView({ storeId, threadId, onChanged }: { storeId: string; threadId: string; onChanged: () => void }) {
  const key = `/stores/${storeId}/messages/threads/${threadId}`;
  const { data, error, mutate } = useSWR<ThreadDetailResponse>(key, fetcher);
  // the whole conversation with this buyer, also from eBay: it may take a moment, the chat itself doesn't wait for it
  const { data: history, error: historyError, mutate: mutateHistory } = useSWR<HistoryResponse>(`${key}/history`, fetcher, { revalidateOnFocus: false });
  const [showAll, setShowAll] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const markedFor = useRef("");
  const [found, setFound] = useState({ text: "", n: 0 });

  async function setRead(read: boolean) {
    try {
      const r = await api<{ warning: string }>(`${key}/read`, { body: { read } });
      if (r.warning) toast.info(r.warning);
      await mutate();
      onChanged();
      globalMutate(`/stores/${storeId}/counts`);
      globalMutate("/service");
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  // opening an unread conversation marks it read (once per open)
  useEffect(() => {
    if (data && data.thread.unread > 0 && markedFor.current !== threadId) {
      markedFor.current = threadId;
      setRead(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, threadId]);

  const everything = useMemo<HistoryMessage[]>(() => {
    const own = data?.messages ?? [];
    if (!history) return own;
    // what arrived after the history was read comes from the chat itself
    const fresh = new Map(own.map((m) => [m._id, m]));
    const known = new Set(history.messages.map((m) => m._id));
    const rows = history.messages.map((m) => (fresh.has(m._id) ? { ...m, read: fresh.get(m._id)!.read, body: fresh.get(m._id)!.body || m.body } : m));
    return [...rows, ...own.filter((m) => !known.has(m._id))];
  }, [data, history]);
  const shown = showAll ? everything : everything.slice(-RECENT_MESSAGES);
  const older = everything.length - shown.length;

  // stay at the newest message, but not when the older ones were just opened above it
  const newest = everything.at(-1)?._id;
  useEffect(() => {
    if (!showAll) bottom.current?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest, shown.length]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [newest]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!data)
    return (
      <div className="flex justify-center py-16 text-slate-400">
        <Spinner />
      </div>
    );
  const { thread, listing, cases } = data;

  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900">{thread.buyer}</div>
          <div className="truncate text-xs text-slate-500">{thread.subject}</div>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setRead(thread.unread === 0 ? false : true)}>
          {thread.unread === 0 ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}
          {thread.unread === 0 ? "Mark unread" : "Mark read"}
        </Button>
      </header>

      {(thread.itemId || cases.length > 0) && (
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 bg-slate-50 px-5 py-2.5 text-sm">
          {listing?.imageUrl && <img src={listing.imageUrl} alt="" className="h-10 w-10 rounded object-cover" />}
          {thread.itemId && (
            <div className="min-w-0 flex-1">
              <Link href={`/stores/${storeId}/listings/${thread.itemId}`} className="block truncate font-medium text-brand-700 hover:underline">
                {listing?.title || thread.itemTitle || `Item ${thread.itemId}`}
              </Link>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                {listing?.price !== undefined && <span>{money(listing.price)}</span>}
                <a href={ebayItemUrl(thread.itemId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-slate-800">
                  #{thread.itemId} <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          )}
          {cases.map((c) => (
            <Link key={c._id} href={`/stores/${storeId}/returns`} className="inline-flex items-center gap-1.5">
              <Badge color={c.open ? "yellow" : "gray"}>
                {humanize(c.kind)}: {humanize(c.status)}
              </Badge>
              {c.open && <DeadlineBadge respondBy={c.respondBy} />}
            </Link>
          ))}
        </div>
      )}

      <div className="max-h-[55vh] space-y-3 overflow-y-auto px-5 py-4">
        {older > 0 ? (
          <div className="text-center">
            <Button size="sm" variant="secondary" onClick={() => setShowAll(true)}>
              Show {older} older {older === 1 ? "message" : "messages"}
            </Button>
          </div>
        ) : !history && !historyError ? (
          <p role="status" className="text-center text-xs text-slate-400">Looking for older messages…</p>
        ) : (
          <p className="text-center text-xs text-slate-400">
            {historyError ? "Older messages couldn't be loaded." : history?.note || "Start of the conversation"}
          </p>
        )}
        {showAll && everything.length > RECENT_MESSAGES && (
          <div className="text-center">
            <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setShowAll(false)}>
              Show only the last {RECENT_MESSAGES}
            </button>
          </div>
        )}
        {shown.map((m) => (
          <div key={m._id} className={cx("flex flex-col", m.direction === "out" ? "items-end" : "items-start")}>
            {m.other && <div className="mb-1 max-w-[85%] truncate text-[11px] text-slate-500">About another item: {m.itemTitle || `#${m.itemId}`}</div>}
            <div
              className={cx(
                "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm shadow-sm",
                m.direction === "out" ? "rounded-br-sm bg-brand-600 text-white" : "rounded-bl-sm border border-slate-200 bg-white text-slate-800",
              )}
            >
              <div className="whitespace-pre-wrap break-words">{m.body || <em className="opacity-70">{m.subject || "(no text yet - it loads on the next sync)"}</em>}</div>
              <div className={cx("mt-1 text-[11px]", m.direction === "out" ? "text-white/70" : "text-slate-400")}>
                {m.direction === "out" ? "You" : m.sender} · {dateTime(m.receivedAt)}
                {m.direction === "in" && !m.read && " · unread"}
              </div>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <div className="border-t border-slate-100 px-5 py-4">
        <ReplyBox
          storeId={storeId}
          thread={thread}
          found={found}
          onSent={() => {
            mutate();
            mutateHistory();
            onChanged();
            globalMutate(`/stores/${storeId}/counts`);
            globalMutate("/service");
          }}
        />
      </div>
      <Assistant storeId={storeId} threadId={threadId} onUse={(text) => setFound((s) => ({ text, n: s.n + 1 }))} />
    </div>
  );
}
