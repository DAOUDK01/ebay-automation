/** /api/leads (signed in) and /api/wati/webhook/:key (called by WATI). */
import { WORK_MODEL_IDS, workModel } from "../lib/models";
import { randomBytes } from "node:crypto";
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { customerFromLead, recordReply } from "../customers/link";
import { HttpError, parseBody } from "../middleware/error";
import { dedupe, isPartNumberLike } from "../master/partNumbers";
import { encrypt } from "../lib/crypto";
import { agentOf, checkToken, cleanToken, DEFAULT_DAYS, deliveryState, sentAt } from "./catchup";
import { AVAILABILITY, Lead, LEAD_STATUSES, LeadMessage, WatiSettings } from "./models";
import { noteReply } from "../team/wati";
import { analyzeLead, ingestMessage } from "./process";

const uid = (req: Request) => new Types.ObjectId(req.userId!);
const oid = (v: unknown) => {
  const s = String(v ?? "");
  if (!/^[0-9a-f]{24}$/i.test(s)) throw new HttpError(404, "Lead not found");
  return new Types.ObjectId(s);
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const newKey = () => randomBytes(24).toString("hex");

export function webhookUrl(key: string) {
  const base = env.publicApiUrl || `${env.frontendUrl.replace(/\/+$/, "")}/api`;
  return `${base}/wati/webhook/${key}`;
}

/** "https://live-mt-server.wati.io/10253005" -> "10253005" (the WATI account, for links to its chats) */
export const watiAccount = (endpoint: string) => /\/(\d{4,})\/?$/.exec(String(endpoint ?? "").trim())?.[1] ?? "";

export async function settingsFor(userId: Types.ObjectId) {
  return (
    (await WatiSettings.findOne({ userId })) ??
    (await WatiSettings.findOneAndUpdate({ userId }, { $setOnInsert: { userId, webhookKey: newKey() } }, { upsert: true, returnDocument: "after" }))!
  );
}

const publicSettings = (s: any) => ({
  webhookUrl: webhookUrl(s.webhookKey),
  watiAccount: watiAccount(s.endpoint),
  team: s.team ?? [],
  unavailableAssignee: s.unavailableAssignee ?? "",
  useClaude: s.useClaude !== false,
  aiModel: workModel(s.aiModel).model,
  autoAssign: !!s.autoAssign,
  /** WATI tells us about agents' replies too */
  lastReplyAt: s.lastReplyAt ?? null,
  lastWebhookAt: s.lastWebhookAt,
  lastError: s.lastError,
  /** "missed" / "quiet": WATI may have stopped sending us messages */
  delivery: deliveryState(s),
  catchUp: {
    on: !!s.catchUp?.tokenEnc,
    running: !!(s.catchUp?.running || s.catchUp?.requestedAt),
    checked: s.catchUp?.checked ?? 0,
    total: s.catchUp?.total ?? 0,
    found: s.catchUp?.found ?? 0,
    finishedAt: s.catchUp?.finishedAt ?? null,
    missedAt: s.catchUp?.missedAt ?? null,
    error: s.catchUp?.error ?? "",
  },
});

const publicLead = (l: any, account = "") => ({
  id: String(l._id),
  waId: l.waId,
  name: l.name,
  source: l.source,
  status: l.status,
  availability: l.availability,
  car: { make: l.car?.make ?? "", model: l.car?.model ?? "", year: l.car?.year ?? "", vin: l.car?.vin ?? "" },
  vehicle: l.vehicle,
  partDescription: l.partDescription,
  partNumbers: l.partNumbers,
  ai: { summary: l.ai?.summary ?? "", matches: l.ai?.matches ?? [], checkedAt: l.ai?.checkedAt ?? null, error: l.ai?.error ?? "" },
  analyzing: !!l.analyzeAfter,
  assignee: l.assignee,
  notes: l.notes,
  lastMessage: l.lastMessage,
  lastMessageAt: l.lastMessageAt,
  unread: l.unread,
  extractError: l.extractError,
  watiLink: account && l.conversationId ? `https://live.wati.io/${account}/teamInbox/${l.conversationId}` : "",
  createdAt: l.createdAt,
});

/** WATI posts every message event here. Always answers 200 quickly; only customer messages are used. */
export function watiWebhookRouter() {
  const r = Router();
  r.post("/:key", async (req, res) => {
    const st = await WatiSettings.findOne({ webhookKey: String(req.params.key ?? "") });
    if (!st) {
      res.status(404).json({ error: "Unknown webhook" });
      return;
    }
    res.json({ ok: true });
    const b: any = req.body ?? {};
    const event = String(b.eventType ?? b.event_type ?? "");
    if (!b.waId) return;
    const reply = /^sessionMessageSent(_v2)?$/.test(event);
    if (!reply && (event !== "message" || b.owner === true)) return;
    try {
      const at = sentAt(b);
      if (reply) {
        // an agent answered in WATI (not the bot): it counts as their contact
        const operator = agentOf(b);
        if (!operator) return;
        const text = String(b.text ?? "");
        const signer = await noteReply(st.userId, { waId: String(b.waId), operator, email: b.operatorEmail, text, type: String(b.type ?? "text"), conversationId: String(b.conversationId ?? ""), at });
        await recordReply(st.userId, { waId: String(b.waId), operator: signer || operator, text, at });
        await WatiSettings.updateOne({ _id: st._id }, { $set: { lastReplyAt: new Date() } });
        return;
      }
      await ingestMessage(st.userId, {
        waMessageId: String(b.id ?? b.whatsappMessageId ?? ""),
        waId: String(b.waId),
        name: String(b.senderName ?? ""),
        text: String(b.text ?? ""),
        type: String(b.type ?? "text"),
        conversationId: String(b.conversationId ?? ""),
        sourceUrl: String(b.sourceUrl ?? ""),
        at,
      });
      await WatiSettings.updateOne({ _id: st._id }, { $set: { lastWebhookAt: new Date(), lastError: "" } });
    } catch (e: any) {
      logger.warn(`WATI webhook for user ${st.userId} failed: ${e?.message ?? e}`);
      await WatiSettings.updateOne({ _id: st._id }, { $set: { lastWebhookAt: new Date(), lastError: String(e?.message ?? e).slice(0, 300) } });
    }
  });
  return r;
}

export function leadsRouter() {
  const r = Router();

  // ------------------------------------------------------------ settings
  r.get("/settings", async (req, res) => {
    const settings = publicSettings(await settingsFor(uid(req)));
    // the webhook address is a secret: whoever has it can post messages as WATI
    if (!req.member!.admin) Object.assign(settings, { webhookUrl: "", lastError: "", catchUp: { ...settings.catchUp, error: "" } });
    res.json({ settings });
  });

  r.put("/settings", async (req, res) => {
    const body = parseBody(
      z.object({
        /** WATI account number, for links to its chats */
        watiAccount: z.string().trim().regex(/^\d{0,12}$/, "must be the number in your WATI address").optional(),
        team: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
        unavailableAssignee: z.string().trim().max(60).optional(),
        useClaude: z.boolean().optional(),
        aiModel: z.enum(WORK_MODEL_IDS).optional(),
        autoAssign: z.boolean().optional(),
      }),
      req.body,
    );
    const st = await settingsFor(uid(req));
    if (body.watiAccount !== undefined) st.endpoint = body.watiAccount ? `https://live-mt-server.wati.io/${body.watiAccount}` : "";
    if (body.team) st.team = [...new Set(body.team)];
    if (body.unavailableAssignee !== undefined) st.unavailableAssignee = body.unavailableAssignee;
    if (body.useClaude !== undefined) st.useClaude = body.useClaude;
    if (body.aiModel) st.aiModel = body.aiModel;
    if (body.autoAssign !== undefined) st.autoAssign = body.autoAssign;
    st.tokenEnc = ""; // replies aren't sent from here any more: no WATI token is kept
    await st.save();
    res.json({ settings: publicSettings(st) });
  });

  /** new webhook address (the old one stops working) */
  r.post("/settings/new-webhook", async (req, res) => {
    const st = await settingsFor(uid(req));
    st.webhookKey = newKey();
    await st.save();
    res.json({ settings: publicSettings(st) });
  });

  /** the WATI API token for the catch-up ("" removes it). Checked with WATI first; never sent back. */
  r.put("/settings/catch-up", async (req, res) => {
    const { token } = parseBody(z.object({ token: z.string().max(4000) }), req.body);
    const st = await settingsFor(uid(req));
    const clean = cleanToken(token);
    if (clean) {
      if (!/^[\x21-\x7e]+$/.test(clean)) throw new HttpError(400, "That doesn't look like a WATI token: copy it again");
      if (!watiAccount(st.endpoint)) throw new HttpError(400, "Save your WATI account number first");
      await checkToken(st.endpoint, clean).catch((e) => {
        throw new HttpError(400, e.message);
      });
    }
    const saved = await WatiSettings.findOneAndUpdate(
      { _id: st._id },
      { $set: { "catchUp.tokenEnc": clean ? encrypt(clean) : "", "catchUp.requestedAt": clean ? new Date() : null, "catchUp.days": DEFAULT_DAYS, "catchUp.error": "" } },
      { returnDocument: "after" },
    );
    res.json({ settings: publicSettings(saved) });
  });

  r.post("/settings/catch-up", async (req, res) => {
    const { days } = parseBody(z.object({ days: z.number().int().min(1).max(60).default(DEFAULT_DAYS) }), req.body);
    const st = await settingsFor(uid(req));
    if (!st.catchUp?.tokenEnc) throw new HttpError(400, "Save a WATI API token first");
    const saved = await WatiSettings.findOneAndUpdate({ _id: st._id }, { $set: { "catchUp.requestedAt": new Date(), "catchUp.days": days } }, { returnDocument: "after" });
    res.json({ settings: publicSettings(saved) });
  });

  // ------------------------------------------------------------ leads
  r.get("/", async (req, res) => {
    const filter: Record<string, any> = { userId: uid(req) };
    const status = String(req.query.status ?? "");
    if (status === "open") filter.status = { $nin: ["won", "lost"] };
    else if ((LEAD_STATUSES as readonly string[]).includes(status)) filter.status = status;
    const availability = String(req.query.availability ?? "");
    if ((AVAILABILITY as readonly string[]).includes(availability)) filter.availability = availability;
    if (req.query.assignee !== undefined && req.query.assignee !== "") filter.assignee = req.query.assignee === "-" ? "" : String(req.query.assignee);
    const q = String(req.query.q ?? "").trim();
    if (q) {
      const rx = { $regex: esc(q), $options: "i" };
      filter.$or = [{ name: rx }, { waId: rx }, { partNumbers: rx }, { partDescription: rx }, { lastMessage: rx }, { vehicle: rx }, { "car.vin": rx }];
    }
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const [leads, total, counts, st] = await Promise.all([
      Lead.find(filter).sort({ lastMessageAt: -1 }).skip((page - 1) * 50).limit(50).lean(),
      Lead.countDocuments(filter),
      Lead.aggregate([{ $match: { userId: uid(req), status: { $nin: ["won", "lost"] } } }, { $group: { _id: "$availability", n: { $sum: 1 } } }]),
      settingsFor(uid(req)),
    ]);
    const account = watiAccount(st.endpoint);
    res.json({ leads: leads.map((l) => publicLead(l, account)), total, page, pageSize: 50, open: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
  });

  /** a lead entered by hand (phone call, walk-in, another chat app) - analysed the same way, right away */
  r.post("/", async (req, res) => {
    const body = parseBody(
      z.object({ name: z.string().trim().max(100).optional(), phone: z.string().trim().max(30).optional(), text: z.string().trim().min(1).max(4000) }),
      req.body,
    );
    const lead = (await ingestMessage(uid(req), { waId: (body.phone ?? "").replace(/[^\d]/g, ""), name: body.name, text: body.text, source: "manual" }))!;
    lead.analyzeAfter = null;
    await analyzeLead(lead);
    res.status(201).json({ lead: publicLead(lead) });
  });

  const leadOf = async (req: Request) => {
    const lead = await Lead.findOne({ _id: oid(req.params.leadId), userId: uid(req) });
    if (!lead) throw new HttpError(404, "Lead not found");
    return lead;
  };

  r.get("/:leadId", async (req, res) => {
    const lead = await leadOf(req);
    if (lead.unread) await Lead.updateOne({ _id: lead._id }, { $set: { unread: 0 } });
    const [messages, st] = await Promise.all([LeadMessage.find({ leadId: lead._id, direction: "in" }).sort({ at: 1 }).limit(100).lean(), settingsFor(uid(req))]);
    res.json({
      lead: publicLead(lead, watiAccount(st.endpoint)),
      messages: messages.map((m) => ({ id: String(m._id), type: m.type, text: m.text, at: m.at })),
    });
  });

  r.patch("/:leadId", async (req, res) => {
    const lead = await leadOf(req);
    const body = parseBody(
      z.object({
        status: z.enum(LEAD_STATUSES).optional(),
        assignee: z.string().trim().max(60).optional(),
        notes: z.string().max(4000).optional(),
        name: z.string().trim().max(100).optional(),
        make: z.string().trim().max(60).optional(),
        model: z.string().trim().max(60).optional(),
        year: z.string().trim().regex(/^((19|20)\d\d)?$/, "must be a 4-digit year").optional(),
        vin: z.string().trim().max(17).optional(),
        partDescription: z.string().trim().max(500).optional(),
        partNumbers: z.array(z.string().trim().max(60)).max(10).optional(),
      }),
      req.body,
    );
    const { status, assignee, notes, name, ...request } = body;
    lead.set(Object.fromEntries(Object.entries({ status, assignee, notes, name }).filter(([, v]) => v !== undefined)));
    const edited = new Set<string>((lead.get("edited") as string[]) ?? []);
    let recheck = false;
    for (const [k, v] of Object.entries(request)) {
      if (v === undefined) continue;
      if (k === "partNumbers") lead.partNumbers = dedupe((v as string[]).filter(isPartNumberLike));
      else if (k === "partDescription") lead.partDescription = v as string;
      else lead.set(`car.${k}`, k === "vin" ? String(v).toUpperCase() : v);
      edited.add(k);
      recheck = true;
    }
    lead.set("edited", [...edited]);
    if (recheck) {
      // the team's words: new search terms come from the description they typed
      if (request.partDescription !== undefined) lead.searchTerms = [];
      await analyzeLead(lead, { reextract: false });
    } else await lead.save();
    // an agent, a quote, a win or a loss: the customer behind it shows in the team's progress (Customers)
    if (assignee !== undefined || status !== undefined) {
      await customerFromLead(lead.toObject(), { createdBy: lead.assignee, create: !!lead.assignee || ["quoted", "won"].includes(lead.status), statusChanged: status !== undefined });
    }
    res.json({ lead: publicLead(lead, watiAccount((await settingsFor(uid(req))).endpoint)) });
  });

  /** read the messages and check the inventory again (stock changed, a vendor sheet was imported) */
  r.post("/:leadId/recheck", async (req, res) => {
    const lead = await analyzeLead(await leadOf(req));
    res.json({ lead: publicLead(lead, watiAccount((await settingsFor(uid(req))).endpoint)) });
  });

  r.delete("/:leadId", async (req, res) => {
    const lead = await leadOf(req);
    await LeadMessage.deleteMany({ leadId: lead._id });
    await lead.deleteOne();
    res.json({ ok: true });
  });

  return r;
}
