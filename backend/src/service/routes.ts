/** Customer Service: the eBay accounts whose customers are answered here, with what waits in each. */
import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { loadStore } from "../middleware/auth";
import { parseBody } from "../middleware/error";
import { Store } from "../models/Store";
import { SyncState } from "../models/SyncState";
import { Message } from "../modules/messages/model";
import { Order } from "../modules/orders/model";
import { PostOrderCase } from "../modules/returns/model";

/** one query per number for all accounts together: the sidebar asks every minute */
async function perStore(model: { aggregate: (p: any[]) => PromiseLike<any[]> }, match: Record<string, unknown>) {
  const rows = await model.aggregate([{ $match: match }, { $group: { _id: "$storeId", n: { $sum: 1 } } }]);
  return new Map<string, number>(rows.map((r) => [String(r._id), r.n]));
}

export function serviceRouter() {
  const r = Router();

  r.get("/", async (req, res) => {
    const all = await Store.find({ userId: new Types.ObjectId(req.userId!) })
      .select("name ebayUserId purpose inService auth.rejectedAt")
      .sort({ _id: 1 })
      .lean();
    const shown = all.filter((s) => s.purpose === "service" || s.inService).sort((a, b) => a.name.localeCompare(b.name));
    const storeId = { $in: shown.map((s) => s._id) };
    const [unread, toShip, returns, syncs] = await Promise.all([
      perStore(Message, { storeId, direction: "in", read: false }),
      perStore(Order, { storeId, status: "awaiting_shipment" }),
      perStore(PostOrderCase, { storeId, open: true }),
      SyncState.find({ storeId, module: "messages" }).select("storeId lastSuccessAt error").lean(),
    ]);
    const accounts = shown.map((s) => {
      const id = String(s._id);
      const sync = syncs.find((x) => String(x.storeId) === id);
      return {
        id,
        name: s.name,
        ebayUserId: s.ebayUserId,
        /** false: a store from "All stores" that is only shown here too */
        serviceOnly: s.purpose === "service",
        unread: unread.get(id) ?? 0,
        toShip: toShip.get(id) ?? 0,
        returns: returns.get(id) ?? 0,
        /** null: its messages were never read yet */
        checkedAt: sync?.lastSuccessAt ?? null,
        error: sync?.error ?? "",
        rejectedAt: s.auth?.rejectedAt ?? null,
      };
    });
    res.json({
      accounts,
      unread: accounts.reduce((n, a) => n + a.unread, 0),
      others: all.filter((s) => !shown.includes(s)).map((s) => ({ id: String(s._id), name: s.name })),
    });
  });

  /** show a store from "All stores" here as well, or stop that */
  r.patch("/:id", async (req, res) => {
    const store = await loadStore(req);
    const { shown } = parseBody(z.object({ shown: z.boolean() }), req.body);
    await Store.updateOne({ _id: store._id }, { $set: { inService: shown } });
    res.json({ ok: true });
  });

  return r;
}
