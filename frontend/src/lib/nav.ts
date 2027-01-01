/**
 * Sidebar navigation - the single place to register app sections.
 * To add a feature: build its page under src/app/stores/[id]/<path>, then add an item here
 * (remove `soon: true` once it exists).
 */
import {
  BarChart3,
  Boxes,
  Headset,
  CopyX,
  History,
  FileText,
  Inbox,
  LayoutDashboard,
  MessageSquare,
  Phone,
  Megaphone,
  Package,
  Settings,
  ShoppingCart,
  Star,
  Store,
  Truck,
  Undo2,
  UserCheck,
  UserCog,
  Users,
  Wallet,
  Warehouse,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import type { Counts } from "./types";

export interface NavItem {
  label: string;
  icon: LucideIcon;
  /** path relative to the store, e.g. "batches" ("" = store dashboard) */
  path: string;
  /** feature not built yet - shown greyed out with a "Soon" tag */
  soon?: boolean;
  /** account module behind this page (backend src/modules/<key>); "Soon" until the backend says it's ready */
  module?: string;
  /** Counts field shown as a badge, e.g. "awaitingShipment" */
  badge?: keyof Counts;
  description?: string;
  /** where a team member starts, when they may not open `path` itself */
  memberPath?: string;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const STORE_NAV: NavSection[] = [
  {
    title: "Overview",
    items: [{ label: "Dashboard", icon: LayoutDashboard, path: "" }],
  },
  {
    title: "Listings",
    items: [
      { label: "Review & batches", icon: WandSparkles, path: "batches", description: "AI suggestions waiting for approval" },
      { label: "Listings", icon: Package, path: "listings", description: "All active listings and your costs" },
      { label: "Change history", icon: History, path: "history", description: "Everything pushed to eBay, with revert" },
    ],
  },
  {
    title: "Sales",
    items: [
      { label: "Orders", icon: ShoppingCart, path: "orders", module: "orders", badge: "awaitingShipment", description: "Orders, tracking and refunds" },
      { label: "Returns & cases", icon: Undo2, path: "returns", module: "returns", badge: "openReturns", description: "Returns, cancellations and cases" },
      { label: "Messages", icon: MessageSquare, path: "messages", module: "messages", badge: "unreadMessages", description: "Buyer messages" },
      { label: "Feedback", icon: Star, path: "feedback", module: "feedback", badge: "negativeFeedback", description: "Feedback received and left" },
      { label: "Finances", icon: Wallet, path: "finances", module: "finances", description: "Funds, payouts, fees and profit" },
    ],
  },
  {
    title: "Growth",
    items: [
      { label: "Promotions", icon: Megaphone, path: "promotions", module: "promotions", description: "Promoted listings and sales" },
      { label: "Analytics", icon: BarChart3, path: "analytics", module: "analytics", description: "Traffic, sales and account health" },
    ],
  },
  {
    title: "Operations",
    items: [
      { label: "Inventory & restock", icon: Boxes, path: "inventory", module: "inventory", badge: "lowStock", description: "Stock, quantities and relisting" },
      { label: "Duplicate listings", icon: CopyX, path: "duplicates", module: "inventory", description: "Find the same item listed twice and end the extra copies" },
      { label: "Shipping", icon: Truck, path: "shipping", module: "shipping", badge: "awaitingShipment", description: "Ship orders and manage policies" },
    ],
  },
  {
    title: "Store",
    items: [{ label: "Settings", icon: Settings, path: "settings" }],
  },
];

/** What a Customer Service account shows: no optimizer, finances or promotions, and the messages come first. */
export const SERVICE_NAV: NavSection[] = [
  {
    title: "Customers",
    items: ["messages", "orders", "returns"].map((p) => STORE_NAV.flatMap((s) => s.items).find((i) => i.path === p)!),
  },
  {
    title: "Account",
    items: [
      { label: "Listings", icon: Package, path: "listings", description: "All active listings: open, check and edit them" },
      { label: "Settings", icon: Settings, path: "settings" },
    ],
  },
];

export const GLOBAL_NAV: NavItem[] = [
  { label: "Dashboard", icon: LayoutDashboard, path: "/dashboard", description: "Your day at a glance, and your check-in" },
  { label: "All stores", icon: Store, path: "/stores" },
  { label: "Customer Service", icon: Headset, path: "/service", description: "Every eBay account's customer messages in one place" },
  { label: "Master Inventory", icon: Warehouse, path: "/inventory", description: "Stock and fitment across all accounts and vendors" },
  { label: "Leads", icon: Inbox, path: "/leads", description: "WhatsApp part requests, read by AI and checked against our stock" },
  { label: "CRM", icon: Users, path: "/customers", memberPath: "/customers/pipeline", description: "Every lead and customer: team progress, pipeline, follow-ups and reports" },
  { label: "Calls", icon: Phone, path: "/calls", description: "Call customers and vendors, and see every call the team made" },
  { label: "Quotations", icon: FileText, path: "/quotes", description: "Quotations and tax invoices for customers" },
  { label: "Team", icon: UserCheck, path: "/team", description: "Who is checked in and active, promised answers, summaries and shifts" },
  { label: "Users", icon: UserCog, path: "/users", description: "Who can sign in, and what they can open" },
];

/** The pages a WATI member can open. The server has its own list (backend lib/access.ts) and refuses the rest anyway. */
const MEMBER_PAGES = [
  /^\/dashboard$/,
  /^\/inventory(\/(vehicle|bulk|listings))?$/,
  /^\/leads$/,
  /^\/customers\/(pipeline|followups|all|[0-9a-f]{24})$/,
  /^\/calls(\/history)?$/,
  /^\/quotes(\/[0-9a-f]{24})?$/,
];
/** where everybody starts */
export const HOME = "/dashboard";
export const memberMayOpen = (path: string) => MEMBER_PAGES.some((p) => p.test(path));

/** the menu of a person, with the address each item opens */
export const globalNav = (admin: boolean) =>
  GLOBAL_NAV.map((item) => ({ item, href: admin ? item.path : (item.memberPath ?? item.path) })).filter((x) => admin || memberMayOpen(x.href));

export const storeHref = (storeId: string, path: string) => `/stores/${storeId}${path ? `/${path}` : ""}`;

/** Which nav item is active for a pathname. Dashboard only matches exactly. */
export function isActive(pathname: string, storeId: string, path: string) {
  const href = storeHref(storeId, path);
  return path === "" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

export function findNavItem(pathname: string, storeId: string): NavItem | undefined {
  for (const s of STORE_NAV) for (const i of s.items) if (isActive(pathname, storeId, i.path)) return i;
  return undefined;
}
