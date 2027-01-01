"use client";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { Button, cx } from "./ui";
import { toast } from "./toast";

/**
 * "Reconnect eBay", shown on every store page when:
 *  - eBay refused the account's saved connection (`rejectedAt`): nothing reaches eBay until it is reconnected;
 *  - or the account was connected before new eBay permissions were added (orders, finances, ...).
 */
export function ReconnectBanner({
  features,
  rejectedAt,
  ebayUserId,
  service,
}: {
  features: string[];
  rejectedAt?: string | null;
  ebayUserId?: string;
  /** a Customer Service account: come back there afterwards */
  service?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (!rejectedAt && !features.length) return null;
  const rejected = !!rejectedAt;
  async function reconnect() {
    setBusy(true);
    try {
      const { url } = await api<{ url: string }>(`/ebay/connect-url${service ? "?service=1" : ""}`);
      window.location.href = url;
    } catch (e: any) {
      toast.error(e.message);
      setBusy(false);
    }
  }
  const since = rejectedAt
    ? new Date(rejectedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
  return (
    <div
      className={cx(
        "mb-6 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3",
        rejected ? "border-rose-200 bg-rose-50" : "border-amber-200 bg-amber-50",
      )}
    >
      <KeyRound className={cx("h-5 w-5 shrink-0", rejected ? "text-rose-600" : "text-amber-600")} />
      <div className={cx("min-w-0 flex-1 text-sm", rejected ? "text-rose-900" : "text-amber-900")}>
        {rejected ? (
          <>
            <b>eBay stopped accepting this account&apos;s connection</b> (since {since}). The optimizer, orders, returns,
            messages and finances can&apos;t reach eBay until you reconnect.
            {ebayUserId && (
              <>
                {" "}
                Sign in to eBay as <b>{ebayUserId}</b>.
              </>
            )}{" "}
            Your settings and data stay as they are.
          </>
        ) : (
          <>
            <b>Reconnect this eBay account</b> to turn on {features.join(", ")}. eBay needs your permission once. Your
            settings and data stay as they are.
          </>
        )}
      </div>
      <Button size="sm" onClick={reconnect} loading={busy}>
        Reconnect eBay
      </Button>
    </div>
  );
}
