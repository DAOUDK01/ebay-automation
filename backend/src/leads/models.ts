/**
 * WhatsApp lead inbox (WATI). A lead is one customer conversation about parts: the part numbers asked for,
 * whether we have them (green / yellow / red), who is handling it and where it stands.
 * Everything belongs to the signed-in user, like Master Inventory.
 */
import { Schema, model } from "mongoose";

export const LEAD_STATUSES = ["new", "sourcing", "quoted", "won", "lost"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
/** in_stock = on our eBay listings (green), vendor = only a vendor has it (yellow), not_found = nobody (red) */
export const AVAILABILITY = ["in_stock", "vendor", "not_found", "unknown"] as const;
export type Availability = (typeof AVAILABILITY)[number];

// ---------------------------------------------------------------- per-user WATI connection + team

const watiSettingsSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    /** WATI "API Endpoint" incl. the account id, e.g. https://live-mt-server.wati.io/12345 */
    endpoint: { type: String, default: "" },
    tokenEnc: { type: String, default: "" },
    /** secret part of this user's webhook address (WATI doesn't sign webhooks) */
    webhookKey: { type: String, required: true, unique: true },
    /** people who can be assigned a lead (names, not logins) */
    team: { type: [String], default: [] },
    /** red leads (nobody has the part) go to this person automatically ("" = nobody) */
    unavailableAssignee: { type: String, default: "" },
    /** read part numbers with Claude when a message has none in a recognizable form */
    useClaude: { type: Boolean, default: true },
    lastWebhookAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
  },
  { timestamps: true },
);
export const WatiSettings = model("LeadWatiSettings", watiSettingsSchema);

// ---------------------------------------------------------------- leads

const partCheckSchema = new Schema(
  {
    partNumber: { type: String, required: true },
    ebayQuantity: { type: Number, default: 0 },
    ebayListings: { type: Number, default: 0 },
    vendorQuantity: { type: Number, default: 0 },
    /** vendor rows saying "in stock" without a number */
    vendorInStock: { type: Number, default: 0 },
    vendors: { type: Number, default: 0 },
    /** the best of our listings (most stock) */
    listing: { type: Schema.Types.Mixed, default: null },
    /** the best vendor row */
    vendor: { type: Schema.Types.Mixed, default: null },
    /** vehicle check against the listing fitment: yes / likely / no / unknown */
    fits: { type: String, default: "" },
    fitsReason: { type: String, default: "" },
  },
  { _id: false },
);

const leadSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** customer's WhatsApp number (WATI waId), "" for leads entered by hand */
    waId: { type: String, default: "" },
    name: { type: String, default: "" },
    source: { type: String, default: "wati" },
    status: { type: String, enum: LEAD_STATUSES, default: "new" },
    availability: { type: String, enum: AVAILABILITY, default: "unknown" },
    partNumbers: { type: [String], default: [] },
    vehicle: { type: String, default: "" },
    /** what Claude made of the request when it had no part number ("front left headlight") */
    partDescription: { type: String, default: "" },
    checks: { type: [partCheckSchema], default: [] },
    assignee: { type: String, default: "" },
    notes: { type: String, default: "" },
    lastMessage: { type: String, default: "" },
    lastMessageAt: { type: Date, default: Date.now },
    /** WhatsApp only allows free-form replies for 24 hours after the customer's last message */
    lastInboundAt: { type: Date, default: null },
    unread: { type: Number, default: 0 },
    checkedAt: { type: Date, default: null },
    extractError: { type: String, default: "" },
  },
  { timestamps: true, minimize: false },
);
leadSchema.index({ userId: 1, lastMessageAt: -1 });
leadSchema.index({ userId: 1, waId: 1, status: 1 });
export const Lead = model("Lead", leadSchema);

const leadMessageSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    leadId: { type: Schema.Types.ObjectId, ref: "Lead", required: true, index: true },
    /** WATI message id: a webhook delivered twice is stored once */
    waMessageId: { type: String, default: "" },
    direction: { type: String, enum: ["in", "out"], required: true },
    type: { type: String, default: "text" },
    text: { type: String, default: "" },
    at: { type: Date, default: Date.now },
    /** for replies: who sent it from this app */
    by: { type: String, default: "" },
  },
  { timestamps: true },
);
leadMessageSchema.index({ userId: 1, waMessageId: 1 }, { unique: true, partialFilterExpression: { waMessageId: { $gt: "" } } });
export const LeadMessage = model("LeadMessage", leadMessageSchema);
