"use client";
import { Copy, KeyRound, Pencil, Plus, UserCog, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import useSWR, { mutate as mutateAll } from "swr";
import { confirmDialog } from "@/components/confirm";
import { toast } from "@/components/toast";
import { Alert, Badge, Button, Card, Loading, PageHeader, Table } from "@/components/ui";
import { api, dateTime, fetcher } from "@/lib/api";
import { useMe } from "@/lib/me";
import type { TeamUser } from "@/lib/types";

const ROLES = [
  { key: "wati", label: "WATI member", hint: "Master Inventory, Leads, CRM (pipeline, follow-ups, customers), Calls and Quotations" },
  { key: "admin", label: "Admin", hint: "Everything, including eBay stores, reports, settings and users" },
] as const;
type RoleKey = (typeof ROLES)[number]["key"];

/** 12 characters without look-alikes (0/O, 1/l/I) */
function newPassword() {
  const set = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 54 characters
  let out = "";
  while (out.length < 12) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 216 && out.length < 12) out += set[b % 54]; // 216 = 4 x 54: every character equally likely
  return out;
}

interface Ready {
  name: string;
  email: string;
  password: string;
}

export default function UsersPage() {
  const { me } = useMe();
  const { data, error, mutate } = useSWR<{ users: TeamUser[]; names: string[] }>("/users", fetcher);
  const [open, setOpen] = useState<{ what: "add" } | { what: "edit" | "password"; user: TeamUser } | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState("");

  async function setActive(u: TeamUser, active: boolean) {
    if (!active && !(await confirmDialog(`Turn off ${u.name || u.email}'s login?\n\nThey are signed out at once. Their work stays, and you can turn the login on again.`, { danger: true, confirmLabel: "Turn off" }))) return;
    setBusy(u.id);
    try {
      await api(`/users/${u.id}`, { method: "PATCH", body: { active } });
      await mutate();
      toast.success(active ? "Login turned on" : "Login turned off");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  }
  const done = (r: Ready | null) => {
    setOpen(null);
    setReady(r);
    void mutate();
    void mutateAll("/auth/me");
  };

  return (
    <>
      <PageHeader
        title="Users"
        icon={UserCog}
        description="Who can sign in, and what they can open."
        className="!mb-4"
        actions={
          <Button onClick={() => (setOpen({ what: "add" }), setReady(null))} disabled={open?.what === "add"}>
            <Plus className="h-4 w-4" /> Add user
          </Button>
        }
      />
      <div className="space-y-6">
        {ready && <LoginDetails r={ready} onClose={() => setReady(null)} />}
        {open?.what === "add" && <UserForm key="add" names={(data?.names ?? []).filter((n) => !data?.users.some((u) => u.name === n))} onDone={done} onCancel={() => setOpen(null)} />}
        {open?.what === "edit" && <UserForm key={open.user.id} user={open.user} self={open.user.id === me?.id} names={[]} onDone={done} onCancel={() => setOpen(null)} />}
        {open?.what === "password" && <PasswordForm key={open.user.id} user={open.user} self={open.user.id === me?.id} onDone={done} onCancel={() => setOpen(null)} />}
        {error && !data ? (
          <Alert>{error.message}</Alert>
        ) : !data ? (
          <Loading />
        ) : (
          <Card bodyClassName="p-0">
            <Table bare>
              <thead>
                <tr>
                  <th className="table-th">Person</th>
                  <th className="table-th">Role</th>
                  <th className="table-th">Last sign-in</th>
                  <th className="table-th" />
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => (
                  <tr key={u.id}>
                    <td className="table-td">
                      <div className="font-medium text-slate-900">
                        {u.name || u.email} {u.id === me?.id && <span className="font-normal text-slate-500">(you)</span>}
                      </div>
                      <div className="text-xs text-slate-500">{u.email}</div>
                      {u.codes.length > 0 && <div className="text-xs text-slate-500">Code word in WATI: <span className="font-medium text-slate-800">{u.codes.join(", ")}</span></div>}
                    </td>
                    <td className="table-td">
                      <div className="flex flex-wrap gap-1">
                        <Badge color={u.role === "admin" ? "indigo" : "blue"}>{u.main ? "Main admin" : ROLES.find((r) => r.key === u.role)?.label}</Badge>
                        {!u.active && <Badge color="red">Turned off</Badge>}
                      </div>
                    </td>
                    <td className="table-td whitespace-nowrap">{u.lastLoginAt ? dateTime(u.lastLoginAt) : <span className="text-slate-400">Not yet</span>}</td>
                    <td className="table-td">
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => (setOpen({ what: "edit", user: u }), setReady(null))}>
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </Button>
                        {(!u.main || u.id === me?.id) && (
                          <Button size="sm" variant="ghost" onClick={() => (setOpen({ what: "password", user: u }), setReady(null))}>
                            <KeyRound className="h-3.5 w-3.5" /> New password
                          </Button>
                        )}
                        {!u.main && u.id !== me?.id && (
                          <Button size="sm" variant="ghost" loading={busy === u.id} onClick={() => setActive(u, !u.active)}>
                            {u.active ? "Turn off" : "Turn on"}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className="block">
    <span className="label">{label}</span>
    {children}
    {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
  </label>
);

function PasswordInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex gap-2">
      <input className="input font-mono" required minLength={8} maxLength={72} autoComplete="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />
      <Button type="button" variant="secondary" onClick={() => onChange(newPassword())}>
        Generate
      </Button>
    </div>
  );
}

function UserForm({ user, self, names, onDone, onCancel }: { user?: TeamUser; self?: boolean; names: string[]; onDone: (r: Ready | null) => void; onCancel: () => void }) {
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState(user?.codes.join(", ") ?? "");
  const [role, setRole] = useState<RoleKey>(user?.role ?? "wati");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fixed = !!user && (user.main || !!self);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const list = codes.split(/[,;\n]/).map((c) => c.trim()).filter(Boolean);
    try {
      if (user) {
        await api(`/users/${user.id}`, { method: "PATCH", body: { name, codes: list, ...(fixed ? {} : { role }) } });
        toast.success("Saved");
        onDone(null);
      } else {
        const r = await api<{ user: TeamUser }>("/users", { body: { name, email, password, role, codes: list } });
        onDone({ name: r.user.name, email: r.user.email, password });
      }
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Card title={user ? `Edit ${user.name || user.email}` : "New user"}>
      <form onSubmit={save} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Name" hint={user ? "New calls and quotations are saved under this name. Older ones keep the name they have." : names.length ? "Choose the name they already use in Leads and Calls, so their history and phone line stay theirs." : undefined}>
            <input className="input" required maxLength={60} list="team-names" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            <datalist id="team-names">
              {names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </Field>
          {!user && (
            <>
              <Field label="Email">
                <input className="input" type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Password" hint="At least 8 characters.">
                <PasswordInput value={password} onChange={setPassword} />
              </Field>
            </>
          )}
          <Field label="Code word in WATI" hint="What they write at the end of every WATI message, like AT for Ataullah. Their work is then counted even on a shared WATI login. Several: separate them with a comma.">
            <input className="input" maxLength={80} autoComplete="off" spellCheck={false} placeholder="AT" value={codes} onChange={(e) => setCodes(e.target.value)} />
          </Field>
          <Field label="Role" hint={fixed ? (user?.main ? "The main account is always an admin." : "You can't change your own role.") : ROLES.find((r) => r.key === role)?.hint}>
            <select className="input" value={role} disabled={fixed} onChange={(e) => setRole(e.target.value as RoleKey)}>
              {ROLES.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" loading={busy}>
            {user ? "Save" : "Create login"}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function PasswordForm({ user, self, onDone, onCancel }: { user: TeamUser; self: boolean; onDone: (r: Ready | null) => void; onCancel: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/users/${user.id}/password`, { body: { password, ...(self ? { current } : {}) } });
      toast.success("Password changed");
      onDone({ name: user.name || user.email, email: user.email, password });
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Card title={`New password for ${user.name || user.email}`}>
      <form onSubmit={save} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <p className="text-sm text-slate-600">
          {self ? "Everybody who is signed in with this login is signed out, except you in this browser." : "They are signed out everywhere and sign in again with the new password."}
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          {self && (
            <Field label="Current password">
              <input className="input" type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </Field>
          )}
          <Field label="New password" hint="At least 8 characters.">
            <PasswordInput value={password} onChange={setPassword} />
          </Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" loading={busy}>
            Change password
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** shown once: afterwards nobody can read the password any more, only set a new one */
function LoginDetails({ r, onClose }: { r: Ready; onClose: () => void }) {
  const text = `PartsBazar360 Hub\n${window.location.origin}/login\nEmail: ${r.email}\nPassword: ${r.password}`;
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => toast.success("Copied"),
      () => toast.error("Couldn't copy: select the text and copy it"),
    );
  return (
    <Card
      title={`Login details for ${r.name}`}
      subtitle="Send these to them now. The password isn't shown again."
      actions={
        <>
          <Button size="sm" onClick={copy}>
            <Copy className="h-3.5 w-3.5" /> Copy login details
          </Button>
          <Button size="sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </>
      }
    >
      <pre className="whitespace-pre-wrap break-all font-mono text-sm text-slate-800">{text}</pre>
    </Card>
  );
}
