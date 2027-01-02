import { Schema, model, InferSchemaType } from "mongoose";

/** where a device last was while they were checked in. `error`: since `errorAt` it can't tell any more, and the place is older */
const spot = new Schema({ lat: Number, lng: Number, accuracy: Number, at: Date, error: String, errorAt: Date }, { _id: false });

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, default: "" },
    passwordHash: { type: String, required: true },
    // people the main account added (routes/users.ts). Accounts from before have none of these: they are main accounts.
    /** the main account whose data they work with */
    ownerId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    /** see lib/access.ts */
    role: { type: String },
    memberPasswordHash: { type: String, default: "" },
    active: { type: Boolean, default: true },
    /** raised to end every session of this person */
    sessionVersion: { type: Number, default: 0 },
    lastLoginAt: { type: Date, default: null },
    /** when the login was last turned back on */
    onSince: { type: Date, default: null },
    /** "morning" or "evening" (team/shifts.ts), and since when */
    shift: { type: String, default: null },
    shiftSince: { type: Date, default: null },
    /** weekly days off (0 = Sunday), each list from a day on */
    offDays: { type: [new Schema({ from: String, days: [Number] }, { _id: false })], default: undefined },
    /** an admin has seen the team alerts up to here */
    teamAlertsSeenAt: { type: Date, default: null },
    /** what they end their WATI messages with, so a shared WATI login doesn't matter (team/codes.ts) */
    watiCodes: { type: [String], default: undefined },
    /** only the newest place of each, no trail */
    places: { type: new Schema({ phone: { type: spot, default: undefined }, computer: { type: spot, default: undefined } }, { _id: false }), default: undefined },
    /** the last WATI chat they opened from the Hub, and whose it was */
    watiOpenedAt: { type: Date, default: null },
    watiOpenedName: { type: String, default: "" },
    /** earlier times in a shift: who should have come on a past day */
    shiftHistory: { type: [new Schema({ shift: String, from: Date, to: Date }, { _id: false })], default: undefined },
  },
  { timestamps: true },
);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model("User", userSchema);
