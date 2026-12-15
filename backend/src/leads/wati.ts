/** WATI (WhatsApp Team Inbox) API: send a reply. Swappable in tests. */
import type { Types } from "mongoose";
import { decrypt } from "../lib/crypto";
import { WatiSettings } from "./models";

export const watiDeps = { fetch: (...a: Parameters<typeof fetch>) => fetch(...a) };

/** "https://live-mt-server.wati.io/12345/" -> "https://live-mt-server.wati.io/12345" (an "/api/v1" suffix pasted too is dropped) */
export const cleanEndpoint = (s: string) => String(s ?? "").trim().replace(/\/+$/, "").replace(/\/api(\/v1)?$/i, "");

export class WatiError extends Error {
  status = 400;
}

async function settingsOf(userId: Types.ObjectId | string) {
  const st = await WatiSettings.findOne({ userId });
  if (!st?.endpoint || !st.tokenEnc) throw new WatiError("Connect WATI first (Leads > Settings)");
  return { st, base: cleanEndpoint(st.endpoint), token: decrypt(st.tokenEnc).replace(/^Bearer\s+/i, "") };
}

/** Send a free-form WhatsApp message (allowed within 24 hours of the customer's last message). */
export async function sendSessionMessage(userId: Types.ObjectId | string, waId: string, text: string) {
  const { base, token } = await settingsOf(userId);
  const url = `${base}/api/v1/sendSessionMessage/${encodeURIComponent(waId)}?messageText=${encodeURIComponent(text)}`;
  let res: Response;
  try {
    res = await watiDeps.fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  } catch (e: any) {
    throw new WatiError(`Couldn't reach WATI: ${e?.message ?? e}`);
  }
  const body: any = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) throw new WatiError("WATI refused the access token - check it in Leads > Settings");
  if (!res.ok || body?.result === false || body?.ok === false || (body?.result && body.result !== "success" && body.result !== true)) {
    throw new WatiError(`WATI didn't send it: ${body?.info || body?.message || body?.result || `HTTP ${res.status}`}`);
  }
  return { id: String(body?.message?.id ?? "") };
}
