/** Slows down password guessing. In memory: counts reset when the API restarts and are kept per API process. */
const WINDOW_MS = 15 * 60_000;
/** failed sign-ins for one email from one address */
export const MAX_PER_ADDRESS = 10;
/** failed sign-ins for one email from anywhere (an attacker switching addresses) */
export const MAX_PER_EMAIL = 50;
const MAX_KEYS = 10_000;

const attempts = new Map<string, { count: number; resetAt: number }>();

function bump(key: string, max: number, now: number): number {
  let a = attempts.get(key);
  if (!a || a.resetAt <= now) attempts.set(key, (a = { count: 0, resetAt: now + WINDOW_MS }));
  if (a.count >= max) return a.resetAt - now;
  a.count++;
  return 0;
}

const keysFor = (email: string, ip: string) => [`${email}|${ip}`, email] as const;

/**
 * Count an attempt before the password is checked, so parallel guesses can't slip through.
 * Returns how long to wait in ms (0 = go ahead). A correct password clears the count (clearAttempts).
 */
export function registerAttempt(email: string, ip: string, now = Date.now()): number {
  if (attempts.size > MAX_KEYS) {
    for (const [k, a] of attempts) if (a.resetAt <= now) attempts.delete(k);
  }
  const [byAddress, byEmail] = keysFor(email, ip);
  return bump(byAddress, MAX_PER_ADDRESS, now) || bump(byEmail, MAX_PER_EMAIL, now);
}

export function clearAttempts(email: string, ip: string) {
  for (const k of keysFor(email, ip)) attempts.delete(k);
}
