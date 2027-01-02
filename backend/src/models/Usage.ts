import { Schema, model, Types } from "mongoose";

const usageSchema = new Schema({
  storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
  month: { type: String, required: true }, // YYYY-MM (UTC)
  usd: { type: Number, default: 0 },
  calls: { type: Number, default: 0 },
  inputTokens: { type: Number, default: 0 },
  outputTokens: { type: Number, default: 0 },
});
usageSchema.index({ storeId: 1, month: 1 }, { unique: true });

export const Usage = model("Usage", usageSchema);

export const currentMonth = () => new Date().toISOString().slice(0, 7);

/** What the AI is used for: "leads" is everything paid from the Master Inventory budget, the other two are a store's. */
export const AI_JOBS = ["leads", "chats", "listings"] as const;
export type AiJob = (typeof AI_JOBS)[number];

// the same spending again, by job and by the model that answered (counted since 2027-01-02)
const aiSpendSchema = new Schema({
  /** the business for "leads", else the store */
  ownerId: { type: Schema.Types.ObjectId, required: true },
  month: { type: String, required: true },
  job: { type: String, enum: AI_JOBS, required: true },
  model: { type: String, required: true },
  usd: { type: Number, default: 0 },
  calls: { type: Number, default: 0 },
});
aiSpendSchema.index({ ownerId: 1, month: 1, job: 1, model: 1 }, { unique: true });
export const AiSpend = model("AiSpend", aiSpendSchema);

export async function addAiSpend(ownerId: Types.ObjectId | string, job: AiJob, aiModel: string, usd: number) {
  await AiSpend.updateOne({ ownerId, month: currentMonth(), job, model: aiModel }, { $inc: { usd, calls: 1 } }, { upsert: true });
}

export async function addUsage(storeId: Types.ObjectId, usd: number, inputTokens: number, outputTokens: number, job: "chats" | "listings", aiModel: string) {
  await Promise.all([
    Usage.updateOne({ storeId, month: currentMonth() }, { $inc: { usd, calls: 1, inputTokens, outputTokens } }, { upsert: true }),
    addAiSpend(storeId, job, aiModel, usd),
  ]);
}

export async function monthSpend(storeId: Types.ObjectId): Promise<number> {
  const u = await Usage.findOne({ storeId, month: currentMonth() }).lean();
  return u?.usd ?? 0;
}
