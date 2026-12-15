/** /api/leads (signed in) and /api/wati/webhook/:key (called by WATI). */
import { randomBytes } from "node:crypto";
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { env } from "../config/env";
import { encrypt } from "../lib/crypto";
import { logger } from "../lib/logger";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { dedupe, isPartNumberLike } from "../master/partNumbers";
import { AVAILABILITY, Lead, LEAD_STATUSES, LeadMessage, WatiSettings } from "./models";
import { checkLead, ingestMessage, suggestedReply } from "./process";
import { cleanEndpoint, sendSessionMessage, WatiError } from "./wati";

const uid = (req: Request) => new Types.ObjectId(req.userId!);
const oid = (v: unknown) => {
  const s = String(v ?? "");
  if (!/^[0-9a-f]{24}$/i.test(s)) throw new HttpError(404, "Lead not found");
  return new Types.ObjectId(s);
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const newKey = () => randomBytes(24).toString("hex");
const DAY = 24 * 3600_000;

export function webhookUrl(key: string) {
  const base = env.publicApiUrl || `${env.frontendUrl.replace(/\/+$/, "")}/api`;
  return `${base}/wati/webhook/${key}`;
}

async function settingsFor(userId: Types.ObjectId) {
  return (
    (await WatiSettings.findOne({ userId })) ??
    (await WatiSettings.findOneAndUpdate({ userId }, { $setOnInsert: { userId, webhookKey: newKey() } }, { upsert: true, returnDocument: "after" }))!
  );
}

const publicSettings = (s: any) => ({
  connected: !!(s.endpoint && s.tokenEnc),
  endpoint: s.endpoint,
  hasToken: !!s.tokenEnc,
  webhookUrl: webhookUrl(s.webhookKey),
  team: s.team ?? [],
  unavailableAssignee: s.unavailableAssignee ?? "",
  useClaude: s.useClaude !== false,
  lastWebhookAt: s.lastWebhookAt,
  lastError: s.lastError,
});

const publicLead = (l: any) => ({
  id: String(l._id),
  waId: l.waId,
  name: l.name,
  source: l.source,
  status: l.status,
  availability: l.availability,
  partNumbers: l.partNumbers,
  vehicle: l.vehicle,
  partDescription: l.partDescription,
  checks: l.checks,
  assignee: l.assignee,
  notes: l.notes,
  lastMessage: l.lastMessage,
  lastMessageAt: l.lastMessageAt,
  lastInboundAt: l.lastInboundAt,
  unread: l.unread,
  checkedAt: l.checkedAt,
  extractError: l.extractError,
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
    if (event !== "message" || b.owner === true || !b.waId) return;
    try {
      const at = b.timestamp && /^\d+$/.test(String(b.timestamp)) ? new Date(Number(b.timestamp) * 1000) : b.created ? new Date(b.created) : new Date();
      await ingestMessage(
        st.userId,
        { waMessageId: String(b.id ?? b.whatsappMessageId ?? ""), waId: String(b.waId), name: String(b.senderName ?? ""), text: String(b.text ?? ""), type: String(b.type ?? "text"), at },
        st.useClaude !== false,
      );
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
    res.json({ settings: publicSettings(await settingsFor(uid(req))) });
  });

  r.put("/settings", async (req, res) => {
    const body = parseBody(
      z.object({
        endpoint: z
          .string()
          .trim()
          .max(300)
          .refine((u) => u === "" || /^https:\/\/[^\s/]+\.[^\s/]+(\/.*)?$/i.test(u), "must be the https:// API endpoint from WATI")
          .optional(),
        /** "" = keep the saved token */
        token: z.string().trim().max(4000).optional(),
        team: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
        unavailableAssignee: z.string().trim().max(60).optional(),
        useClaude: z.boolean().optional(),
      }),
      req.body,
    );
    const st = await settingsFor(uid(req));
    if (body.endpoint !== undefined) st.endpoint = cleanEndpoint(body.endpoint);
    if (body.token) st.tokenEnc = encrypt(body.token.replace(/^Bearer\s+/i, ""));
    if (body.team) st.team = [...new Set(body.team)];
    if (body.unavailableAssignee !== undefined) st.unavailableAssignee = body.unavailableAssignee;
    if (body.useClaude !== undefined) st.useClaude = body.useClaude;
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

  r.delete("/settings/token", async (req, res) => {
    const st = await settingsFor(uid(req));
    st.tokenEnc = "";
    await st.save();
    res.json({ settings: publicSettings(st) });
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
      filter.$or = [{ name: rx }, { waId: rx }, { partNumbers: rx }, { lastMessage: rx }, { vehicle: rx }];
    }
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const [leads, total, counts] = await Promise.all([
      Lead.find(filter).sort({ lastMessageAt: -1 }).skip((page - 1) * 50).limit(50).lean(),
      Lead.countDocuments(filter),
      Lead.aggregate([
        { $match: { userId: uid(req), status: { $nin: ["won", "lost"] } } },
        { $group: { _id: "$availability", n: { $sum: 1 } } },
      ]),
    ]);
    res.json({
      leads: leads.map(publicLead),
      total,
      page,
      pageSize: 50,
      open: Object.fromEntries(counts.map((c) => [c._id, c.n])),
    });
  });

  /** a lead entered by hand (phone call, walk-in, another chat app) - checked the same way */
  r.post("/", async (req, res) => {
    const body = parseBody(
      z.object({ name: z.string().trim().max(100).optional(), phone: z.string().trim().max(30).optional(), text: z.string().trim().min(1).max(4000) }),
      req.body,
    );
    const st = await settingsFor(uid(req));
    const lead = await ingestMessage(uid(req), { waId: (body.phone ?? "").replace(/[^\d]/g, ""), name: body.name, text: body.text, source: "manual" }, st.useClaude !== false);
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
    const messages = await LeadMessage.find({ leadId: lead._id }).sort({ at: 1 }).limit(300).lean();
    res.json({
      lead: publicLead(lead),
      messages: messages.map((m) => ({ id: String(m._id), direction: m.direction, type: m.type, text: m.text, at: m.at, by: m.by })),
      reply: suggestedReply(lead),
      canReply: !!lead.waId && !!lead.lastInboundAt && Date.now() - new Date(lead.lastInboundAt).getTime() < DAY,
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
        vehicle: z.string().trim().max(120).optional(),
        partNumbers: z.array(z.string().trim().max(60)).max(10).optional(),
      }),
      req.body,
    );
    const { partNumbers, vehicle, ...rest } = body;
    lead.set(rest);
    let recheck = false;
    if (partNumbers) {
      lead.partNumbers = dedupe(partNumbers.filter(isPartNumberLike));
      recheck = true;
    }
    if (vehicle !== undefined && vehicle !== lead.vehicle) {
      lead.vehicle = vehicle;
      recheck = true;
    }
    if (recheck) await checkLead(lead);
    else await lead.save();
    res.json({ lead: publicLead(lead), reply: suggestedReply(lead) });
  });

  /** check the part numbers again (stock changes, a vendor sheet was imported) */
  r.post("/:leadId/recheck", async (req, res) => {
    const lead = await checkLead(await leadOf(req));
    res.json({ lead: publicLead(lead), reply: suggestedReply(lead) });
  });

  r.post("/:leadId/reply", async (req, res) => {
    const lead = await leadOf(req);
    const { text } = parseBody(z.object({ text: z.string().trim().min(1).max(4096) }), req.body);
    if (!lead.waId) throw new HttpError(400, "This lead has no WhatsApp number");
    if (!lead.lastInboundAt || Date.now() - new Date(lead.lastInboundAt).getTime() >= DAY) {
      throw new HttpError(400, "WhatsApp only allows free replies within 24 hours of the customer's last message. Reply from WATI with a template instead.");
    }
    let sent;
    try {
      sent = await sendSessionMessage(lead.userId, lead.waId, text);
    } catch (e: any) {
      throw new HttpError(e instanceof WatiError ? e.status : 502, e?.message ?? String(e));
    }
    const me = await User.findById(uid(req)).select("email").lean();
    await LeadMessage.create({ userId: lead.userId, leadId: lead._id, waMessageId: sent.id, direction: "out", text, at: new Date(), by: me?.email ?? "" });
    lead.lastMessage = text.slice(0, 500);
    lead.lastMessageAt = new Date();
    if (lead.status === "new") lead.status = "quoted";
    await lead.save();
    res.json({ lead: publicLead(lead) });
  });

  r.delete("/:leadId", async (req, res) => {
    const lead = await leadOf(req);
    await LeadMessage.deleteMany({ leadId: lead._id });
    await lead.deleteOne();
    res.json({ ok: true });
  });

  return r;
}
