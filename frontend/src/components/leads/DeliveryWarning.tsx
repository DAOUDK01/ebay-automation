import Link from "next/link";
import { Alert } from "@/components/ui";
import { timeAgo } from "@/lib/api";
import type { LeadSettings } from "@/lib/leads";

/** Shown when WATI seems to have stopped sending us messages, with what to do about it. */
export function DeliveryWarning({ s, link }: { s: LeadSettings; link?: boolean }) {
  if (!s.delivery) return null;
  const missed = s.delivery === "missed";
  return (
    <Alert kind={missed ? "error" : "warning"}>
      <p className="font-medium">
        {missed ? "WATI has stopped sending us new messages." : `No WhatsApp message for a while: the last one came ${timeAgo(s.lastWebhookAt)}.`}
      </p>
      <p className="mt-1">
        {missed
          ? `Customers wrote, but WATI didn't pass it on${s.lastWebhookAt ? ` (its last message came ${timeAgo(s.lastWebhookAt)})` : ""}. The catch-up brings them in later instead: new customers within the hour, others within a day.`
          : "It may just be quiet. If customers are writing in WATI, it has stopped passing messages on."}{" "}
        In WATI, open <b>Connectors → Webhooks</b>, edit the address of this tool, set its status to <b>Enabled</b> and save.
        {link && (
          <>
            {" "}
            <Link href="/leads/settings" className="font-medium underline">
              WATI &amp; team
            </Link>
          </>
        )}
      </p>
    </Alert>
  );
}
