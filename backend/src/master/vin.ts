/**
 * VIN -> make, model, year, engine. NHTSA's free public decoder first (complete for cars built for North America,
 * often the make and year for others), then what the VIN itself says: the maker from its first three characters,
 * the model year from the 10th. Decodes are cached, so a VIN is looked up once.
 */
import { model, Schema } from "mongoose";
import { logger } from "../lib/logger";

export interface DecodedVin {
  vin: string;
  make: string;
  model: string;
  year: number | null;
  /** engine size in litres ("2.4"), "" when unknown */
  liters: string;
  /** "nhtsa": NHTSA's decoder; "vin": only the maker code and year character */
  source: "nhtsa" | "vin";
  /** something the staff should double-check */
  note: string;
}

const vinSchema = new Schema(
  { vin: { type: String, required: true, unique: true }, result: { type: Schema.Types.Mixed, default: null } },
  { timestamps: true },
);
export const VinDecode = model("MiVinDecode", vinSchema);

/** a 17-character VIN (no I, O or Q) */
export const isVin = (s: string) => /^[A-HJ-NPR-Z0-9]{17}$/.test(String(s ?? "").toUpperCase().replace(/[\s-]/g, ""));
export const findVin = (text: string) => /(?:^|[^A-Z0-9])([A-HJ-NPR-Z0-9]{17})(?![A-Z0-9])/i.exec(String(text ?? ""))?.[1]?.toUpperCase() ?? "";

/** World manufacturer codes (first 3 characters, or first 2 where the 3rd varies) for the makes seen here */
const WMI: Record<string, string> = {
  JT: "Toyota", "4T": "Toyota", "5T": "Toyota", "2T": "Toyota", MR0: "Toyota", MR1: "Toyota", MR2: "Toyota", MHF: "Toyota", AHT: "Toyota", "6T1": "Toyota", NMT: "Toyota", SB1: "Toyota",
  JTH: "Lexus", JTJ: "Lexus", "2T2": "Lexus", "58A": "Lexus",
  JN: "Nissan", "1N4": "Nissan", "1N6": "Nissan", "3N1": "Nissan", "3N6": "Nissan", "5N1": "Nissan", MNT: "Nissan", VSK: "Nissan", SJN: "Nissan", MDH: "Nissan",
  JNK: "Infiniti", JNR: "Infiniti", "5N3": "Infiniti",
  JH: "Honda", "1HG": "Honda", "2HG": "Honda", "2HK": "Honda", "5FN": "Honda", "5J6": "Honda", "19X": "Honda", SHH: "Honda", MRH: "Honda",
  "19U": "Acura", JH4: "Acura", "5J8": "Acura",
  KMH: "Hyundai", KM8: "Hyundai", "5NP": "Hyundai", "5NM": "Hyundai", MAL: "Hyundai", NLH: "Hyundai", TMA: "Hyundai", KMF: "Hyundai", "3KP": "Kia",
  KNA: "Kia", KND: "Kia", KNE: "Kia", "5XX": "Kia", "5XY": "Kia", U5Y: "Kia", MZB: "Kia",
  KMT: "Genesis",
  JM1: "Mazda", JM3: "Mazda", JM7: "Mazda", "3MZ": "Mazda", "3MV": "Mazda", MM8: "Mazda",
  JA3: "Mitsubishi", JA4: "Mitsubishi", JA7: "Mitsubishi", JMB: "Mitsubishi", JMY: "Mitsubishi", ML3: "Mitsubishi", MMB: "Mitsubishi", MMC: "Mitsubishi", "4A3": "Mitsubishi", "4A4": "Mitsubishi",
  JF1: "Subaru", JF2: "Subaru", "4S3": "Subaru", "4S4": "Subaru",
  JS1: "Suzuki", JS2: "Suzuki", JS3: "Suzuki", MA3: "Suzuki", MBH: "Suzuki", TSM: "Suzuki",
  "1G1": "Chevrolet", "1GC": "Chevrolet", "1GN": "Chevrolet", "1GB": "Chevrolet", "2G1": "Chevrolet", "3G1": "Chevrolet", "3GN": "Chevrolet", "3GC": "Chevrolet", KL1: "Chevrolet", KL7: "Chevrolet", "6G1": "Chevrolet",
  "1GT": "GMC", "1GK": "GMC", "2GT": "GMC", "3GT": "GMC", "1GD": "GMC",
  "1G6": "Cadillac", "1GY": "Cadillac",
  "1FA": "Ford", "1FB": "Ford", "1FD": "Ford", "1FM": "Ford", "1FT": "Ford", "2FM": "Ford", "3FA": "Ford", "3FM": "Ford", "3FT": "Ford", MAJ: "Ford", MPB: "Ford", NM0: "Ford", WF0: "Ford", LVS: "Ford",
  "1LN": "Lincoln", "5LM": "Lincoln", "2LM": "Lincoln",
  "1C3": "Chrysler", "2C3": "Chrysler", "1C4": "Jeep", "1J4": "Jeep", "1J8": "Jeep", "1C6": "Ram", "3C6": "Ram", "1B3": "Dodge", "1D3": "Dodge", "2B3": "Dodge", "2C4": "Dodge", "3D7": "Dodge",
  WDB: "Mercedes-Benz", WDC: "Mercedes-Benz", WDD: "Mercedes-Benz", WDF: "Mercedes-Benz", W1K: "Mercedes-Benz", W1N: "Mercedes-Benz", W1V: "Mercedes-Benz", "4JG": "Mercedes-Benz", "55S": "Mercedes-Benz",
  WBA: "BMW", WBS: "BMW", WBX: "BMW", WBY: "BMW", "5UX": "BMW", "5YM": "BMW",
  WAU: "Audi", WA1: "Audi", TRU: "Audi", WVW: "Volkswagen", WVG: "Volkswagen", "3VW": "Volkswagen", "1VW": "Volkswagen", WP0: "Porsche", WP1: "Porsche",
  SAL: "Land Rover", SAJ: "Jaguar", YV1: "Volvo", YV4: "Volvo", VF1: "Renault", VF3: "Peugeot", VF7: "Citroen", LSG: "Chevrolet",
};

/** the 10th character's model year (30-year cycle: the most recent year not in the future) */
export function vinYear(vin: string): number | null {
  const c = vin[9];
  const codes = "ABCDEFGHJKLMNPRSTVWXY123456789";
  const i = codes.indexOf(c);
  if (i < 0) return null;
  const max = new Date().getFullYear() + 1;
  let y = 1980 + i;
  while (y + 30 <= max) y += 30;
  return y;
}

/** the maker from the VIN's first characters ("" when not in the table) */
export const vinMake = (vin: string) => WMI[vin.slice(0, 3)] ?? WMI[vin.slice(0, 2)] ?? "";

/** decoded from the VIN alone */
export function localDecode(vin: string): DecodedVin {
  const v = vin.toUpperCase();
  // built for North America (1-5) the 10th character is always the year; elsewhere it often is, not always
  const na = /^[1-5]/.test(v);
  return {
    vin: v, make: vinMake(v), model: "", year: vinYear(v), liters: "", source: "vin",
    note: na ? "Model not in the VIN - ask the customer, or check the registration card." : "Read from the VIN's maker code and 10th character - confirm the year and model with the registration card.",
  };
}

const titleCase = (s: string) => String(s ?? "").toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
const MAKE_CASE: Record<string, string> = { BMW: "BMW", GMC: "GMC", "MERCEDES-BENZ": "Mercedes-Benz", "LAND ROVER": "Land Rover" };

/** Swappable in tests (no network). */
export const vinDeps = {
  fetch: (url: string) => fetch(url, { signal: AbortSignal.timeout(6000) }),
};

async function nhtsa(vin: string): Promise<Partial<DecodedVin> | null> {
  try {
    const res = await vinDeps.fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`);
    if (!res.ok) return null;
    const r = ((await res.json()) as any)?.Results?.[0];
    if (!r) return null;
    const make = String(r.Make ?? "").trim();
    const liters = Number(r.DisplacementL);
    return {
      make: MAKE_CASE[make.toUpperCase()] ?? titleCase(make),
      model: String(r.Model ?? "").trim(),
      year: Number(r.ModelYear) || null,
      liters: liters > 0 ? liters.toFixed(1) : "",
    };
  } catch (e: any) {
    logger.warn(`VIN decode: NHTSA unavailable: ${e?.message ?? e}`);
    return null;
  }
}

/** Decode a VIN (cached). null when it isn't a VIN. */
export async function decodeVin(raw: string): Promise<DecodedVin | null> {
  const vin = String(raw ?? "").toUpperCase().replace(/[\s-]/g, "");
  if (!isVin(vin)) return null;
  const cached = await VinDecode.findOne({ vin }).lean();
  if (cached?.result) return cached.result as DecodedVin;
  const local = localDecode(vin);
  const n = await nhtsa(vin);
  let out: DecodedVin = local;
  if (n && (n.make || n.model)) {
    out = {
      vin, source: "nhtsa",
      make: n.make || local.make,
      model: n.model ?? "",
      year: n.year ?? local.year,
      liters: n.liters ?? "",
      note: n.model ? "" : "NHTSA knows the maker and year but not the model (a car not built for North America) - ask the customer for the model.",
    };
  }
  // only a complete answer is kept for good; a partial one is looked up again next time
  if (out.make && out.model && out.year) await VinDecode.updateOne({ vin }, { $set: { result: out } }, { upsert: true });
  return out;
}

/** "2016 Nissan Sunny 1.5L" from a decode (empty parts left out) */
export const vinText = (d: DecodedVin) => [d.year, d.make, d.model, d.liters && `${d.liters}L`].filter(Boolean).join(" ");
