/** /api/calls: the dialer's phone line, finding who to call, and the record of every call. */
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { phoneKey, today } from "../customers/link";
import { decrypt, encrypt } from "../lib/crypto";
import { HttpError, parseBody } from "../middleware/error";
import { findContact, searchContacts } from "./contacts";
import { endCall, noteCall, saveCaller } from "./log";
import { Call, CALL_STATUSES, DIAL_FORMATS, OUTCOMES, PhoneSettings } from "./models";

const uid = (req: Request) => new Types.ObjectId(req.userId!);
const oid = (v: unknown, what = "Call") => {
  const s = String(v ?? "");
  if (!/^[0-9a-f]{24}$/i.test(s)) throw new HttpError(404, `${what} not found`);
  return new Types.ObjectId(s);
};
const text = (max: number) => z.string().trim().max(max);

/** a browser only opens encrypted sockets from a secure page; ws:// works on this computer only */
const server = text(300).refine((s) => {
  if (!s) return true;
  try {
    const u = new URL(s);
    return u.protocol === "wss:" || (u.protocol === "ws:" && ["localhost", "127.0.0.1"].includes(u.hostname));
  } catch {
    return false;
  }
}, "must start with wss://");

const settingsBody = z.object({
  server,
  domain: text(200).regex(/^[\w.:-]*$/, "is a host name like pbx.example.ae"),
  callerNumber: text(40),
  dialFormat: z.enum(DIAL_FORMATS),
  lines: z
    .array(z.object({ agent: text(60).min(1, "choose an agent"), user: text(80).regex(/^[\w.+-]+$/, "letters and numbers only"), password: z.string().max(200).optional() }))
    .max(50),
});

const publicSettings = (s: any) => ({
  server: s?.server ?? "",
  domain: s?.domain ?? "",
  callerNumber: s?.callerNumber ?? "",
  dialFormat: s?.dialFormat ?? "plus",
  updatedAt: s?.updatedAt ?? null,
  /** passwords never come back */
  lines: (s?.lines ?? []).map((l: any) => ({ agent: l.agent, user: l.user, hasPassword: !!l.passwordEnc })),
});

const publicCall = (c: any) => ({
  id: String(c._id), direction: c.direction, via: c.via, number: c.number, status: c.status, agent: c.agent,
  contactType: c.contactType, contactId: String(c.customerId ?? c.vendorId ?? ""), contactName: c.contactName,
  at: c.createdAt, seconds: c.seconds, reason: c.reason, outcome: c.outcome, note: c.note,
});

/** the number as the phone system wants it; short service numbers and 800 numbers as they are */
export function dialString(number: string, format: string): string {
  const key = phoneKey(number);
  if (/^(800|600)\d{4,9}$/.test(key) || key.length < 7) return key;
  if (format === "local" && key.startsWith("971")) return key.startsWith("971800") || key.startsWith("971600") ? key.slice(3) : `0${key.slice(3)}`;
  return `${format === "plus" ? "+" : "00"}${key}`;
}

export function callsRouter() {
  const r = Router();

  r.get("/settings", async (req, res) => {
    res.json({ settings: publicSettings(await PhoneSettings.findOne({ userId: uid(req) }).lean()) });
  });

  r.put("/settings", async (req, res) => {
    const b = parseBody(settingsBody, req.body);
    for (const k of ["agent", "user"] as const) {
      const seen = b.lines.map((l) => l[k].toLowerCase());
      const twice = b.lines.find((l, i) => seen.indexOf(l[k].toLowerCase()) !== i);
      if (twice) throw new HttpError(400, `"${twice[k]}" is there twice: each agent needs their own extension`);
    }
    const userId = uid(req);
    const old: any = await PhoneSettings.findOne({ userId }).lean();
    // a saved password belongs to that user name on that server: never sent to another one
    const same = old?.server === b.server && old?.domain === b.domain;
    const lines = b.lines.map((l) => {
      const before = same ? old?.lines?.find((o: any) => o.user === l.user) : undefined;
      return { agent: l.agent, user: l.user, passwordEnc: l.password ? encrypt(l.password) : (before?.passwordEnc ?? "") };
    });
    const saved = await PhoneSettings.findOneAndUpdate({ userId }, { $set: { ...b, lines } }, { upsert: true, returnDocument: "after" }).lean();
    res.json({ settings: publicSettings(saved) });
  });

  /** what this agent's browser needs to connect to the phone system */
  r.get("/line", async (req, res) => {
    const st: any = await PhoneSettings.findOne({ userId: uid(req) }).lean();
    // a member gets their own line only
    const agent = req.member!.admin ? String(req.query.agent ?? "") : req.member!.name;
    const line = st?.lines?.find((l: any) => l.agent === agent);
    res.setHeader("Cache-Control", "no-store");
    if (!st?.server || !st.domain || !line?.passwordEnc) {
      res.json({ line: null });
      return;
    }
    res.json({ line: { server: st.server, domain: st.domain, user: line.user, password: decrypt(line.passwordEnc) } });
  });

  r.get("/contacts", async (req, res) => {
    res.json({ contacts: await searchContacts(uid(req), String(req.query.q ?? "")) });
  });

  r.get("/who", async (req, res) => {
    res.json({ contact: await findContact(uid(req), String(req.query.number ?? "")) });
  });

  r.get("/", async (req, res) => {
    const filter: Record<string, any> = { userId: uid(req) };
    const agent = String(req.query.agent ?? "").slice(0, 60);
    if (agent) filter.agent = agent;
    if (req.query.vendorId) filter.vendorId = oid(req.query.vendorId, "Vendor");
    if (req.query.show === "missed") filter.status = "missed";
    if (req.query.show === "in" || req.query.show === "out") filter.direction = req.query.show;
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const [rows, total] = await Promise.all([Call.find(filter).sort({ createdAt: -1 }).skip((page - 1) * 50).limit(50).lean(), Call.countDocuments(filter)]);
    res.json({ calls: rows.map(publicCall), total, page, pageSize: 50 });
  });

  /** each agent's calls on a UAE day */
  r.get("/day", async (req, res) => {
    const d = String(req.query.day ?? "");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : today();
    const from = new Date(`${day}T00:00:00+04:00`);
    const rows = await Call.aggregate([
      { $match: { userId: uid(req), createdAt: { $gte: from, $lt: new Date(+from + 24 * 3600_000) } } },
      {
        $group: {
          _id: "$agent",
          made: { $sum: { $cond: [{ $eq: ["$direction", "out"] }, 1, 0] } },
          answered: { $sum: { $cond: [{ $eq: ["$status", "answered"] }, 1, 0] } },
          missed: { $sum: { $cond: [{ $eq: ["$status", "missed"] }, 1, 0] } },
          seconds: { $sum: "$seconds" },
        },
      },
      { $sort: { made: -1, _id: 1 } },
    ]);
    res.json({ day, agents: rows.map(({ _id, ...n }) => ({ agent: _id, ...n })) });
  });

  /** a call starts: who it is, and the number to dial */
  r.post("/", async (req, res) => {
    const b = parseBody(z.object({ number: text(60).min(1), direction: z.enum(["out", "in"]), via: z.enum(["line", "mobile"]).default("line"), agent: text(60).default("") }), req.body);
    if (!req.member!.admin) b.agent = req.member!.name;
    const userId = uid(req);
    const key = phoneKey(b.number);
    if (b.direction === "out" && (key.length < 3 || key.length > 15 || /[a-z]/i.test(b.number))) throw new HttpError(400, "That isn't a phone number");
    const [contact, st]: [Awaited<ReturnType<typeof findContact>>, any] = await Promise.all([findContact(userId, b.number), PhoneSettings.findOne({ userId }).select("dialFormat lines.agent lines.user").lean()]);
    /** a teammate, called by extension */
    const mate = st?.lines?.find((l: { user: string }) => l.user === b.number.trim())?.agent ?? "";
    if (b.direction === "out" && contact?.doNotCall) throw new HttpError(409, `${contact.name} asked not to be called. Untick "Do not call" on their page if that changed.`);
    const call = await Call.create({
      ...b, userId, phoneKey: key, contactType: contact?.type ?? "", contactName: contact?.name ?? mate,
      customerId: contact?.type === "customer" ? contact.id : null, vendorId: contact?.type === "vendor" ? contact.id : null,
    });
    res.status(201).json({ call: publicCall(call), contact, dial: b.direction === "out" ? dialString(b.number, st?.dialFormat ?? "plus") : "", tel: dialString(b.number, "plus") });
  });

  r.post("/:id/answered", async (req, res) => {
    await Call.updateOne({ _id: oid(req.params.id), userId: uid(req), status: "active", answeredAt: null }, { $set: { answeredAt: new Date() } });
    res.json({ ok: true });
  });

  r.post("/:id/ended", async (req, res) => {
    const b = parseBody(z.object({ status: z.enum(CALL_STATUSES).exclude(["active"]), reason: z.string().max(500).optional() }), req.body);
    const call = await endCall(uid(req), oid(req.params.id), b);
    if (!call) throw new HttpError(404, "Call not found");
    res.json({ call: publicCall(call) });
  });

  r.post("/:id/customer", async (req, res) => {
    const { name } = parseBody(z.object({ name: text(120).min(1, "enter a name") }), req.body);
    const call = await saveCaller(uid(req), oid(req.params.id), name);
    if (!call) throw new HttpError(404, "Call not found");
    res.status(201).json({ call: publicCall(call) });
  });

  /** how it went, and when to get back to them */
  r.patch("/:id", async (req, res) => {
    const b = parseBody(
      z.object({ outcome: z.enum(["", ...OUTCOMES]), note: text(1000), followUpOn: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "must be a date"), followUpNote: text(300) }).partial(),
      req.body,
    );
    const call = await noteCall(uid(req), oid(req.params.id), b);
    if (!call) throw new HttpError(404, "Call not found");
    res.json({ call: publicCall(call) });
  });

  return r;
}
