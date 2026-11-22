/** Finds live listings that an earlier push misdescribed, and proposes the correction for review. */
import type { Types } from "mongoose";
import { buildCorrection, titleMisdescribes } from "../lib/correction";
import { classifyPart, partLabel } from "../lib/partKind";
import { Listing } from "../models/Listing";
import { Proposal } from "../models/Proposal";
import type { StoreDocument } from "../models/Store";
import type { PipelineDeps } from "./pipeline";

/**
 * Listings whose newest pushed title contradicts the part, with the title they had before that push.
 * Left out: ended listings, and ones with a newer change waiting for review or already checked.
 */
export async function findMisdescribed(storeId: Types.ObjectId, itemId?: string): Promise<{ itemId: string; originalTitle: string }[]> {
  const scope = { storeId, ...(itemId ? { itemId } : {}) };
  const pushed = await Proposal.find({ ...scope, status: "pushed", "changes.title": { $exists: true } })
    .sort({ pushedAt: -1, _id: -1 })
    .select("itemId pushedAt changes.title before.title before.conditionId before.condition before.itemSpecifics")
    .lean();
  const newest = new Map<string, (typeof pushed)[number]>();
  for (const p of pushed) if (!newest.has(p.itemId)) newest.set(p.itemId, p);

  const wrong = [...newest.values()].filter((p) => {
    const before: any = p.before ?? {};
    // no snapshot of the condition = no basis for calling it wrong
    if (!before.conditionId) return false;
    return titleMisdescribes((p.changes as any).title ?? "", classifyPart(before));
  });
  if (!wrong.length) return [];
  const found = wrong.map((p) => ({ itemId: p.itemId, originalTitle: String((p.before as any)?.title ?? ""), at: p.pushedAt }));
  // one listing (the worker, while correcting): pending changes don't matter
  if (itemId) return found;

  const ids = found.map((f) => f.itemId);
  const [active, handled] = await Promise.all([
    Listing.find({ storeId, itemId: { $in: ids }, active: true }).select("itemId").lean(),
    Proposal.find({
      storeId,
      itemId: { $in: ids },
      $or: [
        { status: { $in: ["proposed", "approved"] }, "changes.title": { $exists: true } },
        { status: "no_change", kind: "correction" },
      ],
    })
      .select("itemId createdAt")
      .lean(),
  ]);
  const live = new Set(active.map((l) => l.itemId));
  return found
    .filter((f) => live.has(f.itemId) && !handled.some((h) => h.itemId === f.itemId && (!f.at || new Date((h as any).createdAt) > new Date(f.at))))
    .map(({ at: _at, ...f }) => f);
}

/** One listing of a correction batch: read it live from eBay and propose only the wording fix. */
export async function processCorrection(store: StoreDocument, deps: PipelineDeps, batchId: Types.ObjectId, itemId: string) {
  const [source] = await findMisdescribed(store._id, itemId);
  const item = await deps.trading.getItem(itemId);
  const { descriptionHtml, ...snapshot } = item;
  const { kind, changes, notes } = source
    ? buildCorrection(item, source.originalTitle)
    : { kind: classifyPart(item), changes: {}, notes: ["correction: the last pushed title is already right"] };
  const changed = Object.keys(changes).length > 0;
  await Proposal.create({
    storeId: store._id,
    batchId,
    itemId,
    kind: "correction",
    // the description as it is now, so Revert can put it back
    before: changed ? { ...snapshot, descriptionHtml: descriptionHtml ?? "" } : snapshot,
    status: changed ? "proposed" : "no_change",
    part: { ...kind, label: partLabel(kind) },
    suggestion: {
      title_reason: [
        `Correction only - no price, specifics or shipping changes. Title before the wrong push: "${source?.originalTitle ?? ""}"`,
        ...notes.filter((n) => /by hand/.test(n)),
      ].join(". "),
    },
    changes,
    notes,
  });
}
