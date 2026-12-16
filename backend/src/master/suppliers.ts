/**
 * Suppliers inside a vendor: a vendor like "New Vendors, Dropshipping" holds one sheet per supplier. Matches name
 * the supplier (the sheet) and use its own lead time when it has one. Vendors with a single sheet show no
 * supplier name (their sheet is just "the stock list").
 */
import { Types } from "mongoose";
import { VendorSheet } from "./models";

export interface SupplierInfo {
  /** "" when the vendor has only one sheet */
  supplier: string;
  leadTimeDays: number | null;
  contact: string;
}

/** sheetId -> supplier info, for the sheets of the rows found */
export async function suppliersFor(rows: { sheetId?: Types.ObjectId | string | null; vendorId: Types.ObjectId | string }[]) {
  const sheetIds = [...new Set(rows.map((r) => (r.sheetId ? String(r.sheetId) : "")).filter(Boolean))];
  const vendorIds = [...new Set(rows.map((r) => String(r.vendorId)))];
  if (!sheetIds.length) return new Map<string, SupplierInfo>();
  const [sheets, counts] = await Promise.all([
    VendorSheet.find({ _id: { $in: sheetIds } }).select("name vendorId leadTimeDays contact").lean(),
    VendorSheet.aggregate([{ $match: { vendorId: { $in: vendorIds.map((v) => new Types.ObjectId(v)) } } }, { $group: { _id: "$vendorId", n: { $sum: 1 } } }]),
  ]);
  const many = new Set(counts.filter((c) => c.n > 1).map((c) => String(c._id)));
  return new Map<string, SupplierInfo>(
    (sheets as any[]).map((s) => [
      String(s._id),
      { supplier: many.has(String(s.vendorId)) ? s.name : "", leadTimeDays: s.leadTimeDays ?? null, contact: s.contact ?? "" },
    ]),
  );
}

/** "New Vendors, Dropshipping → Gulf Spares", or just the vendor's name */
export const supplierLabel = (vendorName: string, supplier: string) => (supplier ? `${vendorName} → ${supplier}` : vendorName);
