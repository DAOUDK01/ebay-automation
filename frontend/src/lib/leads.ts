/** WhatsApp leads (from WATI): types shared by the Leads pages. */

export const LEAD_STATUSES = [
  { key: "new", label: "New" },
  { key: "sourcing", label: "Sourcing" },
  { key: "quoted", label: "Quoted" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number]["key"];

export type Availability = "in_stock" | "vendor" | "possible" | "not_found" | "unknown";

/** green / yellow / blue / red / grey, with the words shown next to the colour */
export const AVAIL: Record<Availability, { label: string; tile: string; color: "green" | "yellow" | "blue" | "red" | "gray"; dot: string; row: string }> = {
  in_stock: { label: "In stock", tile: "We have it", color: "green", dot: "bg-emerald-500", row: "border-l-emerald-500" },
  vendor: { label: "Vendor has it", tile: "Vendor has it", color: "yellow", dot: "bg-amber-400", row: "border-l-amber-400" },
  possible: { label: "Possible match", tile: "Possible match", color: "blue", dot: "bg-sky-500", row: "border-l-sky-500" },
  not_found: { label: "Not in stock", tile: "Not in stock", color: "red", dot: "bg-rose-500", row: "border-l-rose-500" },
  unknown: { label: "Needs details", tile: "Needs details", color: "gray", dot: "bg-slate-300", row: "border-l-slate-200" },
};

export interface Match {
  id: string;
  source: "ebay" | "vendor";
  title: string;
  quantity: number | null;
  inStock: boolean;
  price: number | null;
  currency: string;
  condition: string;
  url: string;
  where: string;
  cost: number | null;
  leadTimeDays: number | null;
  partNumbers: string[];
  fitment: string;
  yearOk: boolean | null;
  /** where the part goes ("front left"); older checks don't have it */
  position?: string;
  /** the customer asked for another side */
  positionConflict?: string;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export interface Lead {
  id: string;
  waId: string;
  name: string;
  source: string;
  status: LeadStatus;
  availability: Availability;
  car: { make: string; model: string; year: string; vin: string };
  vehicle: string;
  partDescription: string;
  partNumbers: string[];
  ai: { summary: string; matches: Match[]; checkedAt: string | null; error: string };
  /** waiting for the customer to finish typing, then the AI checks it */
  analyzing: boolean;
  assignee: string;
  notes: string;
  lastMessage: string;
  lastMessageAt: string;
  unread: number;
  extractError: string;
  watiLink: string;
  createdAt: string;
}

export interface LeadMessage {
  id: string;
  type: string;
  text: string;
  at: string;
}

export interface LeadSettings {
  webhookUrl: string;
  watiAccount: string;
  team: string[];
  unavailableAssignee: string;
  useClaude: boolean;
  /** Claude model for reading messages, stock checks, part research, column mapping and the team summary */
  aiModel: string;
  autoAssign: boolean;
  /** the last agent reply WATI told us about */
  lastReplyAt: string | null;
  lastWebhookAt: string | null;
  lastError: string;
  /** "missed" = customers wrote and WATI didn't tell us, "quiet" = nothing for hours */
  delivery: "" | "quiet" | "missed";
  /** reading missed conversations from WATI; on = a token is saved */
  catchUp: { on: boolean; running: boolean; checked: number; total: number; found: number; finishedAt: string | null; missedAt: string | null; error: string };
}
