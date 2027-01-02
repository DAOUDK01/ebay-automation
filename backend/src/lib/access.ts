/**
 * Who may do what. Two roles: "admin" may do everything, "wati" (a WATI team member) only what is listed here.
 * Anything not listed is refused, so a new feature is closed to members until it is added.
 */
export const ROLES = ["admin", "wati"] as const;
export type Role = (typeof ROLES)[number];

interface Person {
  _id: unknown;
  ownerId?: unknown;
  role?: string | null;
}

/** The main account (no ownerId: it is the business itself) and the admins it made. */
export const isAdmin = (u: Person) => !u.ownerId || u.role === "admin";

/** The account all data is saved under: stores, leads, customers, quotations ... */
export const businessOf = (u: Person) => String(u.ownerId || u._id);

// ":id" is a database id and nothing else ("/customers/export.csv" is not a customer), ":item" an eBay item number
const WATI = `
GET   /auth/me
GET   /dashboard
GET   /team/me
POST  /team/me/check-in
POST  /team/me/check-out
POST  /team/me/place
POST  /team/me/location
POST  /team/me/seen
POST  /team/me/opened
GET   /team/promises
POST  /team/promises/:id/done
GET   /master/summary
GET   /master/search
GET   /master/listings
GET   /master/vehicle
GET   /master/vehicle/options
POST  /master/research
POST  /master/listings/:id/:item/details
POST  /master/bulk
GET   /leads
POST  /leads
GET   /leads/settings
GET   /leads/:id
PATCH /leads/:id
POST  /leads/:id/recheck
GET   /customers
POST  /customers
GET   /customers/pipeline
GET   /customers/followups
GET   /customers/lookup
POST  /customers/from-lead
GET   /customers/:id
PATCH /customers/:id
POST  /customers/:id/activities
GET   /calls
POST  /calls
GET   /calls/settings
GET   /calls/line
GET   /calls/contacts
GET   /calls/who
PATCH /calls/:id
POST  /calls/:id/answered
POST  /calls/:id/ended
POST  /calls/:id/customer
GET   /quotes
POST  /quotes
GET   /quotes/settings
GET   /quotes/:id
PATCH /quotes/:id
POST  /quotes/:id/invoice
POST  /quotes/:id/paid
POST  /quotes/:id/duplicate
`;

const watiRules = WATI.trim()
  .split("\n")
  .map((line) => {
    const [method, path] = line.split(/\s+/);
    return { method, path: new RegExp(`^/api${path.replace(/:id/g, "[0-9a-f]{24}").replace(/:item/g, "\\d{1,20}")}/?$`, "i") };
  });

/** `path` as requested, "/api/leads/6650..." */
export function mayUse(u: Person, method: string, path: string): boolean {
  if (isAdmin(u)) return true;
  return u.role === "wati" && watiRules.some((r) => r.method === method && r.path.test(path));
}
