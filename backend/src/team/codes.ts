/**
 * Two people can share one WATI login, so each member ends their messages with a code word of their own: "500 AED AT".
 * This finds whose it is.
 */
import type { Types } from "mongoose";
import { User } from "../models/User";

export interface Signer {
  _id: unknown;
  name: string;
  watiCodes: string[];
}

/** "A.T" and "at" are the same code */
export const codeKey = (s: string) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** messages end with these anyway: nobody can have one as a code */
const TAKEN = new Set("am pm ok okay no yes hi hello sir kg km cm mm aed usd pkr sar rs uae usa ksa gmc bmw vw vin oem led lh rh lt rt thx tx ty plz pls you".split(" "));
/** words too: in the middle of a line they only count with a capital ("what are you looking at" is no code) */
const WORDS = new Set("at is it me us so to as an in on or he we my by do go if of up be are was has had his her out off all and the for but not can any one two new old car now how who why see use buy get set may man day way too".split(" "));

/** what is wrong with this code, or "" */
export function codeProblem(code: string): string {
  const k = codeKey(code);
  if (!/\p{L}/u.test(k) || k.length < 2 || k.length > 12) return "a code word has 2 to 12 letters or numbers, at least one letter";
  return TAKEN.has(k) ? `"${code}" often ends a normal message: choose another code word` : "";
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The code at the end of a message, as far as it is one of `codes`, and the message without it. */
export function signature(text: string, codes: string[]): { code: string; rest: string } | null {
  const t = String(text ?? "").replace(/[^\p{L}\p{N}]+$/u, "");
  for (const code of codes) {
    const letters = [...codeKey(code)];
    if (!letters.length) continue;
    const m = new RegExp(`(?<![\\p{L}\\p{N}])${letters.map(esc).join("[ .&_-]?")}$`, "iu").exec(t);
    if (!m) continue;
    const written = m[0];
    const before = t.slice(0, m.index).replace(/[ \t]+$/, "");
    // on a line of its own, or after a dash or a full stop
    const apart = !before || /[^\p{L}\p{N}]$/u.test(before);
    const upper = (s: string) => s === s.toUpperCase() && s !== s.toLowerCase();
    // "A T" in capitals is a code, "that's a" isn't
    if (codeKey(written) !== written.toLowerCase() ? !upper(written) : !apart && WORDS.has(letters.join("")) && !upper(written[0]!)) continue;
    return { code, rest: before };
  }
  return null;
}

/** everybody of this business who has a code */
export const signersOf = (userId: Types.ObjectId): Promise<Signer[]> =>
  User.find({ $or: [{ _id: userId }, { ownerId: userId }], active: { $ne: false }, "watiCodes.0": { $exists: true } }).select("name watiCodes").lean<Signer[]>() as any;

/** who signed this message */
export function signedBy(text: string, people: Signer[]): { person: Signer; rest: string } | null {
  for (const person of people) {
    const s = signature(text, person.watiCodes);
    if (s) return { person, rest: s.rest };
  }
  return null;
}
