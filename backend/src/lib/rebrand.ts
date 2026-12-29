/**
 * MotorSupply Co's name was once the default A+ branding of every store, so other stores' descriptions
 * were made with it. Swaps only that name and tagline; the seller's own notes and everything else stay.
 */
import { cleanText, esc, isAplus, splitNotes, wordmark } from "./description";

/** the store that branding belongs to */
export const MOTORSUPPLY = { brandName: "MotorSupply Co", brandHighlight: "Supply", tagline: "Driving auto parts to you" };
export const isMotorSupply = (s: { ebayUserId?: string; name?: string }) => /motor[\W_]*supply/i.test(`${s.ebayUserId ?? ""} ${s.name ?? ""}`);

const MARK = /Motor<span style="color:(#[0-9a-f]{6})">Supply<\/span> Co/gi;
const NAME = /MotorSupply Co\b/g;
/** both tagline blocks: the banner's (with its line in front) and the footer's */
const TAGLINE = /<div style="margin-top:(?:10|8)px;[^"]*">(?:<span style="[^"]*"><\/span>)?Driving auto parts to you<\/div>/g;

/** Mongo filter for a description that may carry it */
export const MOTORSUPPLY_HTML = /MotorSupply Co|>Supply<\/span> Co/;

export function rebrand(html: string, brand: { brandName: string; brandHighlight: string; tagline: string }): string {
  if (!isAplus(html)) return html;
  const name = cleanText(brand.brandName);
  if (!name || name === MOTORSUPPLY.brandName) return html;
  const [before, notes, after] = splitNotes(html);
  const fix = (part: string) =>
    part
      // the inside of our wordmark: the outer span with its size and colour stays
      .replace(MARK, (_m, accent: string) => wordmark(name, brand.brandHighlight, accent).replace(/^<span[^>]*>|<\/span>$/g, ""))
      .replace(TAGLINE, (block) => (brand.tagline.trim() ? block.replace(MOTORSUPPLY.tagline, () => esc(cleanText(brand.tagline))) : ""))
      .replace(NAME, () => esc(name));
  return fix(before) + notes + fix(after);
}
