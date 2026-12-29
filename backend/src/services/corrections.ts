/** Finds live listings that an earlier push misdescribed or gave another store's name, and proposes the correction for review. */
import type { Types } from "mongoose";
import { buildCorrection, titleMisdescribes } from "../lib/correction";
import { classifyPart, partLabel } from "../lib/partKind";
import { MOTORSUPPLY_HTML, rebrand } from "../lib/rebrand";
import { Listing } from "../models/Listing";
import { Proposal } from "../models/Proposal";
import type { ListingChanges } from "../lib/ebay/types";
import type { StoreDocument } from "../models/Store";
import { othersBrand, storeBrand } from "./branding";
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

/** Live listings whose newest pushed description still shows MotorSupply Co's name in another store. */
export async function findWrongBrand(store: StoreDocument): Promise<string[]> {
  if (!othersBrand(store)) return [];
  const brand = storeBrand(store);
  const newest = await Proposal.aggregate<{ _id: string; id: Types.ObjectId; at?: Date }>([
    { $match: { storeId: store._id, status: "pushed", "changes.description": { $exists: true } } },
    { $project: { itemId: 1, pushedAt: 1 } },
    { $sort: { pushedAt: -1, _id: -1 } },
    { $group: { _id: "$itemId", id: { $first: "$_id" }, at: { $first: "$pushedAt" } } },
  ]);
  if (!newest.length) return [];
  const wrong: string[] = [];
  const candidates = Proposal.find({ _id: { $in: newest.map((n) => n.id) }, "changes.description": MOTORSUPPLY_HTML }).select("itemId changes.description").lean().cursor();
  for await (const p of candidates) {
    const html = String((p.changes as any).description);
    if (rebrand(html, brand) !== html) wrong.push(p.itemId);
  }
  if (!wrong.length) return [];
  const [active, handled] = await Promise.all([
    Listing.find({ storeId: store._id, itemId: { $in: wrong }, active: true }).distinct("itemId"),
    Proposal.find({
      storeId: store._id,
      itemId: { $in: wrong },
      $or: [
        { status: { $in: ["proposed", "approved"] }, "changes.description": { $exists: true } },
        { status: "no_change", kind: "correction" },
      ],
    })
      .select("itemId createdAt")
      .lean(),
  ]);
  const at = new Map(newest.map((n) => [n._id, n.at]));
  const live = new Set(active);
  return wrong.filter((id) => live.has(id) && !handled.some((h) => h.itemId === id && (!at.get(id) || new Date((h as any).createdAt) > at.get(id)!)));
}

/** One listing of a correction batch: read it live from eBay and propose only the wording fix. */
export async function processCorrection(store: StoreDocument, deps: PipelineDeps, batchId: Types.ObjectId, itemId: string) {
  const [source] = await findMisdescribed(store._id, itemId);
  const item = await deps.trading.getItem(itemId);
  const { descriptionHtml, ...snapshot } = item;
  const { kind, changes, notes } = source
    ? buildCorrection(item, source.originalTitle)
    : { kind: classifyPart(item), changes: {} as ListingChanges, notes: [] as string[] };
  const html = changes.description ?? descriptionHtml ?? "";
  const branded = othersBrand(store) ? rebrand(html, storeBrand(store)) : html;
  if (branded !== html) {
    changes.description = branded;
    notes.push(`description: MotorSupply Co's name replaced with ${storeBrand(store).brandName}`);
  }
  if (!source && branded === html) notes.push("correction: nothing left to correct on this listing");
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
        "Correction only - no price, specifics or shipping changes",
        ...(source ? [`Title before the wrong push: "${source.originalTitle}"`] : []),
        ...notes.filter((n) => /by hand/.test(n)),
      ].join(". "),
    },
    changes,
    notes,
  });
}
