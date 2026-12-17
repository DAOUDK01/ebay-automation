/** Master Inventory (all eBay accounts + vendors): API shapes and small helpers. */
export type MatchKind = "exact" | "related" | "possible" | "partial" | "keyword";
export type Fits = "yes" | "likely" | "no" | "unknown";

export interface ListingHit {
  source: "ebay";
  match: MatchKind;
  via: string;
  storeId: string;
  storeName: string;
  itemId: string;
  title: string;
  sku: string;
  url: string;
  imageUrl: string;
  price: number;
  currency: string;
  quantity: number | null;
  status: string;
  condition: string;
  brand: string;
  partNumbers: string[];
  compatCount: number;
  detailsLoaded: boolean;
  fits?: boolean | null;
  /** fits through another name of the car (GCC Sunny = US Versa): why */
  fitNote?: string;
  /** where the part goes ("front left"), "" when unknown */
  position: string;
  /** the customer asked for another side ("asked for left, this is right") */
  positionConflict: string;
}

export interface VendorHit {
  source: "vendor";
  match: MatchKind;
  via: string;
  vendorId: string;
  vendorName: string;
  /** the supplier (sheet) inside a group vendor; "" when the vendor has a single sheet */
  supplier: string;
  sheetId: string;
  leadTimeDays: number | null;
  id: string;
  partNumber: string;
  altPartNumbers: string[];
  title: string;
  brand: string;
  condition: string;
  quantity: number | null;
  inStock: boolean | null;
  cost: number | null;
  price: number | null;
  location: string;
  fitment: string;
  vendorSku: string;
  updatedAt: string;
  fits?: boolean | null;
  fitNote?: string;
  position: string;
  positionConflict: string;
}

export interface Research {
  partNumber: string;
  result: null | {
    part_name: string;
    part_type: string;
    brand: string;
    origin: "oem" | "aftermarket" | "unknown";
    interchange_numbers: { number: string; brand: string; source: string; confidence: string }[];
    fitment: { years: string; make: string; model: string; notes: string; source: string; confidence: string }[];
    customer_answer: string;
    caution: string;
    confidence: "low" | "medium" | "high";
  };
  references: { itemId: string; title: string; url: string; rowCount: number }[];
  costUsd: number;
  updatedAt: string;
}

export interface SearchResult {
  query: string;
  kind: "part_number" | "keywords";
  normalized: string;
  listings: ListingHit[];
  vendorItems: VendorHit[];
  availability: { ebayQuantity: number; ebayListings: number; vendorQuantity: number; vendorInStockNoCount: number; vendors: number };
  compatibility: {
    vehicles: { vehicle: string; years: string; count: number }[];
    rowCount: number;
    fromListings: number;
    vendorText: { vendorName: string; partNumber: string; text: string }[];
  };
  vehicle: null | {
    text: string;
    fits: Fits;
    reason: string;
    matches: Record<string, string>[];
    /** decoded from a VIN typed as the vehicle */
    vin?: null | { vin: string; make: string; model: string; year: number | null; liters: string; source: "nhtsa" | "vin"; note: string };
    /** side / position asked for ("front left") */
    position?: string;
  };
  research: Research | null;
  missingDetails: number;
  /** listings read from eBay during this search */
  readNow?: number;
}

export interface StoreIndex {
  id: string;
  name: string;
  listings: number;
  active: number;
  withDetails: number;
  withFitment: number;
  withPartNumber: number;
  units: number;
  updatedAt: string | null;
}

export interface MasterSummary {
  stores: StoreIndex[];
  vendors: number;
  vendorItems: number;
  claude: { spentUsd: number; budgetUsd: number };
}

export interface IndexedListing {
  storeId: string;
  storeName: string;
  itemId: string;
  title: string;
  sku: string;
  url: string;
  imageUrl: string;
  price: number;
  currency: string;
  quantity: number | null;
  status: string;
  condition: string;
  partNumbers: string[];
  compatCount: number;
  detailsAt: string | null;
  detailsError: string;
}

export interface LastImport {
  at: string | null;
  fileName: string;
  mode: string;
  rows: number;
  items: number;
  skipped: number;
  removed: number;
}

/** One of a vendor's stock lists (a file or a link), with its own column mapping and parts. */
export interface VendorSheet {
  id: string;
  name: string;
  feed: { url: string; refreshHours: number; nextAt: string | null; lastError: string };
  hasMapping: boolean;
  /** the supplier's own lead time / contact (for a vendor with one sheet per supplier) */
  leadTimeDays: number | null;
  contact: string;
  /** a column that looks like stock / quantity but isn't mapped */
  unmappedQuantity?: string;
  lastImport: LastImport;
  itemCount: number;
  createdAt: string;
}

export interface Vendor {
  id: string;
  name: string;
  contact: string;
  notes: string;
  leadTimeDays: number | null;
  defaultCondition: string;
  /** rows with no quantity: count as in stock (the sheet lists what they have) or unknown */
  noQuantityMeans: "in_stock" | "unknown";
  itemCount: number;
  createdAt: string;
  /** on the vendor page */
  sheets?: VendorSheet[];
}

/** a row of the vendor list */
export interface VendorSummary extends Vendor {
  sheetCount: number;
  lastImport: LastImport | null;
  links: { total: number; scheduled: number; failing: number };
}

export interface VendorItem {
  id: string;
  partNumber: string;
  altPartNumbers: string[];
  title: string;
  brand: string;
  condition: string;
  quantity: number | null;
  inStock: boolean | null;
  cost: number | null;
  price: number | null;
  location: string;
  fitment: string;
  vendorSku: string;
  notes: string;
  extra: Record<string, string>;
  sheetId?: string | null;
  updatedAt: string;
}

export const FIELDS = [
  { key: "partNumber", label: "Part number", hint: "Required. The main number customers search for.", multi: false },
  { key: "altPartNumbers", label: "Other part numbers", hint: "Interchange, OEM, superseded or cross-reference numbers.", multi: true },
  { key: "title", label: "Description", hint: "", multi: false },
  { key: "brand", label: "Brand", hint: "Part maker, not the vehicle make.", multi: false },
  { key: "condition", label: "Condition", hint: "", multi: false },
  { key: "quantity", label: "Quantity / in stock", hint: "Numbers, or yes/no.", multi: false },
  { key: "cost", label: "Our cost", hint: "", multi: false },
  { key: "price", label: "Retail price", hint: "", multi: false },
  { key: "location", label: "Location", hint: "", multi: false },
  { key: "fitment", label: "Fitment", hint: "Vehicle application text, or Year / Make / Model columns.", multi: true },
  { key: "vendorSku", label: "Vendor SKU", hint: "", multi: false },
  { key: "notes", label: "Notes", hint: "", multi: true },
] as const;
export type FieldKey = (typeof FIELDS)[number]["key"];
export type Mapping = Partial<Record<FieldKey, number | number[]>>;

export interface ImportPreview {
  fileId: string;
  fileName: string;
  /** the sheet this file updates; null = it becomes a new sheet */
  target: { id: string; name: string } | null;
  sheets: string[];
  sheet: string;
  headerRow: number;
  headers: string[];
  rows: string[][];
  dataRowCount: number;
  mapping: Mapping;
  mappingFrom: "saved" | "guess" | "given";
  /** which of the vendor's sheets the saved mapping came from */
  mappingSheet: string;
}

export interface ImportResult {
  rows: number;
  items: number;
  skipped: number;
  removed: number;
  skippedSamples: number[];
}

export const cols = (v: number | number[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** Send a file to the API as-is (not JSON). */
export async function uploadFile<T>(path: string, file: File, query: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`/api${path}?${new URLSearchParams({ name: file.name, ...query })}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) throw new Error(data?.error || `Upload failed (${res.status})`);
  return data as T;
}

export const qtyText = (q: number | null, inStock?: boolean | null) =>
  q !== null && q !== undefined ? String(q) : inStock === true ? "In stock" : inStock === false ? "0" : "—";

/** Download rows as a CSV file (opens in Excel / Google Sheets). The first row is the header. */
export function downloadCsv(fileName: string, rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // BOM so Excel reads non-English text (Arabic names) correctly
  const blob = new Blob(["﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const PART_TYPES = [
  "headlight", "tail light", "fog light", "side mirror", "bumper", "grille", "fender", "hood", "door", "trunk", "windshield",
  "gearbox", "engine", "radiator", "condenser", "ac compressor", "alternator", "starter", "fuel pump", "water pump",
  "brake pads", "brake rotor", "brake caliper", "control arm", "shock absorber", "axle", "steering rack", "dashboard",
  "instrument cluster", "ecu", "airbag", "seat", "window regulator", "wheel", "exhaust", "turbo",
];
