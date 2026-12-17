import mongoose from "mongoose";
import { env } from "./config/env";
import { logger } from "./lib/logger";

export async function connectDb(): Promise<void> {
  mongoose.set("strictQuery", true);
  // dbName keeps data in a named database even when the URI has no path (e.g. Railway's MONGO_URL)
  await mongoose.connect(env.mongoUri, { dbName: env.mongoDbName });
  logger.info(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
  void reportIndexes();
}

/**
 * Mongoose builds each model's indexes in the background and drops a failure silently. A missing index turns
 * every keyed update into a scan of the whole collection (account syncs ran out of time, sheet merges timed
 * out), so say which ones failed. Doesn't hold up startup.
 */
async function reportIndexes() {
  const failed: string[] = [];
  for (const name of mongoose.modelNames()) {
    await mongoose
      .model(name)
      .init()
      .catch((e: any) => failed.push(`${name}: ${String(e?.message ?? e).slice(0, 200)}`));
  }
  if (failed.length) logger.error(`indexes not built for ${failed.length} collection(s): ${failed.join(" | ")}`);
  else logger.info(`indexes ready for ${mongoose.modelNames().length} collections`);
}
