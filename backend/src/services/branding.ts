/** Gives every store its own name in A+ descriptions (they all used to start with MotorSupply Co's). */
import { logger } from "../lib/logger";
import { isMotorSupply, MOTORSUPPLY, MOTORSUPPLY_HTML, rebrand } from "../lib/rebrand";
import { Proposal } from "../models/Proposal";
import { resolveSettings, Store } from "../models/Store";

type StoreLike = { ebayUserId: string; name: string; settings?: any };

/** the name, highlight and tagline this store's descriptions show */
export function storeBrand(store: StoreLike) {
  const d = resolveSettings(store.settings).modules.description;
  return { brandName: d.brandName.trim() || store.ebayUserId || store.name, brandHighlight: d.brandHighlight, tagline: d.tagline };
}

/** true = MotorSupply Co's name has no business in this store's descriptions */
export const othersBrand = (store: StoreLike) => !isMotorSupply(store) && storeBrand(store).brandName !== MOTORSUPPLY.brandName;

/** Run at start-up by the API and the worker. Settings are changed once per store, so a later choice is kept. */
export async function fixStoreBranding() {
  const stores: any[] = await Store.find().select("ebayUserId name settings brandingCheckedAt").lean();
  for (const s of stores) {
    try {
      if (!s.brandingCheckedAt) {
        const d = s.settings?.modules?.description ?? {};
        const set: Record<string, unknown> = { brandingCheckedAt: new Date() };
        const keep: Record<string, unknown> = {};
        if (isMotorSupply(s)) {
          // it relied on the old default: write it down
          const untouched = String(d.accentColor ?? "").toLowerCase() === "#1e3a8a" && !String(d.brandName ?? "").trim();
          for (const [k, v] of Object.entries(MOTORSUPPLY)) if (d[k] === undefined || untouched) keep[k] = v;
        } else if (d.brandName === MOTORSUPPLY.brandName) {
          keep.brandName = "";
          if (d.brandHighlight === MOTORSUPPLY.brandHighlight) keep.brandHighlight = "";
          if (d.tagline === MOTORSUPPLY.tagline) keep.tagline = "";
          logger.info(`A+ branding: ${s.ebayUserId} now uses its own name`);
        }
        for (const [k, v] of Object.entries(keep)) set[`settings.modules.description.${k}`] = v;
        await Store.updateOne({ _id: s._id, brandingCheckedAt: null }, { $set: set });
      }
      const store: any = await Store.findById(s._id).select("ebayUserId name settings").lean();
      if (store && othersBrand(store)) await fixWaiting(store);
    } catch (e: any) {
      logger.warn(`A+ branding of ${s.ebayUserId}: ${e?.message ?? e}`);
    }
  }
}

/** Descriptions made with the wrong name that haven't gone to eBay yet. */
async function fixWaiting(store: any) {
  const brand = storeBrand(store);
  const waiting = Proposal.find({
    storeId: store._id,
    status: { $in: ["proposed", "approved"] },
    kind: { $ne: "manual" },
    "changes.description": MOTORSUPPLY_HTML,
  })
    .select("changes.description")
    .lean()
    .cursor();
  let n = 0;
  for await (const p of waiting) {
    const html = String((p.changes as any).description);
    const fixed = rebrand(html, brand);
    if (fixed === html) continue;
    // only if nobody pushed or edited it meanwhile
    const r = await Proposal.updateOne(
      { _id: p._id, status: { $in: ["proposed", "approved"] }, "changes.description": html },
      { $set: { "changes.description": fixed } },
    );
    n += r.modifiedCount;
  }
  if (n) logger.info(`A+ branding: ${n} waiting description(s) of ${store.ebayUserId} corrected`);
}
