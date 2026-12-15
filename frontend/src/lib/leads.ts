/** WhatsApp lead inbox (WATI): types shared by the Leads pages. */

export const LEAD_STATUSES = [
  { key: "new", label: "New" },
  { key: "sourcing", label: "Sourcing" },
  { key: "quoted", label: "Quoted" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number]["key"];

export type Availability = "in_stock" | "vendor" | "not_found" | "unknown";

/** green / yellow / red / grey, with the words shown next to the colour */
export const AVAIL: Record<Availability, { label: string; color: "green" | "yellow" | "red" | "gray"; dot: string; row: string }> = {
  in_stock: { label: "In stock", color: "green", dot: "bg-emerald-500", row: "border-l-emerald-500" },
  vendor: { label: "Vendor has it", color: "yellow", dot: "bg-amber-400", row: "border-l-amber-400" },
  not_found: { label: "Not available", color: "red", dot: "bg-rose-500", row: "border-l-rose-500" },
  unknown: { label: "No part number", color: "gray", dot: "bg-slate-300", row: "border-l-slate-200" },
};

export interface PartCheck {
  partNumber: string;
  ebayQuantity: number;
  ebayListings: number;
  vendorQuantity: number;
  vendorInStock: number;
  vendors: number;
  listing: null | { title: string; price: number; currency: string; quantity: number | null; url: string; storeName: string; condition: string };
  vendor: null | { vendorName: string; quantity: number | null; inStock: boolean | null; cost: number | null; price: number | null; leadTimeDays: number | null; condition: string };
  fits: "" | "yes" | "likely" | "no" | "unknown";
  fitsReason: string;
}

export interface Lead {
  id: string;
  waId: string;
  name: string;
  source: string;
  status: LeadStatus;
  availability: Availability;
  partNumbers: string[];
  vehicle: string;
  partDescription: string;
  checks: PartCheck[];
  assignee: string;
  notes: string;
  lastMessage: string;
  lastMessageAt: string;
  lastInboundAt: string | null;
  unread: number;
  checkedAt: string | null;
  extractError: string;
  createdAt: string;
}

export interface LeadMessage {
  id: string;
  direction: "in" | "out";
  type: string;
  text: string;
  at: string;
  by: string;
}

export interface WatiSettings {
  connected: boolean;
  endpoint: string;
  hasToken: boolean;
  webhookUrl: string;
  team: string[];
  unavailableAssignee: string;
  useClaude: boolean;
  lastWebhookAt: string | null;
  lastError: string;
}
