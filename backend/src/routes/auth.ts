import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env";
import { clearAttempts, registerAttempt } from "../lib/loginLimit";
import { AUTH_COOKIE, requireAuth, setSessionCookie } from "../middleware/auth";
import { HttpError, parseBody } from "../middleware/error";
import { User } from "../models/User";

const router = Router();

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, "at least 8 characters"),
  name: z.string().max(100).optional().default(""),
});
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

const publicUser = (u: any) => ({ id: String(u._id), email: u.email, name: u.name });

/** Sign-up is open for the first account only, unless ALLOW_REGISTRATION=true. */
const registrationOpen = async () => env.allowRegistration || !(await User.exists({}));

router.get("/registration", async (_req, res) => {
  res.json({ open: await registrationOpen() });
});

router.post("/register", async (req, res) => {
  if (!(await registrationOpen())) throw new HttpError(403, "Sign-up is closed. Ask the owner of this app for access.");
  const body = parseBody(registerSchema, req.body);
  if (await User.exists({ email: body.email.toLowerCase() })) throw new HttpError(409, "Email already registered");
  const user = await User.create({ email: body.email, name: body.name, passwordHash: await bcrypt.hash(body.password, 12) });
  setSessionCookie(res, String(user._id));
  res.status(201).json({ user: publicUser(user) });
});

router.post("/login", async (req, res) => {
  const body = parseBody(loginSchema, req.body);
  const email = body.email.toLowerCase();
  const ip = req.ip ?? "";
  const wait = registerAttempt(email, ip);
  if (wait) throw new HttpError(429, `Too many sign-in attempts - try again in ${Math.ceil(wait / 60_000)} min`);
  const user = await User.findOne({ email });
  if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) throw new HttpError(401, "Wrong email or password");
  clearAttempts(email, ip);
  setSessionCookie(res, String(user._id));
  res.json({ user: publicUser(user) });
});

router.post("/logout", (_req, res) => {
  res.clearCookie(AUTH_COOKIE, { path: "/" });
  res.json({ ok: true });
});

router.get("/me", requireAuth, async (req, res) => {
  const user = await User.findById(req.userId);
  if (!user) throw new HttpError(401, "Not signed in");
  res.json({ user: publicUser(user) });
});

export default router;
