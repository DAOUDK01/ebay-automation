/** Turn customer messages into leads and check every part number against Master Inventory. */
import type { Types } from "mongoose";
import { searchParts } from "../master/search";
import { extractRequest } from "./extract";
import { Lead, LeadMessage, WatiSettings, type Availability } from "./models";
import { dedupe } from "../master/partNumbers";

/** a new message joins the customer's open lead if it was active this recently, else it starts a new lead */
export const LEAD_WINDOW_MS = 7 * 24 * 3600_000;

type LeadDoc = InstanceType<typeof Lead>;

/** Check each part number of the lead (our listings + vendors) and set green / yellow / red. */
export async function checkLead(lead: LeadDoc): Promise<LeadDoc> {
  const checks = [];
  for (const pn of lead.partNumbers.slice(0, 10)) {
    const r = await searchParts(lead.userId, pn, lead.vehicle);
    const exact = (m: string) => m === "exact" || m === "related";
    const listing = r.listings.filter((l) => exact(l.match) && l.status === "active").sort((a, b) => (b.quantity ?? 0) - (a.quantity ?? 0))[0];
    const vendor = r.vendorItems
      .filter((v) => exact(v.match) && ((v.quantity ?? 0) > 0 || v.inStock === true))
      .sort((a, b) => (b.quantity ?? 0) - (a.quantity ?? 0))[0];
    checks.push({
      partNumber: pn,
      ebayQuantity: r.availability.ebayQuantity,
      ebayListings: r.availability.ebayListings,
      vendorQuantity: r.availability.vendorQuantity,
      vendorInStock: r.availability.vendorInStockNoCount,
      vendors: r.availability.vendors,
      listing: listing
        ? { title: listing.title, price: listing.price, currency: listing.currency, quantity: listing.quantity, url: listing.url, storeName: listing.storeName, condition: listing.condition }
        : null,
      vendor: vendor
        ? { vendorName: vendor.vendorName, quantity: vendor.quantity, inStock: vendor.inStock, cost: vendor.cost, price: vendor.price, leadTimeDays: vendor.leadTimeDays, condition: vendor.condition }
        : null,
      fits: r.vehicle?.fits ?? "",
      fitsReason: r.vehicle?.reason ?? "",
    });
  }
  let availability: Availability = "unknown";
  if (checks.length) {
    if (checks.some((c) => c.ebayQuantity > 0)) availability = "in_stock";
    else if (checks.some((c) => c.vendorQuantity > 0 || c.vendorInStock > 0)) availability = "vendor";
    else availability = "not_found";
  }
  lead.set({ checks, availability, checkedAt: new Date() });
  if (availability === "not_found" && !lead.assignee) {
    const st = await WatiSettings.findOne({ userId: lead.userId }).lean();
    if (st?.unavailableAssignee) lead.assignee = st.unavailableAssignee;
  }
  if (availability === "not_found" && lead.status === "new") lead.status = "sourcing";
  await lead.save();
  return lead;
}

const money = (n: number | null | undefined, cur = "USD") => (n === null || n === undefined ? "" : new Intl.NumberFormat("en-US", { style: "currency", currency: cur || "USD" }).format(n));

/** A reply the team can send as-is or edit: what we have, price, fit, or that we're checking. */
export function suggestedReply(lead: Pick<LeadDoc, "checks" | "vehicle" | "partNumbers" | "partDescription">): string {
  const lines: string[] = [];
  for (const c of lead.checks) {
    if (c.ebayQuantity > 0 && c.listing) {
      const fit = c.fits === "yes" ? ` It fits your ${lead.vehicle}.` : c.fits === "no" ? ` Note: it is not listed for a ${lead.vehicle}, please confirm your vehicle.` : "";
      lines.push(`Yes, we have ${c.partNumber} in stock: ${c.listing.title}${c.listing.price ? `, ${money(c.listing.price, c.listing.currency)}` : ""}.${fit}${c.listing.url ? ` ${c.listing.url}` : ""}`);
    } else if (c.vendorQuantity > 0 || c.vendorInStock > 0) {
      const days = c.vendor?.leadTimeDays;
      lines.push(`We can get ${c.partNumber} for you${days ? ` in about ${days} day${days === 1 ? "" : "s"}` : ""}. Shall we order it?`);
    } else {
      lines.push(`We're checking ${c.partNumber} with our suppliers and will get back to you shortly.`);
    }
  }
  if (!lines.length) {
    return lead.partDescription
      ? `Thanks! To check the ${lead.partDescription}${lead.vehicle ? ` for your ${lead.vehicle}` : ""}, could you send the part number (it's usually printed on the old part)?`
      : "Thanks for your message! Could you send the part number and your vehicle (year, make, model)?";
  }
  return lines.join("\n");
}

export interface Incoming {
  waMessageId?: string;
  waId: string;
  name?: string;
  text: string;
  type?: string;
  at?: Date;
  source?: string;
}

/**
 * Store a customer message (once, even if delivered twice), add it to their open lead or start one,
 * then read the part numbers and check them. Returns null for a duplicate.
 */
export async function ingestMessage(userId: Types.ObjectId | string, m: Incoming, useClaude = true): Promise<LeadDoc | null> {
  if (m.waMessageId && (await LeadMessage.exists({ userId, waMessageId: m.waMessageId }))) return null;
  const at = m.at ?? new Date();
  let lead = m.waId
    ? await Lead.findOne({ userId, waId: m.waId, status: { $nin: ["won", "lost"] }, lastMessageAt: { $gte: new Date(at.getTime() - LEAD_WINDOW_MS) } }).sort({ lastMessageAt: -1 })
    : null;
  if (!lead) lead = new Lead({ userId, waId: m.waId, name: m.name ?? "", source: m.source ?? "wati" });
  try {
    await LeadMessage.create({ userId, leadId: lead._id, waMessageId: m.waMessageId ?? "", direction: "in", type: m.type ?? "text", text: m.text, at });
  } catch (e: any) {
    if (e?.code === 11000) return null; // the same webhook raced in twice
    throw e;
  }
  if (m.name && !lead.name) lead.name = m.name;
  lead.lastMessage = (m.type && m.type !== "text" && !m.text ? `[${m.type}]` : m.text).slice(0, 500);
  lead.lastMessageAt = at;
  lead.lastInboundAt = at;
  lead.unread = (lead.unread ?? 0) + 1;

  if (m.text) {
    const x = await extractRequest(userId, m.text, useClaude);
    const before = lead.partNumbers.length;
    lead.partNumbers = dedupe([...lead.partNumbers, ...x.partNumbers]).slice(0, 10);
    if (x.vehicle && !lead.vehicle) lead.vehicle = x.vehicle;
    if (x.partDescription && !lead.partDescription) lead.partDescription = x.partDescription;
    lead.extractError = x.note;
    await lead.save();
    if (lead.partNumbers.length !== before || x.vehicle) return checkLead(lead);
    return lead;
  }
  await lead.save();
  return lead;
}
