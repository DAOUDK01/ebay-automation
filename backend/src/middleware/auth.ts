import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { businessOf, isAdmin, mayUse } from "../lib/access";
import { Store, type StoreDocument } from "../models/Store";
import { User } from "../models/User";
import { HttpError } from "./error";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** the business: the main account, which all data is saved under */
      userId?: string;
      /** the person who is signed in */
      member?: { id: string; name: string; admin: boolean };
    }
  }
}

export const AUTH_COOKIE = "eo_token";

export function signSession(userId: string, version = 0): string {
  return jwt.sign({ sub: userId, v: version }, env.jwtSecret, { expiresIn: "7d" });
}

export function setSessionCookie(res: Response, user: { _id: unknown; sessionVersion?: number }) {
  res.cookie(AUTH_COOKIE, signSession(String(user._id), user.sessionVersion ?? 0), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProd,
    maxAge: 7 * 24 * 3600_000,
    path: "/",
  });
}

/** The signed-in person of this request, or null (no session, an ended one, or a login that was turned off). */
export async function sessionUser(req: Request) {
  const token = req.cookies?.[AUTH_COOKIE] || req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) return null;
  let session: { sub?: unknown; v?: unknown };
  try {
    session = jwt.verify(token, env.jwtSecret) as typeof session;
  } catch {
    return null;
  }
  // other tokens signed with the same secret (the eBay connection link) have no `sub`: not a session
  if (typeof session.sub !== "string" || !/^[0-9a-f]{24}$/i.test(session.sub)) return null;
  const user = await User.findById(session.sub).select("email name ownerId role active sessionVersion").lean();
  // sessions from before there were versions count as 0
  if (!user || user.active === false || (session.v ?? 0) !== (user.sessionVersion ?? 0)) return null;
  return user;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[AUTH_COOKIE] || req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) return next(new HttpError(401, "Not signed in"));
  const user = await sessionUser(req);
  if (!user) return next(new HttpError(401, "Session expired - please sign in again"));
  if (!mayUse(user, req.method, req.baseUrl + req.path)) return next(new HttpError(403, "Your login doesn't have access to this. Ask an admin."));
  req.userId = businessOf(user);
  req.member = { id: String(user._id), name: user.name || user.email, admin: isAdmin(user) };
  next();
}

/** Loads :storeId (or :id) and verifies it belongs to the signed-in user. */
export async function loadStore(req: Request): Promise<StoreDocument> {
  const id = String(req.params.storeId ?? req.params.id ?? "");
  if (!/^[0-9a-f]{24}$/i.test(id)) throw new HttpError(404, "Store not found");
  const store = (await Store.findOne({ _id: id, userId: req.userId })) as StoreDocument | null;
  if (!store) throw new HttpError(404, "Store not found");
  return store;
}
