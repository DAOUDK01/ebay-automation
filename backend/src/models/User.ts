import { Schema, model, InferSchemaType } from "mongoose";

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
  },
  { timestamps: true },
);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model("User", userSchema);
