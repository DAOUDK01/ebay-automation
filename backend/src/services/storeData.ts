/** Removes everything the app saved for one store. */
import mongoose, { type Types } from "mongoose";
import "../modules"; // registers every account module's models (orders, messages, ...)
import { AiSpend } from "../models/Usage";

/** Every collection linked to a store by `storeId`. Found from the models, so new modules are covered too. */
export const storeModels = () => Object.values(mongoose.models).filter((m) => m.schema.path("storeId"));

export async function purgeStoreData(storeId: Types.ObjectId | string) {
  await Promise.all([...storeModels().map((m) => m.deleteMany({ storeId })), AiSpend.deleteMany({ ownerId: storeId })]);
}
