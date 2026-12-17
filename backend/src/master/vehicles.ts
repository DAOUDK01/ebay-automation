/**
 * Car model names: the same car under its GCC and its US name, and matching a model as a whole model.
 *
 * eBay's compatibility tables use US model names. Customers here say "Sunny", "Cerato", "Attrage": those cars are
 * listed on eBay as the Versa, Forte, Mirage G4. A match through another name is reported as "sister" (probably
 * fits: check side / trim / engine), never as a plain yes, unless it is only another spelling ("Mazda6" = "6").
 *
 * Whole-model matching: "Corolla" must not match a "Corolla Cross", "Land Cruiser" not a "Land Cruiser Prado",
 * "Mazda 3" not a "CX-30".
 */
import { canonicalMake, makeRegex, modelWord } from "./synonyms";

export const compactModel = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOW = new Date().getFullYear() + 1;

/** another name the customer's car is listed under on eBay */
export interface ModelRef {
  make: string;
  model: string;
  /** "same": only another way to write it; "sister": the same car sold under another name (probably fits) */
  kind: "same" | "sister";
  /** model years this applies to (the customer's year) */
  from: number;
  to: number;
  note: string;
  /** a family of models instead of one name (Mercedes C200 -> C250, C300 ...), on the compacted model */
  pattern?: RegExp;
  /** the same family as a regex on eBay's Model field / a title */
  field?: RegExp;
}

interface Entry {
  make: string;
  /** the names customers use for it */
  names: string[];
  refs: Omit<ModelRef, "kind">[];
  kind: "same" | "sister";
}

const S = (make: string, names: string[], refs: Omit<ModelRef, "kind">[]): Entry => ({ make, names, refs, kind: "sister" });
const SAME = (make: string, names: string[], model: string): Entry => ({
  make, names, kind: "same", refs: [{ make, model, from: 1950, to: NOW, note: `"${names[0]}" is listed as "${model}"` }],
});

/** GCC / other-market names -> the US names eBay lists them under. Only cars that really are the same car. */
export const MODEL_MAP: Entry[] = [
  S("Nissan", ["Sunny"], [{ make: "Nissan", model: "Versa", from: 2012, to: NOW, note: "the GCC Sunny is sold in the US as the Nissan Versa sedan" }]),
  S("Nissan", ["Tiida"], [{ make: "Nissan", model: "Versa", from: 2007, to: 2012, note: "the Tiida is sold in the US as the Nissan Versa" }]),
  S("Nissan", ["Sylphy"], [{ make: "Nissan", model: "Sentra", from: 2013, to: NOW, note: "the Sylphy is sold in the US as the Nissan Sentra" }]),
  S("Nissan", ["X-Trail", "XTrail"], [{ make: "Nissan", model: "Rogue", from: 2014, to: NOW, note: "the X-Trail is sold in the US as the Nissan Rogue" }]),
  S("Nissan", ["Patrol"], [
    { make: "Nissan", model: "Armada", from: 2017, to: NOW, note: "the Patrol Y62 is sold in the US as the Nissan Armada (2017+)" },
    { make: "Infiniti", model: "QX56", from: 2011, to: 2013, note: "the Patrol Y62 shares its platform with the Infiniti QX56" },
    { make: "Infiniti", model: "QX80", from: 2014, to: NOW, note: "the Patrol Y62 shares its platform with the Infiniti QX80" },
  ]),
  S("Nissan", ["Navara"], [{ make: "Nissan", model: "Frontier", from: 2005, to: 2014, note: "the Navara D40 is the US Nissan Frontier - engines differ" }]),
  S("Toyota", ["Land Cruiser Prado", "Prado"], [
    { make: "Lexus", model: "GX460", from: 2010, to: 2023, note: "the Prado J150 is the base of the Lexus GX 460 - mechanical parts are shared, body parts and lights differ" },
    { make: "Toyota", model: "4Runner", from: 2010, to: NOW, note: "the Prado J150 shares its chassis with the 4Runner - mechanical parts only" },
  ]),
  S("Toyota", ["Land Cruiser"], [{ make: "Lexus", model: "LX570", from: 2008, to: 2021, note: "the Land Cruiser 200 shares its platform with the Lexus LX 570 - body parts differ" }]),
  S("Hyundai", ["Avante"], [{ make: "Hyundai", model: "Elantra", from: 1990, to: NOW, note: "the Avante is the Hyundai Elantra" }]),
  S("Hyundai", ["Grandeur"], [{ make: "Hyundai", model: "Azera", from: 2006, to: 2017, note: "the Grandeur is sold in the US as the Hyundai Azera" }]),
  S("Kia", ["Cerato"], [{ make: "Kia", model: "Forte", from: 2010, to: NOW, note: "the Cerato is sold in the US as the Kia Forte" }]),
  S("Kia", ["K5"], [{ make: "Kia", model: "Optima", from: 2011, to: 2020, note: "the K5 was sold in the US as the Kia Optima until 2020" }]),
  S("Kia", ["Optima"], [{ make: "Kia", model: "K5", from: 2021, to: NOW, note: "the Optima is sold in the US as the Kia K5 from 2021" }]),
  S("Kia", ["K7", "Cadenza"], [{ make: "Kia", model: "Cadenza", from: 2014, to: 2020, note: "the K7 is sold in the US as the Kia Cadenza" }]),
  S("Kia", ["Mohave"], [{ make: "Kia", model: "Borrego", from: 2009, to: 2011, note: "the Mohave was sold in the US as the Kia Borrego" }]),
  S("Mitsubishi", ["Attrage"], [{ make: "Mitsubishi", model: "Mirage G4", from: 2017, to: NOW, note: "the Attrage is sold in the US as the Mitsubishi Mirage G4" }]),
  S("Mitsubishi", ["Pajero"], [{ make: "Mitsubishi", model: "Montero", from: 2001, to: 2006, note: "the Pajero was sold in the US as the Mitsubishi Montero" }]),
  S("Mitsubishi", ["ASX"], [{ make: "Mitsubishi", model: "Outlander Sport", from: 2011, to: NOW, note: "the ASX is sold in the US as the Mitsubishi Outlander Sport" }]),
  S("Honda", ["Jazz"], [{ make: "Honda", model: "Fit", from: 2007, to: NOW, note: "the Jazz is sold in the US as the Honda Fit" }]),
  S("Chevrolet", ["Lumina"], [
    { make: "Pontiac", model: "G8", from: 2008, to: 2009, note: "the GCC Lumina (Holden Commodore) was sold in the US as the Pontiac G8" },
    { make: "Chevrolet", model: "SS", from: 2014, to: 2017, note: "the GCC Lumina (Holden Commodore) was sold in the US as the Chevrolet SS" },
  ]),
  SAME("Mazda", ["Mazda6", "Mazda 6"], "6"),
  SAME("Mazda", ["Mazda3", "Mazda 3"], "3"),
  SAME("Mazda", ["Mazda2", "Mazda 2"], "2"),
  SAME("Mazda", ["Mazda5", "Mazda 5"], "5"),
  SAME("Toyota", ["LC200", "LC 200", "Land Cruiser 200"], "Land Cruiser"),
  SAME("Lexus", ["LX 570"], "LX570"),
  SAME("Lexus", ["GX 460"], "GX460"),
];

/**
 * Longer model names that start or end with a shorter one: a customer who says the long name doesn't have the
 * short-named car ("Corolla Cross" is not a "Corolla").
 */
export const COMPOUND_MODELS = [
  "Corolla Cross", "Corolla iM", "Yaris Cross", "Land Cruiser Prado", "Camry Solara", "Grand Cherokee", "Grand Vitara",
  "Grand Caravan", "Grand Marquis", "Range Rover Sport", "Range Rover Evoque", "Range Rover Velar", "Discovery Sport",
  "Santa Fe Sport", "Santa Fe XL", "Accord Crosstour", "Outlander Sport", "Pajero Sport", "Montero Sport", "Elantra GT",
  "Mirage G4", "Kona Electric", "Ioniq 5", "Ioniq 6", "Sentra Classic", "Patrol Safari", "Civic del Sol",
].map(compactModel);

/** a load class after a truck's name: a customer's "Silverado" may be any of them */
const LOAD_CLASS = /^(?:\d{3,4}(?:hd)?|hd|ld|classic|limited)$/;

/** the customer's words, compacted, without the year ("2016 Land Cruiser Prado" -> ["land","cruiser","prado"]) */
export const modelWords = (text: string) => String(text ?? "").split(/\s+/).map(compactModel).filter(Boolean);

/**
 * Does the customer's text name this model as a whole model?
 *  "same": the words hold exactly this model ("toyota corolla le" for "Corolla"),
 *  "base": they name the truck without its load class ("silverado" for "Silverado 1500"),
 *  null: not named, or named as part of a longer model ("corolla cross" for "Corolla").
 */
export function modelIn(words: string[], model: string): "same" | "base" | null {
  const m = compactModel(model);
  if (!m) return null;
  const joined = words.join("");
  // the customer said a longer model that contains this one
  if (COMPOUND_MODELS.some((c) => c !== m && c.includes(m) && joined.includes(c))) return null;
  for (let i = 0; i < words.length; i++) {
    let acc = "";
    for (let j = i; j < words.length && acc.length < m.length; j++) {
      acc += words[j];
      if (acc === m) return "same";
      // "silverado" said, "silverado1500" listed: only if no other load class was given
      if (m.startsWith(acc) && LOAD_CLASS.test(m.slice(acc.length)) && acc.length >= 3) {
        const next = words[j + 1] ?? "";
        if (!LOAD_CLASS.test(next) && !/^\d/.test(next)) return "base";
      }
    }
  }
  return null;
}

/** regex for an eBay compatibility row's Model field: the whole model, any spacing / dashes ("CR-V" = "crv") */
export function modelFieldRegex(model: string): RegExp | null {
  const m = compactModel(model);
  if (!m) return null;
  const body = m.split("").map(esc).join("[\\s-]?");
  return new RegExp(`^\\s*${body}(?:[\\s-]*(?:\\d{3,4}(?:hd)?|hd))?\\s*$`, "i");
}

/** regex for the model in a title or fitment text, not followed by what makes it a longer model ("Corolla" not "Corolla Cross") */
export function modelTextRegex(model: string): RegExp | null {
  const m = compactModel(model);
  if (!m) return null;
  const tails = COMPOUND_MODELS.filter((c) => c !== m && c.startsWith(m)).map((c) => c.slice(m.length));
  const body = m.split("").map(esc).join("[\\s-]?");
  const guard = tails.length ? `(?![\\s-]*(?:${tails.map((t) => t.split("").map(esc).join("[\\s-]?")).join("|")})(?![a-z0-9]))` : "";
  return new RegExp(`(?:^|[^a-z0-9])${body}(?![a-z])${guard}`, "i");
}

/** Mercedes classes ("C200" -> C-Class) and BMW series ("520i" -> 5 Series): same body, other engines */
function familyRef(make: string, model: string): ModelRef | null {
  const c = compactModel(model);
  if (make === "Mercedes-Benz") {
    const m = /^(a|b|c|cl|cla|cls|e|g|gl|gla|glb|glc|gle|glk|gls|ml|s|sl|slk)(\d{2,3})[a-z]*$/.exec(c) ?? /^(a|b|c|cla|cls|e|g|gla|glb|glc|gle|gls|s)class$/.exec(c);
    if (!m) return null;
    const cls = m[1];
    return { make, model: `${cls.toUpperCase()}-Class`, kind: "sister", from: 1950, to: NOW, note: `another ${cls.toUpperCase()}-Class model (other engine) - body parts match, engine parts may not`, pattern: new RegExp(`^${cls}(?:\\d{2,3}[a-z]*|class)$`), field: new RegExp(`(?:^|[^a-z0-9])${cls}[\\s-]?(?:\\d{2,3}[a-z]*|class)(?![a-z0-9])`, "i") };
  }
  if (make === "BMW") {
    const m = /^([1-8])(\d{2})[a-z]*$/.exec(c) ?? /^([1-8])series$/.exec(c);
    if (!m) return null;
    return { make, model: `${m[1]} Series`, kind: "sister", from: 1950, to: NOW, note: `another ${m[1]} Series model (other engine) - body parts match, engine parts may not`, pattern: new RegExp(`^${m[1]}(?:\\d{2}[a-z]*|series)$`), field: new RegExp(`(?:^|[^a-z0-9])${m[1]}(?:\\d{2}[a-z]*|[\\s-]?series)(?![a-z0-9])`, "i") };
  }
  return null;
}

/** The other names a car is listed under on eBay, for the customer's year (null = any year). */
export function otherNames(make: string, model: string, year: number | null): ModelRef[] {
  const mk = canonicalMake(make);
  const words = modelWords(model);
  const out: ModelRef[] = [];
  for (const e of MODEL_MAP) {
    if (mk && compactModel(mk) !== compactModel(e.make)) continue;
    if (!e.names.some((n) => modelIn(words, n) === "same")) continue;
    for (const r of e.refs) if (!year || (year >= r.from && year <= r.to)) out.push({ ...r, kind: e.kind });
  }
  const fam = familyRef(mk, model);
  if (fam) out.push(fam);
  return out;
}

/** Same as otherNames, for free text where make and model aren't separated ("2016 nissan sunny 1.5"). */
export function otherNamesInText(words: string[], year: number | null): ModelRef[] {
  const out: ModelRef[] = [];
  const named = makesNamed(words);
  for (const e of MODEL_MAP) {
    if (!e.names.some((n) => modelIn(words, n) === "same")) continue;
    // the make may be left out ("2016 sunny"), but another make named means another car
    if (named.length && !named.includes(compactModel(e.make))) continue;
    for (const r of e.refs) if (!year || (year >= r.from && year <= r.to)) out.push({ ...r, kind: e.kind });
  }
  for (const make of ["Mercedes-Benz", "BMW"]) {
    const variants = make === "BMW" ? ["bmw"] : ["mercedes", "benz", "mercedesbenz", "merc"];
    if (!words.some((w) => variants.includes(w))) continue;
    for (let i = 0; i < words.length; i++) {
      const fam = familyRef(make, words[i]) ?? (words[i + 1] ? familyRef(make, words[i] + words[i + 1]) : null);
      if (fam) {
        out.push(fam);
        break;
      }
    }
  }
  return out;
}

/** compacted makes, to tell "another make was named" */
export const KNOWN_MAKES = [
  "toyota", "lexus", "nissan", "infiniti", "honda", "acura", "hyundai", "kia", "genesis", "mazda", "mitsubishi", "subaru", "suzuki",
  "chevrolet", "chevy", "gmc", "cadillac", "buick", "ford", "lincoln", "dodge", "jeep", "chrysler", "ram", "volkswagen", "audi",
  "bmw", "mercedes", "porsche", "landrover", "jaguar", "volvo", "peugeot", "renault", "pontiac",
];

/** the makes named in the customer's words, as canonical compacted names ("chevy" -> "chevrolet") */
export function makesNamed(words: string[]): string[] {
  const out = new Set<string>();
  for (const w of words) {
    const canon = compactModel(canonicalMake(w));
    if (KNOWN_MAKES.includes(w) || canon !== w) out.add(canon);
  }
  if (words.join("").includes("landrover") || words.join("").includes("rangerover")) out.add("landrover");
  return [...out].filter((m) => KNOWN_MAKES.includes(m) || m === "mercedesbenz");
}

/** the model to search titles / tables for: a longer model kept whole, else the main word ("Civic EX" -> "Civic") */
export function searchModel(model: string, fallback: (m: string) => string): string {
  return mainModel(model) || fallback(model);
}

/** Does an eBay row's model (+ make) match a ModelRef? */
export function refMatchesRow(ref: ModelRef, row: { Make?: string; Model?: string }): boolean {
  if (compactModel(row.Make ?? "") && compactModel(canonicalMake(row.Make ?? "")) !== compactModel(ref.make)) return false;
  const rm = compactModel(row.Model ?? "");
  if (!rm) return false;
  if (ref.pattern) return ref.pattern.test(rm);
  return rm === compactModel(ref.model);
}

/**
 * The model's main words for a search: trims and generations dropped ("Civic EX" -> "Civic", "Golf 7" -> "Golf"),
 * but a longer model kept whole ("Corolla Cross", "Land Cruiser Prado").
 */
export function mainModel(model: string): string {
  const words = String(model ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  for (let n = Math.min(3, words.length); n >= 2; n--) {
    const c = compactModel(words.slice(0, n).join(""));
    if (COMPOUND_MODELS.includes(c)) return words.slice(0, n).join(" ");
  }
  return "";
}

/** one name a car is listed under, as database conditions */
export interface CarName {
  make: string;
  model: string;
  makeRx: RegExp;
  /** eBay compatibility row's Model field */
  modelField: RegExp | null;
  /** the model in a title / fitment text */
  modelText: RegExp | null;
  /** null: the customer's own name for the car */
  ref: ModelRef | null;
}

/** Every name to look a car up under: the customer's own name, then the US / family names (for the year, if given). */
export function carNames(make: string, model: string, year: number | null): CarName[] {
  const mk = canonicalMake(make);
  const own = searchModel(model, modelWord);
  const out: CarName[] = [];
  // no make given ("sunny gearbox"): the own name matches any make; its other names still name theirs
  const makeRx = mk ? makeRegex(mk) : /(?:)/;
  if (makeRx && (mk || own)) out.push({ make: mk, model: own, makeRx, modelField: own ? modelFieldRegex(own) : null, modelText: own ? modelTextRegex(own) : null, ref: null });
  if (!model) return out;
  for (const ref of otherNames(mk, model, year)) {
    const rx = makeRegex(ref.make);
    if (!rx) continue;
    out.push({
      make: ref.make, model: ref.model, makeRx: rx, ref,
      modelField: ref.field ?? modelFieldRegex(ref.model),
      modelText: ref.field ?? modelTextRegex(ref.model),
    });
  }
  return out;
}

/** which of the car's names an eBay row is listed for (own name first) */
export function rowName(names: CarName[], row: { Make?: string; Model?: string }): CarName | null {
  return names.find((n) => n.makeRx.test(row.Make ?? "") && (!n.modelField || n.modelField.test(row.Model ?? ""))) ?? null;
}
