/**
 * Customers: potential and existing buyers the team keeps track of. One record per phone number, with their
 * cars, what they want, who looks after them, when to follow up and a log of every contact.
 * Their WhatsApp leads and quotations are found by phone number (or the link made when a quote is created here).
 */
import { Schema, model } from "mongoose";

/** "closing" = close to winning; "customer" = won */
export const STAGES = ["new", "contacted", "interested", "quoted", "closing", "customer", "lost"] as const;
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
customerSchema.index({ userId: 1, updatedAt: -1 });
customerSchema.index({ userId: 1, followUpOn: 1 });
customerSchema.index({ userId: 1, "activities.at": 1 });
customerSchema.index({ userId: 1, leadId: 1 });
customerSchema.index({ userId: 1, phoneKey: 1 }, { unique: true, partialFilterExpression: { phoneKey: { $gt: "" } } });
export const Customer = model("Customer", customerSchema);
