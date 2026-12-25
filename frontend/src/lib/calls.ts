/** The dialer (backend src/calls). */
type Color = "gray" | "blue" | "indigo" | "yellow" | "green" | "red";

export interface PhoneLine {
  agent: string;
  user: string;
  hasPassword: boolean;
}
export interface PhoneSettings {
  server: string;
  domain: string;
  callerNumber: string;
  dialFormat: "plus" | "zeros" | "local";
  lines: PhoneLine[];
  updatedAt: string | null;
}
export interface Contact {
  type: "customer" | "vendor";
  id: string;
  name: string;
  detail: string;
  phone: string;
  phoneKey: string;
  doNotCall: boolean;
}
export type CallStatus = "active" | "answered" | "no_answer" | "busy" | "failed" | "cancelled" | "missed";
export interface CallRecord {
  id: string;
  direction: "in" | "out";
  via: "line" | "mobile";
  number: string;
  status: CallStatus;
  agent: string;
  contactType: "" | "customer" | "vendor";
  contactId: string;
  contactName: string;
  at: string;
  seconds: number;
  reason: string;
  outcome: string;
  note: string;
}

export const CALL_STATUS: Record<CallStatus, { label: string; color: Color }> = {
  active: { label: "Not finished", color: "gray" },
  answered: { label: "Answered", color: "green" },
  no_answer: { label: "No answer", color: "yellow" },
  busy: { label: "Busy", color: "yellow" },
  failed: { label: "Didn't go through", color: "red" },
  cancelled: { label: "Cancelled", color: "gray" },
  missed: { label: "Missed", color: "red" },
};
export const OUTCOMES = [
  { key: "interested", label: "Interested" },
  { key: "wants_price", label: "Wants a price" },
  { key: "call_back", label: "Call back later" },
  { key: "not_interested", label: "Not interested" },
  { key: "wrong_number", label: "Wrong number" },
  { key: "other", label: "Other" },
];

/** 125 -> "2:05" */
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** the hour in the UAE now (0-23) */
export const uaeHour = (at = new Date()) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", hourCycle: "h23" }).format(at));
export const uaeTime = (at = new Date()) => new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Dubai", hour: "numeric", minute: "2-digit" }).format(at);
/** where a contact's page is */
export const contactHref = (type: string, id: string) => (type === "customer" ? `/customers/${id}` : type === "vendor" ? `/inventory/vendors/${id}` : "");

/** the phone numbers in a vendor's contact text (same rule as the backend's phonesIn) */
export function phonesIn(text: string): string[] {
  const seen = new Set<string>();
  return [...(text ?? "").replace(/\S+@\S+/g, " ").matchAll(/(?<![\w+])(?:\+|\()?\d[\d\s().-]{5,18}\d(?!\w)/g)]
    .map((m) => m[0].trim())
    .filter((n) => {
      const key = n.replace(/\D/g, "").replace(/^0+/, "").replace(/^971/, "");
      return !seen.has(key) && !!seen.add(key);
    });
}
