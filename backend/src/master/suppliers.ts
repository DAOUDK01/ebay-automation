/**
 * Suppliers inside a vendor: a vendor like "New Vendors, Dropshipping" holds one sheet per supplier. Matches name
 * the supplier (the sheet) and use its own lead time when it has one. A sheet without a real name (the default
 * "Stock sheet", or the vendor's own name) shows no supplier.
 */
import { Types } from "mongoose";
import { Vendor, VendorSheet } from "./models";

export interface SupplierInfo {
  /** "" when the sheet has no name of its own */
  supplier: string;
  leadTimeDays: number | null;
  contact: string;
}

const UNNAMED = /^stock\s*sheet$/i;

/** sheetId -> supplier info, for the sheets of the rows found */
export async function suppliersFor(rows: { sheetId?: Types.ObjectId | string | null; vendorId: Types.ObjectId | string }[]) {
  const sheetIds = [...new Set(rows.map((r) => (r.sheetId ? String(r.sheetId) : "")).filter(Boolean))];
  if (!sheetIds.length) return new Map<string, SupplierInfo>();
  const sheets = await VendorSheet.find({ _id: { $in: sheetIds } }).select("name vendorId leadTimeDays contact").lean();
  const vendorIds = [...new Set((sheets as any[]).map((s) => String(s.vendorId)))].map((v) => new Types.ObjectId(v));
  const vendorName = new Map((await Vendor.find({ _id: { $in: vendorIds } }).select("name").lean()).map((v) => [String(v._id), String(v.name).trim().toLowerCase()]));
  return new Map<string, SupplierInfo>(
    (sheets as any[]).map((s) => {
      const name = String(s.name ?? "").trim();
      const named = !!name && !UNNAMED.test(name) && name.toLowerCase() !== vendorName.get(String(s.vendorId));
      return [String(s._id), { supplier: named ? name : "", leadTimeDays: s.leadTimeDays ?? null, contact: s.contact ?? "" }];
    }),
  );
}

/** "New Vendors, Dropshipping → Gulf Spares", or just the vendor's name */
export const supplierLabel = (vendorName: string, supplier: string) => (supplier ? `${vendorName} → ${supplier}` : vendorName);
