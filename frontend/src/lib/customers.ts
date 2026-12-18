/** Customers (potential and existing buyers): types and labels shared by the Customers pages. */
import type { Availability, LeadStatus } from "./leads";
import { fmt } from "./quotes";

type Color = "gray" | "blue" | "indigo" | "yellow" | "green" | "red";
interface Option<K extends string = string> {
  key: K;
  label: string;
}

export type Stage = "new" | "contacted" | "interested" | "quoted" | "closing" | "customer" | "lost";
export const STAGES: (Option<Stage> & { color: Color })[] = [
  { key: "new", label: "New", color: "gray" },
  { key: "contacted", label: "Contacted", color: "blue" },
  { key: "interested", label: "Interested", color: "indigo" },
  { key: "quoted", label: "Quoted", color: "yellow" },
  { key: "closing", label: "Close to win", color: "green" },
  { key: "customer", label: "Won", color: "green" },
  { key: "lost", label: "Lost", color: "red" },
];
export const stageOf = (s: string) => STAGES.find((x) => x.key === s) ?? STAGES[0];

export const TYPES: Option[] = [
  { key: "individual", label: "Individual" },
  { key: "workshop", label: "Workshop / garage" },
  { key: "dealer", label: "Parts dealer" },
  { key: "exporter", label: "Exporter" },
  { key: "fleet", label: "Fleet / rental" },
  { key: "insurance", label: "Insurance" },
  { key: "other", label: "Other" },
];
export const SOURCES: Option[] = [
  { key: "whatsapp", label: "WhatsApp" },
  { key: "phone", label: "Phone call" },
  { key: "walk_in", label: "Walk-in" },
  { key: "referral", label: "Referral" },
  { key: "social", label: "Social media" },
  { key: "website", label: "Website" },
  { key: "ebay", label: "eBay" },
  { key: "marketplace", label: "Dubizzle / marketplace" },
  { key: "other", label: "Other" },
];
export const INTERESTS: (Option & { color: Color })[] = [
  { key: "hot", label: "Hot", color: "red" },
  { key: "warm", label: "Warm", color: "yellow" },
  { key: "cold", label: "Cold", color: "blue" },
];
export const ACTIVITIES: Option<LogType>[] = [
  { key: "call", label: "Call" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "visit", label: "Visit" },
  { key: "email", label: "Email" },
  { key: "note", label: "Note" },
];
export const labelOf = (list: Option[], key: string) => list.find((x) => x.key === key)?.label ?? key;

export interface CustomerCar {
  make: string;
  model: string;
  year: string;
  vin: string;
  notes: string;
}
export const emptyCar = (): CustomerCar => ({ make: "", model: "", year: "", vin: "", notes: "" });
export const carText = (v: CustomerCar) => [v.year, v.make, v.model].filter(Boolean).join(" ") || v.vin;

export type LogType = "note" | "call" | "whatsapp" | "visit" | "email";
export interface Activity {
  id: string;
  /** "stage" = moved from one stage to another */
  type: LogType | "stage";
  from: string;
  to: string;
  text: string;
  by: string;
  at: string;
}

/** what the form edits */
export interface CustomerFields {
  name: string;
  company: string;
  type: string;
  phone: string;
  otherPhone: string;
  email: string;
  language: string;
  country: string;
  city: string;
  address: string;
  trn: string;
  source: string;
  stage: Stage;
  lostReason: string;
  /** AED; 0 = their newest quotation counts */
  dealValue: number;
  closeOn: string;
  interest: string;
  lookingFor: string;
  vehicles: CustomerCar[];
  tags: string[];
  assignee: string;
  followUpOn: string;
  followUpNote: string;
  notes: string;
}

export interface Customer extends CustomerFields {
  id: string;
  /** digits with the country code, for wa.me links */
  waNumber: string;
  activities: Activity[];
  lastContactAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerList {
  customers: Customer[];
  total: number;
  page: number;
  pageSize: number;
  stages: Partial<Record<Stage, number>>;
  /** follow-ups due today or earlier */
  due: number;
  today: string;
}

export interface CustomerPage {
  customer: Customer;
  leads: { id: string; status: LeadStatus; availability: Availability; vehicle: string; request: string; at: string }[];
  quotes: { id: string; number: string; invoiceNumber: string; status: string; currency: string; total: number; firstItem: string; createdAt: string }[];
  /** paid quotations, per currency */
  bought: Record<string, number>;
  today: string;
}

export type Money = Record<string, number>;
export const moneyText = (m: Money) => Object.entries(m).map(([cur, n]) => fmt(n, cur)).join(" + ");

export interface Agent {
  /** "" = not assigned */
  name: string;
  open: number;
  quoted: number;
  closing: number;
  closingValue: Money;
  overdue: number;
  contacts: number;
  added: number;
  toClosing: number;
  won: number;
  wonValue: Money;
  lost: number;
}
export interface Deal {
  id: string;
  name: string;
  phone: string;
  stage: Stage;
  interest: string;
  assignee: string;
  lookingFor: string;
  vehicle: string;
  value: { amount: number; currency: string } | null;
  closeOn: string;
  followUpOn: string;
  followUpNote: string;
  lastContactAt: string | null;
  stageAt: string;
}
/** the team's day */
export interface TeamReport {
  day: string;
  today: string;
  team: string[];
  totals: { closing: number; closingValue: Money; quoted: number; open: number; overdue: number; contacts: number; won: number; wonValue: Money; lost: number };
  agents: Agent[];
  deals: Deal[];
  events: (Activity & { customerId: string; name: string })[];
  unassigned: { count: number; leads: { id: string; name: string; vehicle: string; availability: Availability; request: string; at: string }[] };
}

export const emptyCustomer = (): CustomerFields => ({
  name: "", company: "", type: "individual", phone: "", otherPhone: "", email: "", language: "", country: "United Arab Emirates", city: "", address: "", trn: "",
  source: "whatsapp", stage: "new", lostReason: "", dealValue: 0, closeOn: "", interest: "warm", lookingFor: "", vehicles: [], tags: [], assignee: "", followUpOn: "", followUpNote: "", notes: "",
});

export const fieldsOf = (c: Customer): CustomerFields =>
  Object.fromEntries(Object.keys(emptyCustomer()).map((k) => [k, c[k as keyof CustomerFields]])) as unknown as CustomerFields;

export const nameOf = (c: Pick<Customer, "name" | "company" | "phone">) => c.name || c.company || c.phone || "No name";

/** "2026-12-20" -> "20 Dec 2026" (a calendar day: no time zone shift) */
export const dayText = (d: string) =>
  d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";

/** a day some days after another, "2026-12-18" + 3 -> "2026-12-21" */
export const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
