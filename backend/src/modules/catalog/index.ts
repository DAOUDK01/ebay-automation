/** Master Inventory's eBay listing index (see src/master/catalog.ts). Runs after the Inventory module. */
import { Router } from "express";
import { syncCatalog } from "../../master/catalog";
import { ListingPart } from "../../master/models";
import { loadStore } from "../../middleware/auth";
import type { AccountModule } from "../types";

/** GET /api/stores/:storeId/catalog - how far this account's index is */
function catalogRouter() {
  const r = Router({ mergeParams: true });
  r.get("/", async (req, res) => {
    const store = await loadStore(req);
    const [active, withDetails, withFitment] = await Promise.all([
      ListingPart.countDocuments({ storeId: store._id, status: "active" }),
      ListingPart.countDocuments({ storeId: store._id, status: "active", detailsAt: { $ne: null }, detailsError: "" }),
      ListingPart.countDocuments({ storeId: store._id, status: "active", compatCount: { $gt: 0 } }),
    ]);
    res.json({ active, withDetails, withFitment });
  });
  return r;
}

const catalog: AccountModule = {
  key: "catalog",
  label: "Master inventory",
  ready: true,
  scopes: [],
  router: catalogRouter(),
  sync: (ctx) => syncCatalog(ctx),
};

export default catalog;
