/**
 * Customers: potential and existing buyers the team keeps track of. One record per phone number, with their
 * cars, what they want, who looks after them, when to follow up and a log of every contact.
 * Their WhatsApp leads and quotations are found by phone number (or the link made when a quote is created here).
 */
import { Schema, model } from "mongoose";
import { interestOf, missingOf, PART_CATEGORIES } from "./fill";

/** "sourcing" = looking for the part; "closing" = close to winning; "customer" = won */
export const STAGES = ["new", "contacted", "interested", "sourcing", "quoted", "closing", "customer", "lost"] as const;
export type Stage = (typeof STAGES)[number];
export const isFinal = (stage: string) => stage === "customer" || stage === "lost";
export const CUSTOMER_TYPES = ["individual", "workshop", "dealer", "exporter", "fleet", "insurance", "other"] as const;
export const SOURCES = ["whatsapp", "phone", "walk_in", "referral", "social", "website", "ebay", "marketplace", "other"] as const;
export const INTERESTS = ["hot", "warm", "cold"] as const;
export const ACTIVITY_TYPES = ["note", "call", "whatsapp", "visit", "email"] as const;

const vehicleSchema = new Schema(
  {
    make: { type: String, default: "" },
    model: { type: String, default: "" },
    year: { type: String, default: "" },
    vin: { type: String, default: "" },
    notes: { type: String, default: "" },
    /** the WhatsApp lead it was read from: it follows what the customer says there */
    leadId: { type: String, default: "" },
  },
  { _id: false },
);

const activitySchema = new Schema({
  /** "stage" = moved from one stage to another (written by the app) */
  type: { type: String, enum: [...ACTIVITY_TYPES, "stage"], default: "note" },
  from: { type: String },
  to: { type: String },
  text: { type: String, default: "" },
  /** the agent it counts for */
  by: { type: String, default: "" },
  at: { type: Date, default: Date.now },
});

const customerSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, default: "" },
    company: { type: String, default: "" },
    type: { type: String, enum: CUSTOMER_TYPES, default: "individual" },
    /** as typed, for display */
    phone: { type: String, default: "" },
    /** digits with the country code ("971564974989"): one customer per number */
    phoneKey: { type: String, default: "" },
    otherPhone: { type: String, default: "" },
    /** they asked us not to call: the dialer refuses */
    doNotCall: { type: Boolean, default: false },
    email: { type: String, default: "" },
    language: { type: String, default: "" },
    country: { type: String, default: "" },
    city: { type: String, default: "" },
    address: { type: String, default: "" },
    trn: { type: String, default: "" },
    source: { type: String, enum: SOURCES, default: "whatsapp" },
    stage: { type: String, enum: STAGES, default: "new" },
    /** in this stage since */
    stageAt: { type: Date, default: Date.now },
    lostReason: { type: String, default: "" },
    /** what the deal is worth in AED (0 = use their newest quotation) */
    dealValue: { type: Number, default: 0 },
    /** the day it should close, "2026-12-20" ("" = not known) */
    closeOn: { type: String, default: "" },
    /** the WhatsApp lead being worked on */
    leadId: { type: Schema.Types.ObjectId, ref: "Lead", default: null },
    interest: { type: String, enum: INTERESTS, default: "warm" },
    /** "auto" = worked out from the request (fill.ts); "hand" = the team chose it, left alone */
    interestBy: { type: String, enum: ["auto", "hand"], default: "auto" },
    // ---- the request, read from their messages
    partCategory: { type: String, enum: ["", ...PART_CATEGORIES], default: "" },
    partSide: { type: String, default: "" },
    /** new / used, when they said */
    partCondition: { type: String, default: "" },
    /** do we have it: the lead's stock check (leads/models.ts AVAILABILITY; "" = not checked) */
    availability: { type: String, default: "" },
    stockNote: { type: String, default: "" },
    /** the ad or post they came from */
    adSource: { type: String, default: "" },
    firstMessage: { type: String, default: "" },
    lastMessage: { type: String, default: "" },
    /** their last message: later than lastContactAt = waiting for us */
    lastInboundAt: { type: Date, default: null },
    messages: { type: Number, default: 0 },
    chatLink: { type: String, default: "" },
    /** DETAILS nobody knows yet (kept up to date on every save) */
    missing: { type: [String], default: [] },
    /** the text leadId last put into lookingFor */
    leadWants: { type: String, default: "" },
    /** what they wrote, from an import; read by the AI when enrichAfter is set */
    importedText: { type: String, default: "" },
    enrichAfter: { type: Date, default: null },
    /** the parts they want or usually buy */
    lookingFor: { type: String, default: "" },
    vehicles: { type: [vehicleSchema], default: [] },
    tags: { type: [String], default: [] },
    assignee: { type: String, default: "" },
    /** a calendar day, "2026-12-20" ("" = none) */
    followUpOn: { type: String, default: "" },
    followUpNote: { type: String, default: "" },
    notes: { type: String, default: "" },
    activities: { type: [activitySchema], default: [] },
    lastContactAt: { type: Date, default: null },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);
/** what follows from the other fields */
export function settle(c: any) {
  const missing = missingOf(c);
  if (missing.join() !== (c.missing ?? []).join()) c.missing = missing;
  if (c.interestBy === "auto" && (c.leadId || c.messages > 0)) c.interest = interestOf(c);
}
customerSchema.pre("save", function () {
  settle(this);
});
customerSchema.index({ userId: 1, updatedAt: -1 });
customerSchema.index({ userId: 1, stage: 1, stageAt: -1 });
customerSchema.index({ enrichAfter: 1 });
customerSchema.index({ userId: 1, followUpOn: 1 });
customerSchema.index({ userId: 1, "activities.at": 1 });
customerSchema.index({ userId: 1, leadId: 1 });
customerSchema.index({ userId: 1, phoneKey: 1 }, { unique: true, partialFilterExpression: { phoneKey: { $gt: "" } } });
export const Customer = model("Customer", customerSchema);
