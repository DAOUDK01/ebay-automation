/** The people who can sign in to this business. Admins only (lib/access.ts lets nobody else in). */
import bcrypt from "bcryptjs";
import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { PhoneSettings } from "../calls/models";
import { isAdmin, ROLES } from "../lib/access";
import { WatiSettings } from "../leads/models";
import { setSessionCookie } from "../middleware/auth";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";
import { codeKey, codeProblem } from "../team/codes";
import { signAgain } from "../team/wati";

const router = Router();

const name = z.string().trim().min(1, "enter a name").max(60);
const password = z.string().min(8, "at least 8 characters").max(72, "at most 72 characters");
const role = z.enum(ROLES);

/** what they end their WATI messages with */
const codes = z
  .array(z.string().trim().max(20).superRefine((c, ctx) => {
    const wrong = codeProblem(c);
    if (wrong) ctx.addIssue({ code: "custom", message: wrong });
  }))
  .max(5, "at most 5 code words")
  .transform((list) => list.filter((c, i) => list.findIndex((x) => codeKey(x) === codeKey(c)) === i));

const publicPerson = (u: any) => ({
  id: String(u._id),
  email: u.email,
  name: u.name,
  codes: [...(u.watiCodes ?? [])],
  role: isAdmin(u) ? "admin" : "wati",
  /** the first account: always an admin, can't be turned off */
  main: !u.ownerId,
  active: u.active !== false,
  lastLoginAt: u.lastLoginAt ?? null,
  createdAt: u.createdAt,
});

export const everyone = (businessId: string) => User.find({ $or: [{ _id: businessId }, { ownerId: businessId }] }).sort({ createdAt: 1 });

/** Calls, quotations and the team's report go by name: two people can't share one. */
async function nameFree(businessId: string, wanted: string, except?: string) {
  const same = (await everyone(businessId)).find((u) => u.name.trim().toLowerCase() === wanted.toLowerCase() && String(u._id) !== except);
  if (same) throw new HttpError(409, `${same.email} already uses the name ${same.name}`);
}

async function codesFree(businessId: string, wanted: string[], except?: string) {
  for (const u of await everyone(businessId)) {
    const same = String(u._id) !== except && wanted.find((c) => u.watiCodes?.some((x) => codeKey(x) === codeKey(c)));
    if (same) throw new HttpError(409, `${u.name || u.email} already uses the code word ${same}`);
  }
}

/** Names the team works under already: a login with the same name keeps their history and phone line. */
async function teamNames(businessId: string): Promise<string[]> {
  const [wati, phone] = await Promise.all([
    WatiSettings.findOne({ userId: businessId }).select("team").lean(),
    PhoneSettings.findOne({ userId: businessId }).select("lines.agent").lean(),
  ]);
  return [...new Set([...((wati as any)?.team ?? []), ...((phone as any)?.lines ?? []).map((l: any) => l.agent)])].filter(Boolean);
}
/** "sara" is the team's "Sara": lines and reports compare names letter by letter */
const asTeamWrites = async (businessId: string, typed: string) => (await teamNames(businessId)).find((n) => n.toLowerCase() === typed.toLowerCase()) ?? typed;

export async function personOf(businessId: string, id: unknown) {
  const s = String(id ?? "");
  const u = /^[0-9a-f]{24}$/i.test(s) ? await User.findOne({ _id: s, $or: [{ _id: businessId }, { ownerId: businessId }] }) : null;
  if (!u) throw new HttpError(404, "User not found");
  return u;
}

router.get("/", async (req, res) => {
  const [users, names] = await Promise.all([everyone(req.userId!), teamNames(req.userId!)]);
  res.json({ users: users.map(publicPerson), names });
});

router.post("/", async (req, res) => {
  const b = parseBody(z.object({ name, email: z.string().trim().email(), password, role, codes: codes.default([]) }), req.body);
  if (await User.exists({ email: b.email.toLowerCase() })) throw new HttpError(409, "This email already has a login");
  await nameFree(req.userId!, b.name);
  await codesFree(req.userId!, b.codes);
  const user = await User.create({
    ownerId: req.userId,
    role: b.role,
    name: await asTeamWrites(req.userId!, b.name),
    email: b.email,
    watiCodes: b.codes,
    // versions of this software from before roles only read passwordHash: they must not let members in as owners
    passwordHash: "-",
    memberPasswordHash: await bcrypt.hash(b.password, 12),
  });
  if (b.codes.length) await signAgain(new Types.ObjectId(req.userId!));
  res.status(201).json({ user: publicPerson(user) });
});

router.patch("/:id", async (req, res) => {
  const b = parseBody(z.object({ name, role, active: z.boolean(), codes }).partial(), req.body);
  const u = await personOf(req.userId!, req.params.id);
  const limits = (b.role !== undefined && b.role !== "admin") || b.active === false;
  if (limits && !u.ownerId) throw new HttpError(400, "The main account always stays an admin");
  if (limits && String(u._id) === req.member!.id) throw new HttpError(400, "You can't take away your own access");
  if (b.name !== undefined) {
    await nameFree(req.userId!, b.name, String(u._id));
    u.name = await asTeamWrites(req.userId!, b.name);
  }
  if (b.codes) {
    await codesFree(req.userId!, b.codes, String(u._id));
    u.watiCodes = b.codes as any;
  }
  if (b.role !== undefined && u.ownerId) u.role = b.role;
  if (b.active !== undefined) {
    if (!b.active) u.sessionVersion += 1; // turned on again, they sign in again
    if (b.active !== (u.active !== false)) {
      // nobody misses a shift while their login is off
      if (b.active) {
        u.onSince = new Date();
        u.shiftSince = u.shift ? u.onSince : null;
      }
      else if (u.shift && u.shiftSince) u.shiftHistory = [...(u.shiftHistory ?? []), { shift: u.shift, from: u.shiftSince, to: new Date() }] as any;
    }
    u.active = b.active;
  }
  await u.save();
  if (b.codes || (b.active !== undefined && u.watiCodes?.length)) await signAgain(new Types.ObjectId(req.userId!));
  res.json({ user: publicPerson(u) });
});

/** a new password; whoever was signed in with the old one is signed out */
router.post("/:id/password", async (req, res) => {
  const b = parseBody(z.object({ password, current: z.string().max(200).optional() }), req.body);
  const u = await personOf(req.userId!, req.params.id);
  const self = String(u._id) === req.member!.id;
  if (!u.ownerId && !self) throw new HttpError(403, "Only the main account can change its own password");
  const hash = u.ownerId ? u.memberPasswordHash : u.passwordHash;
  if (self && !(await bcrypt.compare(b.current ?? "", hash))) throw new HttpError(400, "Your current password is wrong");
  const next = await bcrypt.hash(b.password, 12);
  if (u.ownerId) u.memberPasswordHash = next;
  else u.passwordHash = next;
  u.sessionVersion += 1;
  await u.save();
  if (self) setSessionCookie(res, u); // this browser stays signed in
  res.json({ user: publicPerson(u) });
});

export default router;
