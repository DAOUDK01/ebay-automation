/**
 * Master Inventory data. It belongs to the signed-in user (across all their eBay accounts), so most
 * collections are keyed by userId. ListingPart is per eBay listing and also carries storeId, so deleting
 * a store removes its rows (services/storeData.ts).
 */
import { Schema, model, type Types } from "mongoose";
import { addAiSpend } from "../models/Usage";

// ---------------------------------------------------------------- vendors

const vendorSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, trim: true },
    contact: { type: String, default: "" },
    notes: { type: String, default: "" },
    /** typical days until the vendor's part reaches us (shown with their stock) */
    leadTimeDays: { type: Number, default: null },
    /** used when a row has no condition column/value */
    defaultCondition: { type: String, default: "" },
    /**
     * rows with no quantity / in-stock value: "in_stock" = the sheet lists what the vendor has (e.g. parts of donor
     * cars in their yard), "unknown" = don't count them as available
     */
    noQuantityMeans: { type: String, enum: ["in_stock", "unknown"], default: "in_stock" },
    // mapping / headerRow / sheetName / feed / lastImport below are from before vendors had several sheets:
    // read once to create the vendor's first VendorSheet (legacySheet in imports.ts), not written any more.
    /** column mapping by header name + where the header is, reused for the next file / feed refresh */
    mapping: { type: Schema.Types.Mixed, default: null },
    headerRow: { type: Number, default: 0 },
    sheetName: { type: String, default: "" },
    /** optional link to a CSV / Excel file or a Google Sheet, refreshed every `refreshHours` (0 = by hand) */
    feed: {
      url: { type: String, default: "" },
      refreshHours: { type: Number, default: 0 },
      nextAt: { type: Date, default: null },
      lockedUntil: { type: Date, default: null },
      lastError: { type: String, default: "" },
    },
    lastImport: {
      at: { type: Date, default: null },
      fileName: { type: String, default: "" },
      mode: { type: String, default: "" },
      rows: { type: Number, default: 0 },
      items: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
      removed: { type: Number, default: 0 },
    },
    itemCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const Vendor = model("MiVendor", vendorSchema);

/** One of a vendor's stock lists (a file or a link). Each keeps its own mapping and its own parts. */
const vendorSheetSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    vendorId: { type: Schema.Types.ObjectId, ref: "MiVendor", required: true, index: true },
    /** for a group vendor (e.g. "Dropshipping" with one sheet per supplier) this is the supplier's name */
    name: { type: String, required: true, trim: true },
    /** a column that looks like stock / quantity but wasn't mapped (found at import; null = not checked yet) */
    unmappedQuantity: { type: String, default: null },
    /** the supplier's own lead time / contact; empty = the vendor's */
    leadTimeDays: { type: Number, default: null },
    contact: { type: String, default: "" },
    /** column mapping by header name + where the header is, reused for the next file / feed refresh */
    mapping: { type: Schema.Types.Mixed, default: null },
    headerRow: { type: Number, default: 0 },
    sheetName: { type: String, default: "" },
    /** optional link to a CSV / Excel file or a Google Sheet, refreshed every `refreshHours` (0 = by hand) */
    feed: {
      url: { type: String, default: "" },
      refreshHours: { type: Number, default: 0 },
      nextAt: { type: Date, default: null },
      lockedUntil: { type: Date, default: null },
      lastError: { type: String, default: "" },
    },
    lastImport: {
      at: { type: Date, default: null },
      fileName: { type: String, default: "" },
      mode: { type: String, default: "" },
      rows: { type: Number, default: 0 },
      items: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
      removed: { type: Number, default: 0 },
    },
    itemCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);
vendorSheetSchema.index({ "feed.nextAt": 1 });

export const VendorSheet = model("MiVendorSheet", vendorSheetSchema);

const vendorItemSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    vendorId: { type: Schema.Types.ObjectId, ref: "MiVendor", required: true },
    /** which of the vendor's sheets the row came from (null only before the vendor's first sheet existed) */
    sheetId: { type: Schema.Types.ObjectId, ref: "MiVendorSheet", default: null },
    /** merge key: vendor SKU, else the normalized part number + condition */
    key: { type: String, required: true },
    importId: { type: String, default: "" },
    partNumber: { type: String, required: true },
    /** normalized: the main number first, then interchange / alternate numbers */
    partNumbers: { type: [String], default: [] },
    altPartNumbers: { type: [String], default: [] },
    title: { type: String, default: "" },
    brand: { type: String, default: "" },
    condition: { type: String, default: "" },
    quantity: { type: Number, default: null },
    inStock: { type: Boolean, default: null },
    cost: { type: Number, default: null },
    price: { type: Number, default: null },
    location: { type: String, default: "" },
    fitment: { type: String, default: "" },
    vendorSku: { type: String, default: "" },
    notes: { type: String, default: "" },
    extra: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);
vendorItemSchema.index({ userId: 1, partNumbers: 1 });
vendorItemSchema.index({ vendorId: 1, key: 1 });
vendorItemSchema.index({ vendorId: 1, importId: 1 });
vendorItemSchema.index({ sheetId: 1, key: 1 });
vendorItemSchema.index({ sheetId: 1, importId: 1 });

export const VendorItem = model("MiVendorItem", vendorItemSchema);

// ---------------------------------------------------------------- uploaded files (kept 1 day for the mapping step)

const importFileSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    vendorId: { type: Schema.Types.ObjectId, required: true },
    /** the sheet this file updates (null = it becomes a new sheet when imported) */
    sheetId: { type: Schema.Types.ObjectId, default: null },
    /** set when the file came from a link: the new/updated sheet remembers it */
    url: { type: String, default: "" },
    fileName: { type: String, default: "" },
    size: { type: Number, default: 0 },
    chunks: { type: Number, default: 0 },
    source: { type: String, default: "upload" },
    createdAt: { type: Date, default: Date.now, expires: 24 * 3600 },
  },
);
export const ImportFile = model("MiImportFile", importFileSchema);

const importChunkSchema = new Schema({
  fileId: { type: Schema.Types.ObjectId, required: true, index: true },
  n: { type: Number, required: true },
  data: { type: Buffer, required: true },
  createdAt: { type: Date, default: Date.now, expires: 24 * 3600 },
});
export const ImportChunk = model("MiImportChunk", importChunkSchema);

// ---------------------------------------------------------------- eBay listings, indexed by part number

const listingPartSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    itemId: { type: String, required: true },
    title: { type: String, default: "" },
    sku: { type: String, default: "" },
    /** the SKU normalized like a part number (many sellers use the part number as SKU) */
    skuNorm: { type: String, default: "" },
    url: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    price: { type: Number, default: 0 },
    currency: { type: String, default: "USD" },
    /** quantity available to buy right now (null = not known yet: the Inventory sync hasn't run) */
    quantity: { type: Number, default: null },
    status: { type: String, default: "active" },
    /** normalized part numbers from the title, SKU and the listing's part-number specifics */
    partNumbers: { type: [String], default: [] },
    partNumbersRaw: { type: [String], default: [] },
    /** part numbers from the full listing's item specifics (kept when the title-based list is rebuilt) */
    specPartNumbers: { type: [String], default: [] },
    condition: { type: String, default: "" },
    brand: { type: String, default: "" },
    /** eBay's "Placement on Vehicle" (e.g. "Front, Left"), from the full listing */
    placement: { type: String, default: "" },
    /** the listing's eBay compatibility table (Year/Make/Model/Trim/Engine) */
    compat: { type: [Schema.Types.Mixed], default: [] },
    compatCount: { type: Number, default: 0 },
    /** when the full listing (specifics + fitment) was last read from eBay, and for which title */
    detailsAt: { type: Date, default: null },
    detailsTitle: { type: String, default: "" },
    detailsError: { type: String, default: "" },
  },
  { timestamps: true, minimize: false },
);
listingPartSchema.index({ storeId: 1, itemId: 1 }, { unique: true });
listingPartSchema.index({ userId: 1, partNumbers: 1 });
listingPartSchema.index({ userId: 1, skuNorm: 1 });
listingPartSchema.index({ storeId: 1, status: 1, detailsAt: 1 });
listingPartSchema.index({ detailsAt: 1 }); // how many were read in the last 24 hours (catalog.ts)

export const ListingPart = model("MiListingPart", listingPartSchema);

// ---------------------------------------------------------------- research (eBay + Claude), cached per part number

const researchSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    partNumber: { type: String, required: true },
    norm: { type: String, required: true },
    result: { type: Schema.Types.Mixed, default: null },
    /** other eBay listings read, and the vehicles their compatibility tables agree on */
    references: { type: [Schema.Types.Mixed], default: [] },
    vehicles: { type: [Schema.Types.Mixed], default: [] },
    /** numbers for the same part that search follows: seen in eBay listings / our data, not low confidence */
    interchange: { type: [String], default: [] },
    /** numbers only Claude named, or with low confidence: shown as "unverified", never counted as the same part */
    interchangeUnverified: { type: [String], default: [] },
    costUsd: { type: Number, default: 0 },
    error: { type: String, default: "" },
  },
  { timestamps: true, minimize: false },
);
researchSchema.index({ userId: 1, norm: 1 }, { unique: true });
researchSchema.index({ userId: 1, interchange: 1 });

export const PartResearch = model("MiPartResearch", researchSchema);

// ---------------------------------------------------------------- Claude spend for this section (per user, per month)

const usageSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  month: { type: String, required: true },
  usd: { type: Number, default: 0 },
  calls: { type: Number, default: 0 },
});
usageSchema.index({ userId: 1, month: 1 }, { unique: true });
export const MasterUsage = model("MiUsage", usageSchema);

export const month = () => new Date().toISOString().slice(0, 7);

export async function masterSpend(userId: Types.ObjectId | string): Promise<number> {
  return ((await MasterUsage.findOne({ userId, month: month() }).lean()) as any)?.usd ?? 0;
}

export async function addMasterUsage(userId: Types.ObjectId | string, usd: number, aiModel: string) {
  await Promise.all([MasterUsage.updateOne({ userId, month: month() }, { $inc: { usd, calls: 1 } }, { upsert: true }), addAiSpend(userId, "leads", aiModel, usd)]);
}
