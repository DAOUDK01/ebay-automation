/**
 * Side and position of a part: front / rear, left / right, upper / lower, inner / outer.
 * Read from listing titles, eBay's "Placement on Vehicle", vendor rows and what the customer asked for
 * (English and Gulf Arabic). A left headlight is not a right one: a conflict means it's not the part.
 *
 * Left = driver side, right = passenger side (left-hand-drive cars, as in the US and the GCC).
 */

export type Pos = "front" | "rear" | "left" | "right" | "upper" | "lower" | "inner" | "outer";
const AXES: [Pos, Pos][] = [["front", "rear"], ["left", "right"], ["upper", "lower"], ["inner", "outer"]];

// \b doesn't work next to Arabic letters: "not a letter" on each side instead
const W = (body: string) => new RegExp(`(?:^|[^a-z0-9\\u0600-\\u06ff])(?:${body})(?![a-z0-9\\u0600-\\u06ff])`, "i");

const RX: Record<Pos, RegExp> = {
  left: W("left|lh|l/h|drivers?|driver'?s|يسار|يسار[يى]|اليسار|يسرى|اليسرى|شمال|الشمال"),
  right: W("right|rh|r/h|passengers?|passenger'?s|يمين|اليمين|يمنى|اليمنى"),
  front: W("front|frt|fr|forward|أمامي|امامي|الأمامي|الامامي|قدام|قدامي|القدام"),
  rear: W("rear|rr|back|خلفي|الخلفي|ورا|وراني|الورا"),
  upper: W("upper|top|علوي"),
  lower: W("lower|bottom|سفلي"),
  inner: W("inner|inside|inboard|داخلي"),
  outer: W("outer|outside|outboard|خارجي"),
};

/** both sides: "left and right", "LH & RH", "L+R", "pair", "both sides", "set of 2" */
const BOTH_SIDES = W("(?:left|lh|l)\\s*(?:&|and|\\+|/|,)\\s*(?:right|rh|r)|(?:right|rh|r)\\s*(?:&|and|\\+|/|,)\\s*(?:left|lh|l)|pair|both\\s+sides|set\\s+of\\s+(?:2|two)|x\\s*2|2\\s*pcs|زوج|الجهتين");
/** front and rear: "front & rear", "4 wheel" */
const BOTH_ENDS = W("front\\s*(?:&|and|\\+|/)\\s*rear|rear\\s*(?:&|and|\\+|/)\\s*front");

/** phrases whose position words aren't the part's position */
const NOT_POSITION = /rear[\s-]?view|back[\s-]?up|rear[\s-]?wheel[\s-]?drive|front[\s-]?wheel[\s-]?drive|outside\s+mirror|inside\s+mirror|outside\s+door\s+handle|inside\s+door\s+handle|left\s+hand\s+drive|right\s+hand\s+drive|\blhd\b|\brhd\b|top\s+quality|top\s+rated|back\s+order/gi;

export function positionsOf(text: string): Set<Pos> {
  const t = String(text ?? "").replace(NOT_POSITION, " ");
  const out = new Set<Pos>();
  for (const [p, rx] of Object.entries(RX) as [Pos, RegExp][]) if (rx.test(t)) out.add(p);
  if (BOTH_SIDES.test(t)) {
    out.add("left");
    out.add("right");
  }
  if (BOTH_ENDS.test(t)) {
    out.add("front");
    out.add("rear");
  }
  return out;
}

/** "front left" for display ("" when nothing is known) */
export function positionLabel(p: Set<Pos>): string {
  const order: Pos[] = ["front", "rear", "upper", "lower", "inner", "outer", "left", "right"];
  const list = order.filter((x) => p.has(x));
  if (p.has("left") && p.has("right")) return [...list.filter((x) => x !== "left" && x !== "right"), "left & right"].join(" ");
  return list.join(" ");
}

/**
 * What the customer asked for against what the part is: "wants left, this is right".
 * Only a clear conflict counts: one side asked, only the other side on the part.
 */
export function positionConflict(want: Set<Pos>, have: Set<Pos>): string {
  const out: string[] = [];
  for (const [a, b] of AXES) {
    for (const [w, o] of [[a, b], [b, a]] as [Pos, Pos][]) {
      if (want.has(w) && !want.has(o) && have.has(o) && !have.has(w)) out.push(`asked for ${w}, this is ${o}`);
    }
  }
  return out.join("; ");
}

/** the words that only say where the part goes, taken out of a keyword search (matched as a position instead) */
export const POSITION_WORDS = new RegExp(
  `(?:^|\\s)(?:${[
    "left", "right", "lh", "rh", "l/h", "r/h", "driver", "drivers", "driver's", "passenger", "passengers", "passenger's",
    "front", "rear", "upper", "lower", "inner", "outer", "side",
    "يسار", "يمين", "اليسار", "اليمين", "يسرى", "يمنى", "اليسرى", "اليمنى", "شمال", "الشمال", "أمامي", "امامي", "الأمامي", "الامامي",
    "قدام", "قدامي", "خلفي", "الخلفي", "ورا", "وراني",
  ].map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})(?=\\s|$)`,
  "gi",
);
