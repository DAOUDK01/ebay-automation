/**
 * Corrects a listing that is already live with wording that contradicts its condition / origin
 * (a new aftermarket part pushed as "... OEM Used"). Pure functions, no Claude: only the wrong
 * words change, so prices, specifics and the rest of the description stay exactly as they are.
 */
import { esc, isAplus, originalNotes } from "./description";
import type { EbayItem, ListingChanges } from "./ebay/types";
import { adaptLiteral, CONDITION_LABEL, classifyPart, looksLikePartNumber, partRibbon, titleHasPartNumber, type PartKind } from "./partKind";

const MAX_TITLE = 80;
const LEADING_YEARS = /^((?:19|20)\d{2}(?:-(?:19|20)?\d{2})?|\d{2}-\d{2})\s+/;
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A title that calls a part Used when it isn't, or OEM / Genuine when it may not say so. */
export function titleMisdescribes(title: string, k: Pick<PartKind, "condition" | "oemWording">): boolean {
  if (k.condition === "used" || k.condition === "for_parts") return false;
  return /\bused\b/i.test(title) || (!k.oemWording && /\b(oem|genuine)\b/i.test(title));
}

/**
 * The live title with the wrong words fixed, the part's own number and its maker's name put back.
 * `originalTitle` is the seller's title from before the wrong change. null = can't fit in 80 characters.
 */
export function correctTitle(title: string, originalTitle: string, k: PartKind): string | null {
  const base = adaptLiteral(title, k).replace(/\s+/g, " ").trim();
  const words = base.split(" ");
  const versions: string[] = [];
  const pn = k.partNumber;
  if (!pn || titleHasPartNumber(base, pn)) {
    versions.push(base);
  } else {
    const at = words.map(looksLikePartNumber).lastIndexOf(true);
    const replaced = at >= 0 ? words.map((w, i) => (i === at ? pn : w)).join(" ") : "";
    const end = at >= 0 ? at + 1 : words.length - 1; // no number in the title: just before the condition word
    const added = [...words.slice(0, end), pn, ...words.slice(end)].join(" ");
    // a number the seller's own title had stays next to it; one an earlier change swapped in is replaced
    if (replaced && !titleHasPartNumber(originalTitle, words[at])) versions.push(replaced);
    else versions.push(added, ...(replaced ? [replaced] : []));
  }
  const brand = k.origin === "aftermarket" ? k.brand : "";
  const withBrand = (t: string) => {
    if (!brand || squash(t).includes(squash(brand))) return t;
    const years = LEADING_YEARS.exec(t)?.[0] ?? "";
    return `${years}${brand} ${t.slice(years.length)}`;
  };
  return [...versions.map(withBrand), ...versions].find((t) => t.length <= MAX_TITLE) ?? null;
}

/** A sentence that repeats the store's title format to buyers ("the title says OEM Used ..."). */
const formatLeak = (sentence: string) =>
  (/\bOEM Used\b/i.test(sentence) && /\b(title|fixed text|store format)\b/i.test(sentence)) ||
  /\bbefore publishing\b|\bshould be reviewed\b/i.test(sentence);

/** Fixes our own A+ description in place: photo badge, the old title (image alt text) and leaked format notes. */
export function correctDescription(html: string, oldTitle: string, newTitle: string, k: PartKind): string {
  if (!isAplus(html)) return html;
  let out = html;
  if (oldTitle && newTitle !== oldTitle) out = out.split(esc(oldTitle)).join(esc(newTitle));
  if (!k.oemWording) out = out.replace(/>\s*Genuine OEM\s*</g, `>${esc(partRibbon(k))}<`);
  return out.replace(/>([^<>]+)</g, (whole, text: string) => {
    const sentences = text.split(/(?<=[.!?])\s+/);
    const kept = sentences.filter((s) => !formatLeak(s));
    if (kept.length === sentences.length) return whole;
    const condition = CONDITION_LABEL[k.condition];
    if (!kept.some((s) => new RegExp(`\\b${condition}\\b`, "i").test(s))) kept.unshift(`The listing condition is ${condition}.`);
    return `>${kept.join(" ")}<`;
  });
}

/** What to change on one live listing. `changes` only ever holds a title and/or a description. */
export function buildCorrection(item: EbayItem, originalTitle: string): { kind: PartKind; changes: ListingChanges; notes: string[] } {
  // the seller's own title tells which number and maker are the part's; the wrong title may have dropped both
  const kind = classifyPart({ ...item, title: originalTitle || item.title });
  const changes: ListingChanges = {};
  const notes: string[] = [];
  if (kind.condition === "used" || kind.condition === "for_parts") {
    return { kind, changes, notes: [`correction: eBay's condition is ${CONDITION_LABEL[kind.condition]} - nothing to fix`] };
  }
  let title = item.title;
  if (titleMisdescribes(item.title, kind)) {
    const fixed = correctTitle(item.title, originalTitle, kind);
    if (fixed) {
      title = fixed;
      changes.title = fixed;
      notes.push("title: condition / OEM wording corrected");
      if (kind.origin === "aftermarket" && kind.brand && !squash(fixed).includes(squash(kind.brand))) {
        notes.push(`check by hand: no room in the title for the maker's name ${kind.brand}`);
      }
    } else {
      notes.push("title: the correction doesn't fit in 80 characters - edit it by hand");
    }
  }
  const html = item.descriptionHtml ?? "";
  const description = correctDescription(html, item.title, title, kind);
  if (description !== html) {
    changes.description = description;
    notes.push("description: badge, title text and internal format notes corrected");
  }
  if (!kind.oemWording && /\bgenuine oem\b/i.test(originalNotes(html))) {
    notes.push('check by hand: your own "Seller notes" text says "Genuine OEM"');
  }
  return { kind, changes, notes };
}
