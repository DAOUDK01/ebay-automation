/**
 * Filling in a customer's details without anybody typing: country from the phone number, language from what they
 * wrote, kind of part and side from the request, how hot they are, and what is still missing.
 */
import { positionLabel, positionsOf } from "../master/position";

/** the details a complete lead has; the rest (company, TRN, ...) is only needed for some */
export const DETAILS = ["name", "phone", "city", "part", "make", "model", "year", "vin"] as const;
export type Detail = (typeof DETAILS)[number];
/** the groups the team already used in Zoho */
export const PART_CATEGORIES = ["powertrain", "body", "suspension", "electrical", "other"] as const;

/** a WhatsApp name like "." or "😀" isn't a name; "Customer" is what we call a lead without one */
export const isName = (s: string) => /\p{L}.*\p{L}/u.test(String(s ?? "")) && s !== "Customer";

export function missingOf(c: any): Detail[] {
  const car = c.vehicles?.at(-1) ?? {};
  const has: Record<Detail, unknown> = {
    name: isName(c.name) || c.company, phone: c.phoneKey || c.phone, city: c.city, part: c.lookingFor,
    make: car.make, model: car.model, year: car.year, vin: car.vin,
  };
  return DETAILS.filter((d) => !has[d]);
}

const COUNTRIES: Record<string, string> = {
  971: "United Arab Emirates", 966: "Saudi Arabia", 968: "Oman", 974: "Qatar", 973: "Bahrain", 965: "Kuwait", 964: "Iraq", 962: "Jordan",
  961: "Lebanon", 963: "Syria", 967: "Yemen", 970: "Palestine", 20: "Egypt", 249: "Sudan", 218: "Libya", 213: "Algeria", 216: "Tunisia",
  212: "Morocco", 222: "Mauritania", 91: "India", 92: "Pakistan", 880: "Bangladesh", 94: "Sri Lanka", 977: "Nepal", 93: "Afghanistan", 98: "Iran",
  90: "Turkey", 7: "Russia", 994: "Azerbaijan", 995: "Georgia", 374: "Armenia", 998: "Uzbekistan", 44: "United Kingdom", 49: "Germany", 33: "France",
  39: "Italy", 34: "Spain", 31: "Netherlands", 46: "Sweden", 1: "United States", 234: "Nigeria", 233: "Ghana", 254: "Kenya", 255: "Tanzania",
  256: "Uganda", 251: "Ethiopia", 252: "Somalia", 253: "Djibouti", 260: "Zambia", 263: "Zimbabwe", 27: "South Africa", 63: "Philippines",
  86: "China", 62: "Indonesia", 60: "Malaysia", 65: "Singapore", 61: "Australia",
};
export function countryOf(phoneKey: string): string {
  if (phoneKey.length < 10) return "";
  for (const n of [3, 2, 1]) if (COUNTRIES[phoneKey.slice(0, n)]) return COUNTRIES[phoneKey.slice(0, n)];
  return "";
}

export function languageOf(text: string): string {
  const n = (rx: RegExp) => (String(text ?? "").match(rx) ?? []).length;
  const arabic = n(/[\u0600-\u06ff]/g);
  const latin = n(/[a-z]/gi);
  if (arabic > latin / 2 && arabic > 1) return n(/[ٹڈڑںےہ]/g) > 1 ? "Urdu" : "Arabic";
  if (n(/[\u0400-\u04ff]/g) > latin) return "Russian";
  return latin > 1 ? "English" : "";
}

const CATEGORY: [(typeof PART_CATEGORIES)[number], RegExp][] = [
  // before the engine: "engine hood", "engine mount", "gearbox computer"
  ["body", /\b(hood|bonnet|bumper|grille?|fenders?|wings?|doors?|mirrors?|head\s?(light|lamp)s?|tail\s?(light|lamp)s?|fog\s?(light|lamp)s?|lights?|lamps?|trunk|boot|tailgate|windshield|windscreen|glass|quarter\s?panel|panel|spoiler|roof|sunroof|running\s?board|side\s?skirt|facelift|half\s?cut|seats?|dash(board)?|console|rims?|wheels?)\b|صدام|دعامي|كبوت|باب|مراي|منظر|شمع|فانوس|ليت|رفرف|زجاج|شبك/i],
  ["suspension", /\b(suspension|shocks?|struts?|springs?|control\s?arms?|ball\s?joints?|tie\s?rods?|steering|sway\s?bar|stabili[sz]er|knuckle|wheel\s?hub|bearings?|air\s?bags?\s?suspension|brakes?|calipers?|rotors?|axles?|subframe)\b|مساعد|مقص|دركسون|فرامل|بريك/i],
  ["electrical", /\b(ecu|ecm|pcm|tcm|bcm|modules?|computers?|sensors?|alternators?|starters?|batter(y|ies)|wiring|harness|switch(es)?|radio|screen|display|navigation|cluster|speedometer|camera|fuse|relay|airbags?|horn|actuators?)\b|كمبيوتر|سلف|دينمو|حساس|شاشة|بطارية|عداد/i],
  ["powertrain", /\b(engines?|motor|gear\s?box(es)?|gears?|transmissions?|differential|drive\s?shafts?|prop(eller)?\s?shaft|transfer\s?case|turbo(charger)?s?|cylinder|pistons?|crankshaft|camshaft|radiators?|compressors?|(water|fuel|oil)\s?pumps?|intake|exhaust|catalytic|throttle|injectors?|clutch|cvt)\b|محرك|مكين|ماكين|مكائن|قير|جير|ناقل|دفرنس|رديتر|كمبرسر|شفت/i],
];
export function categoryOf(part: string): string {
  const t = String(part ?? "").trim();
  if (!t) return "";
  return CATEGORY.find(([, rx]) => rx.test(t))?.[0] ?? "other";
}
export const sideOf = (part: string) => positionLabel(positionsOf(part));

/** hot = we know what they want and can probably sell it */
export function interestOf(c: any): "hot" | "warm" | "cold" {
  const missing = new Set(missingOf(c));
  const stock = { in_stock: 20, vendor: 10, possible: 10 }[c.availability as string] ?? 0;
  const score =
    (missing.has("part") ? 0 : 25) + (missing.has("make") ? 0 : 10) + (missing.has("model") ? 0 : 10) + (missing.has("year") ? 0 : 10) +
    (missing.has("vin") ? 0 : 15) + stock + (c.messages >= 3 ? 10 : 0);
  return score >= 65 ? "hot" : score >= 35 ? "warm" : "cold";
}

/** the https address in a text, for links we show ("" = none) */
export const httpsIn = (s: unknown) => /https:\/\/[^\s"'<>|]+/.exec(String(s ?? ""))?.[0].slice(0, 500) ?? "";

/**
 * The ready-made first messages of our ads ("I need a Headlight, Tail Light or Side Mirror for my car", "Can I get
 * more info on this?"). The customer only pressed a button: they say neither which part nor which language.
 */
const READY_MADE = [
  /hi\s+partsbazar360\s*!?[^a-z\u0600-\u06ff]*i need a headlight(,\s*(tail light( or side mirror( for my car\.?)?)?)?)?/gi,
  /hello!?\s*can i get more info on this\s*\??/gi,
  /hi,?\s*i'?m interested in auto parts\.?\s*can you check availability for me\s*\??/gi,
  /مرحب[\u0627\u064b\u0640]*\s*!?\s*هل يمكنني الحصول على مزيد من المعلومات حول هذا\s*؟?/g,
  /مرحب[\u0627\u064b\u0640]*\s*partsbazar360[^a-z\u0600-\u06ff]*أحتاج محرك أو ناقل حركة لسيارتي\.?/gi,
];
/** what they wrote themselves */
export const ownWords = (text: string) =>
  READY_MADE.reduce((t, rx) => t.replace(rx, " "), String(text ?? "").normalize("NFC")).replace(/[ \t]+/g, " ").trim();
/** is there anything to read in it? (an emoji or "?" isn't) */
export const hasWords = (text: string) => /[\p{L}\d]/u.test(ownWords(text));

/** "Taha  CS" and "taha cs" are the same person */
const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
export const sameName = (a: string, b: string) => !!flat(a) && flat(a) === flat(b);

/** job words WATI names carry: "Taha CS", "Atta Procurement" */
const ROLES = new Set(["cs", "customer", "service", "support", "care", "sales", "procurement", "purchase", "purchasing", "admin", "agent", "manager", "team"]);
/**
 * The team member behind a WATI or Zoho name. "Taha CS" is "Taha Siyal" when that is the only Taha in the team;
 * two different surnames ("Amar Khan", "Amar Raza") are never the same person.
 */
export function teamMember(team: string[] | undefined, name: string): string | undefined {
  const exact = team?.find((t) => sameName(t, name));
  if (exact) return exact;
  const words = (s: string) => flat(s).split(" ").filter((w) => w && !ROLES.has(w));
  const n = words(name);
  if (!n.length) return undefined;
  const first = (team ?? []).filter((t) => words(t)[0] === n[0]);
  if (first.length !== 1) return undefined;
  const t = words(first[0]!);
  return n.length === 1 || t.length === 1 || n.join(" ") === t.join(" ") ? first[0] : undefined;
}
