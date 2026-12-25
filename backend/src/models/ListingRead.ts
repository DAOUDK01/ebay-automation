import { Schema, model } from "mongoose";

/**
 * The daily full listing read of one store with more than 25,000 active listings (services/listingRead.ts).
 * It takes a few hours in short parts: `slices` are the end-date ranges still to read, soonest first.
 */
const listingReadSchema = new Schema(
  {
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, unique: true },
    startedAt: { type: Date, required: true },
    /** null while it is still being read */
    finishedAt: { type: Date, default: null },
    /** [from, to] in ms */
    slices: { type: [Schema.Types.Mixed], default: [] },
    /** listings read so far */
    read: { type: Number, default: 0 },
    /** listings eBay counted but didn't send (some changed while reading) */
    missing: { type: Number, default: 0 },
    /** eBay calls made for this read */
    calls: { type: Number, default: 0 },
    /** how many active listings the last finished read found */
    lastTotal: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const ListingRead = model("ListingRead", listingReadSchema);
