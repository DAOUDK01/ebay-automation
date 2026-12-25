/** The dialer: the phone line (any phone system that offers SIP over WebSocket) and every call made or received. */
import { Schema, model } from "mongoose";

/** how the phone system wants numbers: +971501234567, 00971501234567, or as dialled inside the UAE (0501234567) */
export const DIAL_FORMATS = ["plus", "zeros", "local"] as const;

const lineSchema = new Schema(
  {
    agent: { type: String, required: true },
    /** the extension's SIP user name */
    user: { type: String, required: true },
    passwordEnc: { type: String, default: "" },
  },
  { _id: false },
);

const settingsSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    /** wss://pbx.example.ae:8089/ws */
    server: { type: String, default: "" },
    /** the part after @ in a SIP address */
    domain: { type: String, default: "" },
    /** the number customers see (set at the phone company; shown here for the team) */
    callerNumber: { type: String, default: "" },
    dialFormat: { type: String, enum: DIAL_FORMATS, default: "plus" },
    lines: { type: [lineSchema], default: [] },
  },
  { timestamps: true },
);
export const PhoneSettings = model("PhoneSettings", settingsSchema);

/** active = ringing or talking; missed = they called and nobody answered */
export const CALL_STATUSES = ["active", "answered", "no_answer", "busy", "failed", "cancelled", "missed"] as const;
export const OUTCOMES = ["interested", "wants_price", "call_back", "not_interested", "wrong_number", "other"] as const;

const callSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    direction: { type: String, enum: ["out", "in"], required: true },
    /** line = in the browser; mobile = on the agent's own phone */
    via: { type: String, enum: ["line", "mobile"], default: "line" },
    number: { type: String, default: "" },
    /** digits with the country code (customers/link.ts phoneKey) */
    phoneKey: { type: String, default: "" },
    /** who it was: a customer, a vendor (or one of its suppliers), or nobody saved */
    contactType: { type: String, enum: ["", "customer", "vendor"], default: "" },
    customerId: { type: Schema.Types.ObjectId, ref: "Customer", default: null },
    vendorId: { type: Schema.Types.ObjectId, ref: "MiVendor", default: null },
    contactName: { type: String, default: "" },
    agent: { type: String, default: "" },
    status: { type: String, enum: CALL_STATUSES, default: "active" },
    answeredAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    /** talking time */
    seconds: { type: Number, default: 0 },
    /** what the phone system said when it failed */
    reason: { type: String, default: "" },
    outcome: { type: String, enum: ["", ...OUTCOMES], default: "" },
    note: { type: String, default: "" },
    /** its entry in the customer's log */
    activityId: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: true },
);
callSchema.index({ userId: 1, createdAt: -1 });
callSchema.index({ userId: 1, customerId: 1, createdAt: -1 });
callSchema.index({ userId: 1, vendorId: 1, createdAt: -1 });
export const Call = model("Call", callSchema);
