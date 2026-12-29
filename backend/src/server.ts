import { createApp } from "./app";
import { env } from "./config/env";
import { connectDb } from "./db";
import { logger } from "./lib/logger";
import { enrichImported } from "./customers/import";
import { syncDueLeads } from "./customers/link";
import { catchUpDue } from "./leads/catchup";
import { fixStoreBranding } from "./services/branding";
import { analyzeDueLeads } from "./leads/process";

async function main() {
  // fail fast on missing secrets
  void env.jwtSecret;
  void env.encryptionKey;
  await connectDb();
  await fixStoreBranding().catch((e) => logger.warn(`A+ branding: ${e?.message ?? e}`));
  createApp().listen(env.port, () => {
    logger.info(`API listening on http://localhost:${env.port} (eBay ${env.ebay.env})`);
  });
  // WhatsApp leads are analysed here too, so a long eBay sync in the worker doesn't keep them waiting
  // (leads are claimed atomically, so the worker and this never analyse the same one twice)
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    analyzeDueLeads()
      .catch((e) => logger.warn(`lead analysis: ${e?.message ?? e}`))
      .finally(() => (busy = false));
  }, 15_000).unref();
  // messages WATI's webhook didn't bring
  let catching = false;
  setInterval(() => {
    if (catching) return;
    catching = true;
    catchUpDue()
      .catch((e) => logger.warn(`WATI catch-up: ${e?.message ?? e}`))
      .finally(() => (catching = false));
  }, 10_000).unref();
  // customer records: leads not in the CRM yet, and imported ones whose messages the AI should read
  let filling = false;
  setInterval(() => {
    if (filling) return;
    filling = true;
    syncDueLeads()
      .then(() => enrichImported())
      .catch((e) => logger.warn(`customer records: ${e?.message ?? e}`))
      .finally(() => (filling = false));
  }, 20_000).unref();
}

main().catch((e) => {
  logger.error("server failed to start", e);
  process.exit(1);
});
