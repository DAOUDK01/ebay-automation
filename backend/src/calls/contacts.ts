/** Who a number belongs to, and finding somebody to call: customers, vendors and the vendors' suppliers. */
import type { Types } from "mongoose";
import { phoneKey, who } from "../customers/link";
import { Customer } from "../customers/models";
import { Vendor, VendorSheet } from "../master/models";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** the phone numbers inside a free text like "Ahmed, 04 333 1234 / +971 50 111 2222, ahmed@x.ae" */
export function phonesIn(text: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  for (const m of String(text ?? "").replace(/\S+@\S+/g, " ").matchAll(/(?<![\w+])(?:\+|\()?\d[\d\s().-]{5,18}\d(?!\w)/g)) {
    const number = m[0].replace(/\s+/g, " ").trim();
    const key = phoneKey(number);
    if (key.length < 7 || key.length > 15 || seen.has(key)) continue;
    seen.add(key);
    found.push(number);
  }
  return found;
}

export interface Contact {
  type: "customer" | "vendor";
  id: string;
  name: string;
  /** what helps recognise them: stage and part, or the vendor a supplier belongs to */
  detail: string;
  phone: string;
  phoneKey: string;
  doNotCall: boolean;
}

const customerContact = (c: any, phone = c.phone): Contact => {
  const car = c.vehicles?.at(-1);
  return {
    type: "customer", id: String(c._id), name: who(c), phone, phoneKey: phoneKey(phone), doNotCall: !!c.doNotCall,
    detail: [c.lookingFor, car && [car.year, car.make, car.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ").slice(0, 160),
  };
};

/** every number written for a vendor or one of its suppliers */
async function vendorContacts(userId: Types.ObjectId): Promise<Contact[]> {
  const [vendors, sheets]: [any[], any[]] = await Promise.all([
    Vendor.find({ userId }).select("name contact").sort({ name: 1 }).lean(),
    VendorSheet.find({ userId, contact: { $gt: "" } }).select("name vendorId contact").lean(),
  ]);
  const name = new Map(vendors.map((v) => [String(v._id), v.name]));
  const list = (id: unknown, label: string, detail: string, contact: string): Contact[] =>
    phonesIn(contact).map((phone) => ({ type: "vendor", id: String(id), name: label, detail, phone, phoneKey: phoneKey(phone), doNotCall: false }));
  return [
    ...vendors.flatMap((v) => list(v._id, v.name, "Vendor", v.contact)),
    ...sheets.filter((s) => name.has(String(s.vendorId))).flatMap((s) => list(s.vendorId, s.name, `Supplier of ${name.get(String(s.vendorId))}`, s.contact)),
  ];
}

export async function findContact(userId: Types.ObjectId, number: string): Promise<Contact | null> {
  const key = phoneKey(number);
  if (key.length < 7) return null;
  const c: any = await Customer.findOne({ userId, phoneKey: key }).select("name company phone lookingFor vehicles doNotCall").lean();
  if (c) return customerContact(c);
  const vendor = (await vendorContacts(userId)).find((v) => v.phoneKey === key);
  if (vendor) return vendor;
  // a customer's second number, typed any way
  const others: any[] = await Customer.find({ userId, otherPhone: { $regex: `${key.slice(-7).split("").join("\\D*")}\\D*$` } })
    .select("name company phone otherPhone lookingFor vehicles doNotCall").limit(20).lean();
  const other = others.find((o) => phoneKey(o.otherPhone) === key);
  return other ? customerContact(other, other.otherPhone) : null;
}

/** by name or number; without words: vendors only (customers are too many to list) */
export async function searchContacts(userId: Types.ObjectId, q: string): Promise<Contact[]> {
  const text = q.trim().slice(0, 100);
  const digits = /^[\d\s+()-]+$/.test(text) ? text.replace(/\D/g, "").replace(/^0+/, "") : "";
  const vendors = (await vendorContacts(userId)).filter(
    (v) => !text || v.name.toLowerCase().includes(text.toLowerCase()) || (digits.length >= 3 && v.phoneKey.includes(digits)),
  );
  if (!text) return vendors.slice(0, 50);
  const rx = { $regex: esc(text), $options: "i" };
  const customers: any[] = await Customer.find({
    userId, phone: { $gt: "" },
    $or: [{ name: rx }, { company: rx }, ...(digits.length >= 3 ? [{ phoneKey: { $regex: digits } }] : [])],
  }).select("name company phone lookingFor vehicles doNotCall").sort({ updatedAt: -1 }).limit(20).lean();
  return [...customers.map((c) => customerContact(c)), ...vendors.slice(0, 20)];
}
