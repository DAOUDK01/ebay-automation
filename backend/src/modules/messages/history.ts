/**
 * Everything said with one buyer, for an open chat.
 *
 * A chat here is one buyer + one item, and the sync reads 90 days back, so most chats hold only a message or two.
 * This adds the rest when a chat is opened: the same buyer's other chats saved here, and the whole conversation as
 * eBay keeps it (Message API, by buyer name). Nothing is saved: unread counts, replies and drafts don't change.
 */
import type { StoreDocument } from "../../models/Store";
import { SCOPE_MESSAGE } from "../../lib/ebay/auth";
import { logger } from "../../lib/logger";
import { Message } from "./model";
import type { RestApi } from "./push";
import { extractUserText } from "./trading";

const API = "/commerce/message/v1/conversation";
const PAGE = 50; // eBay's maximum
const MAX_CONVERSATIONS = 10;
const MAX_PAGES = 4;
const DAY = 86_400_000;

export interface HistoryRow {
  _id: string;
  direction: "in" | "out";
  sender: string;
  itemId: string;
  itemTitle: string;
  subject: string;
  body: string;
  read: boolean;
  receivedAt: Date | null;
}

const same = (a: unknown, b: unknown) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 300);
const time = (d: Date | null) => (d ? new Date(d).getTime() : 0);

/** The buyer's conversations on eBay, this item's first. `partial`: there was more than we read. */
export async function ebayHistory(api: Pick<RestApi, "get">, seller: string, buyer: string, itemId: string): Promise<{ rows: HistoryRow[]; partial: boolean }> {
  const list: any = await api.get(API, { conversation_type: "FROM_MEMBERS", other_party_username: buyer, limit: PAGE });
  const all: any[] = (list?.conversations ?? []).filter((c: any) => c?.conversationId);
  const itemOf = (c: any) => (c.referenceType === "LISTING" ? String(c.referenceId ?? "") : "");
  const newest = (c: any) => Date.parse(c.latestMessage?.createdDate ?? c.createdDate ?? "") || 0;
  all.sort((a, b) => Number(itemOf(b) === itemId) - Number(itemOf(a) === itemId) || newest(b) - newest(a));
  const chosen = all.slice(0, MAX_CONVERSATIONS);
  let partial = all.length > chosen.length || Number(list?.total ?? 0) > all.length;

  const read = async (c: any): Promise<HistoryRow[]> => {
    const rows: HistoryRow[] = [];
    for (let p = 0, seen = 0; p < MAX_PAGES; p++) {
      const r: any = await api.get(`${API}/${encodeURIComponent(c.conversationId)}`, { conversation_type: "FROM_MEMBERS", limit: PAGE, offset: p * PAGE });
      const messages: any[] = r?.messages ?? [];
      for (const m of messages) {
        const fromBuyer = same(m.senderUsername, buyer);
        // never show somebody else's messages, whatever eBay's filter returned
        if (!fromBuyer && !same(m.recipientUsername, buyer)) continue;
        const at = new Date(m.createdDate ?? "");
        rows.push({
          _id: `ebay:${m.messageId}`,
          direction: fromBuyer ? "in" : "out",
          sender: String(m.senderUsername ?? seller),
          itemId: itemOf(c),
          itemTitle: String(c.conversationTitle ?? ""),
          subject: String(m.subject ?? ""),
          body: extractUserText(String(m.messageBody ?? "")).slice(0, 8000),
          read: true,
          receivedAt: Number.isNaN(at.getTime()) ? null : at,
        });
      }
      seen += messages.length;
      if (!messages.length || seen >= Number(r?.total ?? 0)) return rows;
    }
    partial = true;
    return rows;
  };
  const rows: HistoryRow[] = [];
  for (let i = 0; i < chosen.length; i += 5) rows.push(...(await Promise.all(chosen.slice(i, i + 5).map(read))).flat());
  return { rows, partial };
}

/** Adds eBay's rows to the saved ones. The two calls number messages differently, so the same message is found by its text and time. */
export function mergeHistory(saved: HistoryRow[], fromEbay: HistoryRow[]): HistoryRow[] {
  const out = saved.map((r) => ({ ...r }));
  const used = new Set<HistoryRow>();
  const ids = new Set<string>();
  for (const e of fromEbay) {
    if (ids.has(e._id)) continue;
    ids.add(e._id);
    const text = words(e.body);
    const twins = out.filter((s) => {
      if (used.has(s) || s._id.startsWith("ebay:") || s.direction !== e.direction) return false;
      if (s.itemId && e.itemId && s.itemId !== e.itemId) return false;
      const apart = Math.abs(time(s.receivedAt) - time(e.receivedAt));
      return s.body ? words(s.body) === text && apart < 2 * DAY : apart < 60_000;
    });
    const twin = twins.sort((a, b) => Math.abs(time(a.receivedAt) - time(e.receivedAt)) - Math.abs(time(b.receivedAt) - time(e.receivedAt)))[0];
    if (!twin) {
      out.push({ ...e });
      continue;
    }
    used.add(twin);
    if (!twin.body) twin.body = e.body;
  }
  return out.sort((a, b) => time(a.receivedAt) - time(b.receivedAt));
}

export async function chatHistory(store: StoreDocument, connect: () => Pick<RestApi, "get">, threadKey: string) {
  const at = threadKey.lastIndexOf("|");
  const buyerKey = threadKey.slice(0, at);
  const itemId = threadKey.slice(at + 1);
  const docs = await Message.find({
    storeId: store._id,
    // "buyer|..." up to the character after "|": every chat with this buyer
    threadKey: buyerKey ? { $gte: `${buyerKey}|`, $lt: `${buyerKey}}` } : threadKey,
  })
    .select("direction sender buyer itemId itemTitle subject body read receivedAt threadKey")
    .lean();
  const own = docs.filter((d) => d.threadKey === threadKey);
  if (!own.length) return null;
  const buyer = own.find((d) => d.buyer)?.buyer ?? "";
  const saved: HistoryRow[] = docs.map((d) => ({
    _id: String(d._id),
    direction: d.direction,
    sender: d.sender,
    itemId: d.itemId,
    itemTitle: d.itemTitle,
    subject: d.subject,
    body: d.body,
    read: d.read,
    receivedAt: d.receivedAt ?? null,
  }));

  let rows: HistoryRow[] = [];
  let partial = false;
  let note = "";
  if (buyer) {
    if (!(store.auth?.scopes ?? []).includes(SCOPE_MESSAGE)) note = "Reconnect this eBay account to also see older messages kept on eBay.";
    else
      try {
        ({ rows, partial } = await ebayHistory(connect(), store.ebayUserId, buyer, itemId));
      } catch (e: any) {
        logger.warn(`chat history: ${store.ebayUserId}: ${e?.message ?? e}`);
        note = "Older messages couldn't be read from eBay just now.";
      }
  }
  if (partial) note = "This is a long conversation. The very oldest messages are only on eBay.";

  const merged = mergeHistory(saved, rows);
  // about another item: shown with its name, but not when newer than this chat (then it has its own, newer chat)
  const other = (r: HistoryRow) => Boolean(r.itemId && r.itemId !== itemId);
  const last = Math.max(...merged.filter((r) => !other(r)).map((r) => time(r.receivedAt)));
  return { messages: merged.filter((r) => !other(r) || time(r.receivedAt) <= last).map((r) => ({ ...r, other: other(r) })), note };
}
