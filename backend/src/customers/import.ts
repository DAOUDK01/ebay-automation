/**
 * Leads exported from Zoho CRM (CSV or Excel). One customer per phone number: new ones are added, known ones only
 * get the details they lack. What they wrote is kept, and read by the AI afterwards when asked for.
 */
import type { Types } from "mongoose";
import { extractRequest } from "../leads/extract";
import { WatiSettings } from "../leads/models";
import { HttpError } from "../middleware/error";
import { headerKey, readTables } from "../master/sheets";
import { decodeVin } from "../master/vin";
import { categoryOf, countryOf, httpsIn, isName, languageOf, ownWords, sameName, sideOf } from "./fill";
import { phoneKey } from "./link";
import { Customer, isFinal, settle, type Stage } from "./models";

/** our field <- Zoho's column (its label or API name) */
const COLUMNS = {
  lastName: ["last name"], firstName: ["first name"], fullName: ["full name", "lead name", "name"], company: ["company"], email: ["email"],
  phone: ["phone"], mobile: ["mobile"], whatsapp: ["whatsapp id"], city: ["city", "address city"], country: ["country", "country region", "address country region"],
  street: ["street", "street address", "address street address"], source: ["lead source"], status: ["lead status"], owner: ["lead owner", "owner"],
  make: ["car make"], model: ["car model"], year: ["car year"], vin: ["vin"], part: ["part requested"], category: ["part category"], side: ["part side"],
  priority: ["lead priority"], stock: ["stock match"], stockNote: ["stock match details"], price: ["quoted price aed"], language: ["chat language"],
  ad: ["ad source"], first: ["first message"], last: ["last message"], count: ["message count"], chat: ["wati conversation link"],
  inboundAt: ["last customer msg time"], messageAt: ["last message time"], created: ["created time"], description: ["description"],
} as const;
type Col = keyof typeof COLUMNS;

const STATUS: Record<string, Stage> = {
  "not contacted": "new", "attempted to contact": "contacted", contacted: "contacted", "contact in future": "contacted", "pre qualified": "interested",
  "no stock sourcing": "sourcing", quoted: "quoted", sold: "customer", "lost lead": "lost", "junk lead": "lost", "not qualified": "lost",
};
const CATEGORY: Record<string, string> = { "engine gearbox differential": "powertrain", "body parts": "body", suspension: "suspension", electricals: "electrical", other: "other" };
const STOCK: Record<string, string> = { "in stock": "in_stock", "possible match": "possible", "not in stock": "not_found" };
const CAR = ["make", "model", "year", "vin"] as const;

function sourceOf(zoho: string) {
  const s = zoho.toLowerCase();
  if (/whatsapp|wati|chat/.test(s)) return "whatsapp";
  if (/facebook|twitter|advert/.test(s)) return "social";
  if (/online|web/.test(s)) return "website";
  if (/referral|partner/.test(s)) return "referral";
  return /call/.test(s) ? "phone" : "other";
}

/** Zoho exports times as "2026-12-19 00:09:52" or ISO; without a zone they are UAE times */
function time(v: string): Date | null {
  const s = v.trim().replace(/^(\d{4}-\d\d-\d\d) (\d)/, "$1T$2");
  if (!/^\d{4}-\d\d-\d\d/.test(s)) return null;
  const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(s.slice(10)) ? s : s.length === 10 ? `${s}T12:00:00+04:00` : `${s}+04:00`);
  return Number.isNaN(+d) || +d > Date.now() + 24 * 3600_000 ? null : d;
}

/** "19 Dec 2026 00:11: 2011 Mustang" per line -> their own words, each line once */
const ownLines = (v: string) => [
  ...new Set(
    ownWords(v.replace(/^\s*\d{1,2} \w{3} \d{4} \d\d:\d\d:\s*/gm, ""))
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /[\p{L}\d]/u.test(l)),
  ),
];

export interface ImportResult {
  rows: number;
  added: number;
  updated: number;
  skipped: { row: number; reason: string }[];
  skippedCount: number;
  /** customers whose messages the AI could read for missing car and part details */
  readable: number;
  /** people who answered customers but aren't in the team */
  unknownAgents: { name: string; n: number }[];
}

export async function importZoho(userId: Types.ObjectId, name: string, buf: Buffer, opts: { apply: boolean; ai: boolean; createdBy: string }): Promise<ImportResult> {
  const table = (await readTables(name, buf)).map((t) => t.rows).find((r) => r.length > 1);
  if (!table) throw new HttpError(400, "This file has no rows");
  const headers = table[0].map((h) => headerKey(h.replace(/_/g, " ")));
  const at = Object.fromEntries((Object.keys(COLUMNS) as Col[]).map((k) => [k, headers.findIndex((h) => (COLUMNS[k] as readonly string[]).includes(h))])) as Record<Col, number>;
  if (at.phone < 0 && at.mobile < 0 && at.whatsapp < 0) throw new HttpError(400, "No phone column found. In Zoho, export the Leads module with the fields Mobile or WhatsApp ID");
  if (at.lastName < 0 && at.fullName < 0 && at.status < 0) throw new HttpError(400, "This doesn't look like a Zoho leads export");
  const rows = table.slice(1).filter((r) => r.some(Boolean));
  if (rows.length > 20_000) throw new HttpError(400, "Import at most 20,000 leads at a time");

  const team = (await WatiSettings.findOne({ userId }).select("team").lean())?.team ?? [];
  const saved = await Customer.find({ userId, phoneKey: { $gt: "" } }).select("-activities");
  const known = new Map<string, any>(saved.map((c) => [c.phoneKey, c]));
  const fresh = new Set<string>();
  const touched = new Set<string>();
  const skipped: ImportResult["skipped"] = [];
  const unknown = new Map<string, number>();
  const now = new Date();

  for (const [i, row] of rows.entries()) {
    const get = (k: Col) => (at[k] < 0 ? "" : (row[at[k]] ?? "").trim());
    const raw = get("whatsapp") || get("mobile") || get("phone");
    const key = phoneKey(raw);
    const problem = /@noemail\.invalid$/i.test(get("email"))
      ? "Zoho's own sample lead"
      : /\de\+?\d/i.test(raw)
        ? `phone number shortened by Excel (${raw}): use the original CSV`
        : key.length < 8 || key.length > 15
          ? raw ? `not a phone number: ${raw.slice(0, 30)}` : "no phone number"
          : "";
    if (problem) {
      skipped.push({ row: i + 2, reason: problem });
      continue;
    }

    const created = time(get("created")) ?? now;
    const isNew = !known.has(key);
    if (isNew) {
      known.set(key, new Customer({ userId, phone: `+${key}`, phoneKey: key, createdBy: opts.createdBy, source: sourceOf(get("source")), createdAt: created, stageAt: created }));
      fresh.add(key);
    }
    const c = known.get(key);
    touched.add(key);
    /** only what isn't known yet */
    const put = (field: string, value: string | Date | number | null, max = 500) => {
      if (value && !c[field]) c[field] = typeof value === "string" ? value.slice(0, max) : value;
    };
    const person = get("fullName") || [get("firstName"), get("lastName")].filter(Boolean).join(" ");
    if (person && (!c.name || (!isName(c.name) && isName(person)))) c.name = person.slice(0, 120);
    put("company", get("company"), 160);
    put("email", get("email"), 120);
    put("city", get("city"), 80);
    put("address", get("street"));
    put("country", get("country") || countryOf(key), 60);
    put("notes", get("description"), 4000);

    const said = ownLines(get("part"));
    const part = said.join("\n");
    put("lookingFor", part, 1000);
    put("importedText", [...new Set([...said, ...ownLines(get("first"))])].join("\n"), 4000);
    put("firstMessage", get("first"), 1000);
    put("language", languageOf(part) || (ownWords(get("first")) ? get("language") : ""), 40);
    put("adSource", httpsIn(get("ad")));
    put("chatLink", get("chat").startsWith("https://live.wati.io/") ? get("chat") : "");
    // Zoho sorted the ad's ready-made text under a part too: only use its groups when they wrote something
    if (part) {
      put("partCategory", CATEGORY[headerKey(get("category"))] || categoryOf(part));
      put("partSide", sideOf(part) || (get("side") === "Both" ? "left & right" : get("side").toLowerCase()));
    }
    put("availability", STOCK[headerKey(get("stock"))] ?? "");
    put("stockNote", get("stockNote"));
    put("dealValue", Number(get("price").replace(/[^\d.]/g, "")) || 0);
    const n = Math.round(Number(get("count")));
    if (n > c.messages) c.messages = Math.min(n, 100_000);

    const car: Record<(typeof CAR)[number], string> = {
      make: get("make").slice(0, 60), model: get("model").slice(0, 60), year: /^(19|20)\d\d/.exec(get("year"))?.[0] ?? "",
      vin: /^[A-HJ-NPR-Z0-9]{17}$/i.test(get("vin")) ? get("vin").toUpperCase() : "",
    };
    if ((car.make || car.model || car.vin) && !c.vehicles.length) c.vehicles.push(car);
    else if (c.vehicles.length === 1) {
      const v = c.vehicles[0];
      if (CAR.every((k) => !v[k] || !car[k] || v[k].toLowerCase() === car[k].toLowerCase())) for (const k of CAR) if (!v[k] && car[k]) v[k] = car[k];
    }

    // who spoke last: "Agent (Taha CS): ..." is one of us
    const last = get("last");
    const speaker = /^Agent \(([^)]{1,60})\)/.exec(last)?.[1].replace(/\s+/g, " ").trim() ?? "";
    const human = /\bbot\b/i.test(speaker) ? "" : speaker;
    if (!speaker) put("lastMessage", last.replace(/^Customer:\s*/, ""));
    const inbound = time(get("inboundAt"));
    const messageAt = time(get("messageAt"));
    if (inbound && (!c.lastInboundAt || inbound > c.lastInboundAt)) c.lastInboundAt = inbound;
    const stage = STATUS[headerKey(get("status"))];
    if (human) put("lastContactAt", messageAt);
    else if (stage && !["new", "lost"].includes(stage)) put("lastContactAt", inbound ?? messageAt);
    if (stage && stage !== "new" && c.stage === "new") {
      c.stage = stage;
      c.stageAt = messageAt ?? created;
      if (stage === "lost") c.lostReason = get("status").slice(0, 300);
    }
    const agent = team.find((t) => sameName(t, human) || sameName(t, get("owner")));
    if (agent) put("assignee", agent);
    else if (human) unknown.set(human, (unknown.get(human) ?? 0) + 1);
    settle(c);
    if (isNew && !c.messages && /^(hot|warm|cold)$/i.test(get("priority"))) c.interest = get("priority").toLowerCase();
  }

  let readable = 0;
  for (const key of touched) {
    const c = known.get(key);
    if (!c.importedText || isFinal(c.stage) || !["part", "make", "model", "year", "city"].some((d) => c.missing.includes(d))) continue;
    readable++;
    if (opts.ai) c.enrichAfter = now;
  }
  if (opts.apply) {
    const add = [...fresh].map((k) => known.get(k));
    for (let i = 0; i < add.length; i += 500) await Customer.insertMany(add.slice(i, i + 500), { ordered: false });
    const change = [...touched].filter((k) => !fresh.has(k)).map((k) => known.get(k));
    for (let i = 0; i < change.length; i += 10) await Promise.all(change.slice(i, i + 10).map((c) => c.save()));
  }
  return {
    rows: rows.length, added: fresh.size, updated: touched.size - fresh.size, skipped: skipped.slice(0, 20), skippedCount: skipped.length, readable,
    unknownAgents: [...unknown].map(([agent, n]) => ({ name: agent, n })).sort((a, b) => b.n - a.n).slice(0, 20),
  };
}

/** Imported customers waiting for the AI: read their messages once and fill in what is missing. */
export async function enrichImported(max = 15) {
  for (let i = 0; i < max; i++) {
    const now = new Date();
    const c: any = await Customer.findOneAndUpdate(
      { enrichAfter: { $ne: null, $lte: now } },
      { $set: { enrichAfter: new Date(+now + 10 * 60_000) } }, // claimed: tried again in 10 min if this run dies
      { returnDocument: "after", sort: { enrichAfter: 1 } },
    );
    if (!c) return;
    const st = await WatiSettings.findOne({ userId: c.userId }).select("useClaude").lean();
    const x = await extractRequest(c.userId, c.importedText, st?.useClaude !== false);
    if (/budget/i.test(x.note)) {
      c.enrichAfter = new Date(+now + 12 * 3600_000); // goes on when the month's budget allows
      await c.save();
      continue;
    }
    if (!c.vehicles.length && (x.make || x.model || x.vin)) c.vehicles.push({});
    const v = c.vehicles.at(-1);
    if (v) {
      for (const k of CAR) if (!v[k] && x[k]) v[k] = x[k];
      if (v.vin && (!v.make || !v.model || !v.year)) {
        const d = await decodeVin(v.vin).catch(() => null);
        v.make ||= d?.make ?? "";
        v.model ||= d?.model ?? "";
        v.year ||= d?.year ? String(d.year) : "";
      }
    }
    // the part in a few words instead of the raw chat, unless somebody rewrote it meanwhile
    const raw = !!c.lookingFor && c.importedText.startsWith(c.lookingFor);
    const part = [x.partDescription, x.partNumbers.join(", ")].filter(Boolean).join(" - ").slice(0, 1000);
    if (part && (raw || !c.lookingFor)) {
      c.lookingFor = part;
      if (x.partDescription) {
        c.partCategory = categoryOf(x.partDescription);
        c.partSide = sideOf(x.partDescription) || c.partSide;
      }
    } else if (raw && !x.note && x.costUsd) c.lookingFor = ""; // the AI read it: they wrote, but never named a part
    c.city ||= x.city;
    c.partCondition ||= x.condition;
    c.enrichAfter = null;
    await c.save();
  }
}
