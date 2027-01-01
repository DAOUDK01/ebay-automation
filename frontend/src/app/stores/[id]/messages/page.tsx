"use client";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { MessagesInbox } from "@/components/messages/MessagesInbox";

function Inbox() {
  const { id } = useParams<{ id: string }>();
  // ?thread=<id> opens that conversation (links from the dashboard), ?unread=1 starts with the unread ones
  const params = useSearchParams();
  return <MessagesInbox storeId={id} initialThread={params.get("thread")} initialUnread={params.get("unread") === "1"} />;
}

export default function MessagesPage() {
  return (
    <Suspense>
      <Inbox />
    </Suspense>
  );
}
