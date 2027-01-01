import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import { env } from "./config/env";
import { requireAuth } from "./middleware/auth";
import { errorHandler, notFound } from "./middleware/error";
import authRoutes from "./routes/auth";
import { batchesRouter, proposalsRouter } from "./routes/batches";
import ebayRoutes from "./routes/ebay";
import listingRoutes from "./routes/listings";
import storeRoutes from "./routes/stores";
import userRoutes from "./routes/users";
import { mountModules } from "./modules";
import { masterRouter } from "./master/routes";
import { leadsRouter, watiWebhookRouter } from "./leads/routes";
import { callsRouter } from "./calls/routes";
import { customersRouter } from "./customers/routes";
import { quotesRouter } from "./quotes/routes";
import { teamRouter } from "./team/routes";
import { dashboardRouter } from "./dashboard/routes";
import { serviceRouter } from "./service/routes";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: env.frontendUrl, credentials: true }));
  app.use(
    express.json({
      limit: "6mb",
      // eBay signs the exact bytes of its message alerts: keep them for the signature check (routes/ebay.ts)
      verify: (req, _res, buf) => {
        if (req.url?.startsWith("/api/ebay/message-events")) (req as any).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, db: mongoose.connection.readyState === 1 ? "up" : "down", ebayEnv: env.ebay.env });
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/users", requireAuth, userRoutes); // logins of the team (admins only)
  app.use("/api/ebay", ebayRoutes);
  app.use("/api/stores/:storeId/listings", requireAuth, listingRoutes);
  app.use("/api/stores/:storeId/batches", requireAuth, batchesRouter);
  app.use("/api/stores/:storeId/proposals", requireAuth, proposalsRouter);
  app.use("/api/master", requireAuth, masterRouter()); // Master Inventory (all accounts of the user)
  app.use("/api/wati/webhook", watiWebhookRouter()); // WATI posts WhatsApp messages here (secret key in the URL)
  app.use("/api/leads", requireAuth, leadsRouter()); // WhatsApp lead inbox
  app.use("/api/customers", requireAuth, customersRouter()); // potential and existing customers
  app.use("/api/calls", requireAuth, callsRouter()); // the dialer
  app.use("/api/quotes", requireAuth, quotesRouter()); // quotations and tax invoices
  app.use("/api/team", requireAuth, teamRouter()); // shifts, check-in and check-out
  app.use("/api/dashboard", requireAuth, dashboardRouter()); // the start page
  app.use("/api/service", requireAuth, serviceRouter()); // Customer Service: every account's unread messages
  mountModules(app); // orders, returns, messages, ... (src/modules/*)
  app.use("/api/stores", requireAuth, storeRoutes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
