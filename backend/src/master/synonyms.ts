/**
 * Cross-compatibility vocabulary: the same part and the same car are written many ways.
 * - Part names: "headlight" = "head lamp" = "headlamp" = "lamp, head" (GM catalog style) ...
 * - Makes: "Chevy" = "Chevrolet", "VW" = "Volkswagen", "Merc" / "Benz" = "Mercedes-Benz" ...
 * - Models: customers add generations / trims ("Golf 7", "Civic EX") that listings don't have.
 */

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** canonical part name -> other ways to write it (lowercase). Inverted catalog forms ("lamp, head") included. */
export const PART_SYNONYMS: Record<string, string[]> = {
  headlight: ["head light", "headlamp", "head lamp", "lamp, head", "lamp head", "headlight assembly", "front light", "fanoos", "فانوس"],
  "tail light": ["فانوس خلفي", "اسطب", "استب", "ستوب", "taillight", "tail lamp", "taillamp", "rear light", "lamp, tail", "lamp, rear", "rear lamp", "stop lamp", "lamp, stop"],
  "fog light": ["fog lamp", "foglight", "foglamp", "lamp, fog"],
  "turn signal": ["indicator", "blinker", "side marker", "lamp, turn", "turn lamp", "signal lamp"],
  "side mirror": ["مراية", "مرايه", "door mirror", "wing mirror", "outside mirror", "mirror, o/s", "mirror, outside", "rear view mirror", "mirror", "مرايا"],
  bumper: ["bumper cover", "fascia", "bpr", "bumper fascia", "صدام"],
  grille: ["شبك", "grill", "radiator grille", "grille, radiator", "front grille"],
  fender: ["رفرف", "fender panel", "quarter panel", "panel, fender", "wing panel"],
  hood: ["كبوت", "كابوت", "bonnet", "hood panel", "panel, hood"],
  door: ["door shell", "door assembly", "door panel", "panel, door"],
  trunk: ["tailgate", "boot lid", "trunk lid", "liftgate", "lid, trunk", "deck lid"],
  windshield: ["windscreen", "front glass", "glass, windshield"],
  gearbox: ["transmission", "trans", "transaxle", "automatic transmission", "manual transmission", "cvt", "جير", "قير"],
  engine: ["engine assembly", "complete engine", "long block", "short block", "engine, complete", "مكينة", "محرك"],
  radiator: ["رديتر", "راديتر", "radiator assembly", "cooling radiator", "rad"],
  condenser: ["ac condenser", "a/c condenser", "condenser, a/c"],
  "ac compressor": ["كمبروسر", "a/c compressor", "compressor, a/c", "air conditioning compressor", "compressor"],
  alternator: ["دينمو", "generator", "dynamo"],
  starter: ["سلف", "starter motor", "motor, starter"],
  "fuel pump": ["pump, fuel", "fuel pump assembly"],
  "water pump": ["pump, water", "coolant pump"],
  "brake pads": ["فحمات", "قماشات", "pad kit, disc brake", "disc brake pad", "brake pad", "pads"],
  "brake rotor": ["brake disc", "disc, brake", "rotor"],
  "brake caliper": ["caliper", "caliper, brake"],
  "control arm": ["wishbone", "arm, control", "lower arm", "upper arm"],
  "shock absorber": ["مساعد", "مساعدات", "shock", "strut", "damper", "absorber, shock", "strut assembly"],
  axle: ["cv axle", "drive shaft", "driveshaft", "half shaft", "shaft, drive", "cv joint"],
  "steering rack": ["rack and pinion", "steering gear", "gear, steering"],
  "dashboard": ["dash panel", "instrument panel", "panel, instrument", "dash"],
  "instrument cluster": ["speedometer", "gauge cluster", "cluster, instrument", "dash cluster"],
  ecu: ["ecm", "engine control module", "pcm", "module, engine control", "computer"],
  "airbag": ["air bag", "srs", "inflator"],
  "seat": ["seat assembly", "front seat", "rear seat"],
  "window regulator": ["regulator, window", "window motor", "power window motor"],
  "wheel": ["rim", "alloy wheel", "wheel, alloy"],
  "exhaust": ["muffler", "catalytic converter", "exhaust pipe", "pipe, exhaust"],
  "intake manifold": ["manifold, intake"],
  "turbo": ["turbocharger"],
  "oil filter": ["filter, oil"],
  "air filter": ["filter, air", "element, air cleaner"],
};

/** make aliases -> the name listings and eBay's tables use */
export const MAKE_ALIASES: Record<string, string> = {
  chevy: "Chevrolet",
  chev: "Chevrolet",
  vw: "Volkswagen",
  volks: "Volkswagen",
  merc: "Mercedes-Benz",
  mercedes: "Mercedes-Benz",
  benz: "Mercedes-Benz",
  mb: "Mercedes-Benz",
  bmw: "BMW",
  landrover: "Land Rover",
  "range rover": "Land Rover",
  rangerover: "Land Rover",
  gmc: "GMC",
  infinity: "Infiniti",
  hyundia: "Hyundai",
  hundai: "Hyundai",
  toyta: "Toyota",
  nisan: "Nissan",
  mitsu: "Mitsubishi",
  alfa: "Alfa Romeo",
  "تويوتا": "Toyota",
  "نيسان": "Nissan",
  "هوندا": "Honda",
  "هيونداي": "Hyundai",
  "كيا": "Kia",
  "لكزس": "Lexus",
  "مرسيدس": "Mercedes-Benz",
  "شفروليه": "Chevrolet",
  "فورد": "Ford",
};

const compact = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, "");

/** "chevy" -> "Chevrolet"; unknown makes come back as written */
export function canonicalMake(make: string): string {
  const m = String(make ?? "").trim();
  return MAKE_ALIASES[m.toLowerCase()] ?? MAKE_ALIASES[compact(m)] ?? m;
}

/** words for the same make, compacted ("mercedes-benz" -> ["mercedesbenz", "mercedes", "benz", "merc", "mb"]) */
export function makeVariants(make: string): string[] {
  const canon = canonicalMake(make);
  const c = compact(canon);
  const out = new Set([c, ...canon.toLowerCase().split(/[\s-]+/).map(compact).filter((w) => w.length >= 3)]);
  for (const [alias, to] of Object.entries(MAKE_ALIASES)) if (compact(to) === c) out.add(compact(alias));
  return [...out].filter(Boolean);
}

/**
 * The model's main word: "Golf 7" -> "Golf", "Civic EX" -> "Civic", "F-150" -> "F-150", "Land Cruiser" -> "Land Cruiser".
 * Customers add generations and trims that listing titles don't have.
 */
export function modelWord(model: string): string {
  const words = String(model ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  if (words.length >= 2 && /^(land|range|grand|santa|town|model|mini|rav|cr|hr|x|e|c|s|g)$/i.test(words[0]) && !/^\d+$/.test(words[1])) return `${words[0]} ${words[1]}`;
  return words[0];
}

/** every way to write a part, for one term the customer / team used ("head lamp" -> headlight family) */
export function partVariants(term: string): string[] {
  const t = String(term ?? "").trim().toLowerCase();
  if (!t) return [];
  const c = compact(t);
  for (const [canon, list] of Object.entries(PART_SYNONYMS)) {
    const family = [canon, ...list];
    if (family.some((f) => compact(f) === c)) return [...new Set(family)];
  }
  // "front left headlight" contains a known part: use that part's family + the words as written
  for (const [canon, list] of Object.entries(PART_SYNONYMS)) {
    if (c.includes(compact(canon)) && compact(canon).length >= 4) return [...new Set([t, canon, ...list])];
  }
  return [t];
}

/**
 * One regex that matches a part written any of its ways in a title: spacing / dashes / plural "s" ignored,
 * "lamp, head" matched as "lamp head" too.
 */
export function partRegex(terms: string[]): RegExp | null {
  const forms = [...new Set(terms.flatMap(partVariants))]
    .filter((f) => f.replace(/[^a-z؀-ۿ]/gi, "").length >= 3)
    .map((f) => f.split(/[\s,/-]+/).filter(Boolean).map(esc).join("[\\s,/-]*") + "s?");
  if (!forms.length) return null;
  return new RegExp(`(?:^|[^a-z])(?:${forms.join("|")})(?![a-z])`, "i");
}

/** the make written any of its ways, as a regex on titles / fitment text */
export function makeRegex(make: string): RegExp | null {
  const canon = canonicalMake(make);
  if (!canon) return null;
  const forms = new Set<string>([canon, ...Object.entries(MAKE_ALIASES).filter(([, to]) => to === canon).map(([a]) => a)]);
  const parts = [...forms].map((f) => f.split(/[\s-]+/).map(esc).join("[\\s-]?"));
  return new RegExp(`(?:^|[^a-z])(?:${parts.join("|")})(?![a-z])`, "i");
}
