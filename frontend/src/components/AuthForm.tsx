"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/api";
import { Alert, Button } from "./ui";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const { data: reg } = useSWR<{ open: boolean }>("/auth/registration", fetcher);
  const closed = reg?.open === false;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await api(`/auth/${mode}`, { body: mode === "register" ? { email, password, name } : { email, password } });
      // a full page load: the app still remembers "not signed in" from before, and would come straight back here
      window.location.replace("/");
    } catch (err: any) {
      setError(err.message);
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 py-12">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-gradient-to-b from-brand-100/70 via-brand-50/40 to-transparent"
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-sm font-bold text-white shadow-md shadow-brand-600/20">
            LO
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            {mode === "login" ? "Sign in to PartsBazar360 Hub" : "Create your account"}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {mode === "login" ? "Your stores, stock, leads, customers and calls in one place." : "Set up access to PartsBazar360 Hub."}
          </p>
        </div>
        <form onSubmit={submit} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-7">
          {error && <Alert>{error}</Alert>}
          {mode === "register" && closed && <Alert>Sign-up is closed. Ask the owner of this app for access.</Alert>}
          {mode === "register" && (
            <div>
              <label className="label">Name</label>
              <input className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          )}
          <div>
            <label className="label">Email</label>
            <input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="label">Password</label>
            <input
              className="input"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={mode === "register" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <Button type="submit" loading={loading} disabled={mode === "register" && closed} className="w-full">
            {mode === "login" ? "Sign in" : "Create account"}
          </Button>
        </form>
        <p className="mt-6 text-center text-sm text-slate-500">
          {mode === "login" ? (
            !closed && <>
              No account?{" "}
              <Link className="font-medium text-brand-600 hover:text-brand-700" href="/register">
                Create one
              </Link>
            </>
          ) : (
            <>
              Already registered?{" "}
              <Link className="font-medium text-brand-600 hover:text-brand-700" href="/login">
                Sign in
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
