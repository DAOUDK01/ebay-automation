/** Background refresh of every ready account module for one store, and the merged sidebar counts. */
import { missingScopes } from "../lib/ebay/auth";
import { clientsFor, type StoreClients } from "../lib/ebay/sell";
import { EbayRateLimited } from "../lib/ebay/trading";
import { logger } from "../lib/logger";
import type { StoreDocument } from "../models/Store";
import { SyncState } from "../models/SyncState";
import { MODULES } from "../modules";
import { MessageNotify } from "../modules/messages/notifications";
import type { AccountModule, Counts, ModuleKey } from "../modules/types";

/** A whole account sync starts no module after this long: the worker runs one job at a time, so it must not hold the queue. */
export const RUN_TIME_LIMIT_MIN = 30;
/** A module that hasn't started an eBay call (or a retry) for this long is stuck, and is stopped. */
export const IDLE_LIMIT_MIN = 5;
/** How often a running sync asks whether its job was cancelled. */
const STOP_POLL_MS = 3000;
/** eBay's call limit (518 / HTTP 429): the module waits 1h, then 2h, then 4h between tries. */
const RATE_LIMIT_BACKOFF_MIN = 60;
const MAX_BACKOFF_MIN = 240;
/** Any other failure of a module with a minimum interval: retry after 15 min, 30, 60... (at most its interval). */
const FAILED_RETRY_MIN = 15;

/**
 * What a Customer Service account syncs, and how many minutes apart at least (0 = every account sync). eBay counts the
 * calls of all accounts together, about 5,000 a day, so these leave out everything replies and part checks don't need.
 */
const SERVICE_EVERY_MIN: Partial<Record<ModuleKey, number>> = { orders: 0, returns: 60, messages: 30, inventory: 24 * 60, catalog: 0 };
/** new-message alerts are on: eBay says when there is something to read */
const SERVICE_MESSAGES_WITH_ALERTS_MIN = 60;

async function serviceEvery(store: StoreDocument, key: ModuleKey) {
  if (store.purpose !== "service") return 0;
  if (key === "messages" && (await MessageNotify.exists({ storeId: store._id, pushEnabledAt: { $ne: null }, pushError: "" }))) return SERVICE_MESSAGES_WITH_ALERTS_MIN;
  return SERVICE_EVERY_MIN[key] ?? 0;
}

/** Modules that have a sync and can run for this account (built, and scopes granted). */
export function syncableModules(store: StoreDocument, only?: ModuleKey[], modules: AccountModule[] = MODULES) {
  const missing = new Set(missingScopes(store.auth?.scopes));
  const wanted = (m: AccountModule) => store.purpose !== "service" || m.key in SERVICE_EVERY_MIN;
  return modules.filter((m) => m.ready && m.sync && wanted(m) && (!only?.length || only.includes(m.key))).map((m) => ({
    module: m,
    missing: (m.scopes ?? []).filter((s) => missing.has(s)),
  }));
}

export interface ModuleRun {
  module: ModuleKey;
  ok: boolean;
  summary: string;
  /** not run this time (not due, backing off, cancelled, out of time) */
  skipped?: boolean;
}

export interface AccountSyncOptions {
  /** a manual refresh: run modules even when they are backing off or not due yet */
  force?: boolean;
  /** eBay said there is something new: run now, but still wait out a back-off */
  alert?: boolean;
  /** asked every few seconds; true = the job was cancelled: stop at once */
  shouldStop?: () => Promise<boolean>;
  /** tests use short limits */
  timeLimitMs?: number;
  idleLimitMs?: number;
  pollMs?: number;
}

/** A stopped module's next eBay call throws this, so work that was given up on doesn't keep calling eBay. */
export class SyncStopped extends Error {}

export const isRateLimit = (e: any) => e instanceof EbayRateLimited || e?.status === 429;

const utc = (d: Date) => `${d.toISOString().slice(11, 16)} UTC`;
/** 90_000 -> "2 min", 5_400_000 -> "1.5h" */
const span = (ms: number) =>
  ms >= 3600_000
    ? `${+(ms / 3600_000).toFixed(1)}h`
    : ms >= 60_000
      ? `${Math.round(ms / 60_000)} min`
      : ms >= 1000
        ? `${Math.round(ms / 1000)}s`
        : `${Math.round(ms)} ms`;

/**
 * Every client method call - including token reads, so each retry inside a call too - first runs `check`,
 * which throws once the sync was stopped. Works for the real clients and the fakes tests pass.
 */
export function guardClients<T extends object>(clients: T, check: () => void): T {
  const wrap = (obj: object): object => {
    const proxy: object = new Proxy(obj, {
      get(target, key, receiver) {
        const v = Reflect.get(target, key, receiver);
        if (typeof v !== "function" || key === "constructor") return v;
        // `this` = the proxy, so a method's own calls (this.get, this.getToken...) are checked as well
        return (...args: unknown[]) => {
          check();
          return v.apply(proxy, args);
        };
      },
    });
    return proxy;
  };
  return Object.fromEntries(Object.entries(clients).map(([k, v]) => [k, v && typeof v === "object" ? wrap(v) : v])) as T;
}

/** Why a module doesn't run now ("" = it runs). */
function notDue(m: AccountModule, state: { backoffUntil?: Date | null; nextAt?: Date | null; lastSuccessAt?: Date | null; error?: string } | null, now: Date, everyMin = m.minIntervalMin ?? 0, alert = false) {
  if (state?.backoffUntil && state.backoffUntil > now) return `waiting until ${utc(state.backoffUntil)}${state.error ? ` - ${state.error}` : ""}`;
  if (alert) return "";
  if (state?.nextAt) return state.nextAt > now ? `not due - next after ${state.nextAt.toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
  if (everyMin && state?.lastSuccessAt) {
    const next = new Date(state.lastSuccessAt.getTime() + everyMin * 60_000);
    if (next > now) return `not due - refreshed at ${utc(state.lastSuccessAt)}, next after ${utc(next)} (every ${span(everyMin * 60_000)})`;
  }
  return "";
}

/**
 * Runs one module's sync, giving up when its time runs out, when it starts no eBay call for `idleMs`, or when
 * `cancelled()` says so. Given-up work is cut off at its next eBay call (see guardClients).
 */
function supervise<T>(
  work: (check: () => void) => Promise<T>,
  o: { until: number; timeMsg: string; idleMs: number; pollMs: number; cancelled: () => boolean },
): Promise<T> {
  let lastCall = Date.now();
  let stopped = "";
  const check = () => {
    if (stopped) throw new SyncStopped(stopped);
    lastCall = Date.now();
  };
  return new Promise<T>((resolve, reject) => {
    const stop = (why: string) => {
      stopped = why;
      clearInterval(timer);
      reject(new SyncStopped(why));
    };
    const timer = setInterval(() => {
      if (o.cancelled()) stop("stopped - the account sync was cancelled");
      else if (Date.now() >= o.until) stop(o.timeMsg);
      else if (Date.now() - lastCall >= o.idleMs) stop(`stopped - no eBay call for ${span(o.idleMs)}, it looked stuck`);
    }, o.pollMs);
    let running: Promise<T>;
    try {
      running = work(check);
    } catch (e) {
      clearInterval(timer);
      return reject(e);
    }
    // settling after a stop is a no-op (and keeps a late rejection from going unhandled)
    running.then(
      (v) => {
        clearInterval(timer);
        resolve(v);
      },
      (e) => {
        clearInterval(timer);
        reject(e);
      },
    );
  });
}

/**
 * Run the syncs (one module failing doesn't stop the others). `clients` is injectable for tests.
 * A rate-limited module fails at once and backs off; the run as a whole is time-limited and can be cancelled.
 */
export async function runAccountSync(
  store: StoreDocument,
  only?: ModuleKey[],
  clients?: StoreClients,
  modules: AccountModule[] = MODULES,
  opts: AccountSyncOptions = {},
): Promise<ModuleRun[]> {
  const c = clients ?? clientsFor(store);
  const runs: ModuleRun[] = [];
  const started = Date.now();
  const budget = opts.timeLimitMs ?? RUN_TIME_LIMIT_MIN * 60_000;
  const pollMs = opts.pollMs ?? STOP_POLL_MS;
  let cancelled = false;
  let asking = false;
  const poll = opts.shouldStop
    ? setInterval(() => {
        if (asking || cancelled) return;
        asking = true;
        opts.shouldStop!()
          .then((stop) => void (stop && (cancelled = true)), () => {})
          .finally(() => (asking = false));
      }, pollMs)
    : null;
  try {
    for (const { module: m, missing } of syncableModules(store, only, modules)) {
      if (cancelled || (await opts.shouldStop?.().catch(() => false))) {
        cancelled = true;
        runs.push({ module: m.key, ok: false, skipped: true, summary: "not run - the account sync was cancelled" });
        continue;
      }
      const left = budget - (Date.now() - started);
      if (left <= 0) {
        runs.push({ module: m.key, ok: false, skipped: true, summary: "not run - the account sync used up its time; the next one runs it" });
        continue;
      }
      const now = new Date();
      const state = await SyncState.findOne({ storeId: store._id, module: m.key }).lean();
      if (missing.length) {
        const msg = "Reconnect this eBay account to allow " + m.label;
        await SyncState.updateOne({ storeId: store._id, module: m.key }, { $set: { lastRunAt: now, error: msg } }, { upsert: true });
        runs.push({ module: m.key, ok: false, summary: msg });
        continue;
      }
      const wait = opts.force ? "" : notDue(m, state, now, Math.max(m.minIntervalMin ?? 0, await serviceEvery(store, m.key)), opts.alert);
      if (wait) {
        // SyncState untouched: "last synced" and its summary stay true
        runs.push({ module: m.key, ok: !state?.backoffUntil || state.backoffUntil <= now, skipped: true, summary: wait });
        continue;
      }
      const ownLimit = m.timeLimitMin ? m.timeLimitMin * 60_000 : Infinity;
      try {
        const r = await supervise(
          (check) =>
            m.sync!({
              store,
              clients: guardClients(c, check),
              cursor: state?.cursor ?? null,
              lastSuccessAt: state?.lastSuccessAt ?? null,
              log: (msg) => logger.info(`[${store.name}] ${m.key}: ${msg}`),
            }),
          {
            until: Date.now() + Math.min(left, ownLimit),
            timeMsg: ownLimit <= left ? `stopped - took longer than ${span(ownLimit)}` : "stopped - the account sync used up its time",
            idleMs: opts.idleLimitMs ?? IDLE_LIMIT_MIN * 60_000,
            pollMs: Math.min(pollMs, 1000),
            cancelled: () => cancelled,
          },
        );
        await SyncState.updateOne(
          { storeId: store._id, module: m.key },
          {
            $set: {
              lastRunAt: now,
              lastSuccessAt: now,
              summary: r.summary ?? "",
              error: "",
              failures: 0,
              backoffUntil: null,
              nextAt: r.nextAt ?? null,
              ...(r.cursor !== undefined ? { cursor: r.cursor } : {}),
            },
          },
          { upsert: true },
        );
        runs.push({ module: m.key, ok: true, summary: r.summary ?? "" });
      } catch (e: any) {
        const byUser = cancelled && e instanceof SyncStopped;
        const failures = (state?.failures ?? 0) + (byUser ? 0 : 1);
        let backoffMin = 0;
        if (isRateLimit(e)) backoffMin = Math.min(MAX_BACKOFF_MIN, RATE_LIMIT_BACKOFF_MIN * 2 ** (failures - 1));
        else if (m.minIntervalMin && !byUser) backoffMin = Math.min(m.minIntervalMin, FAILED_RETRY_MIN * 2 ** (failures - 1));
        const backoffUntil = backoffMin ? new Date(Date.now() + backoffMin * 60_000) : null;
        let msg = String(e?.message ?? e);
        if (isRateLimit(e)) msg += ` ${m.label} waits until ${utc(backoffUntil!)} (${span(backoffMin * 60_000)}); the other modules keep running.`;
        else if (backoffUntil) msg += ` - tries again after ${utc(backoffUntil)}`;
        msg = msg.slice(0, 500);
        if (isRateLimit(e) || e instanceof SyncStopped) logger.warn(`[${store.name}] ${m.key} sync: ${msg}`);
        else logger.error(`[${store.name}] ${m.key} sync failed`, e);
        await SyncState.updateOne(
          { storeId: store._id, module: m.key },
          { $set: { lastRunAt: now, error: msg, failures, backoffUntil } },
          { upsert: true },
        );
        runs.push({ module: m.key, ok: false, summary: msg });
      }
    }
  } finally {
    if (poll) clearInterval(poll);
  }
  return runs;
}

/** Merge every ready module's counts (a failing module just contributes nothing). */
export async function countsFor(store: StoreDocument, modules: AccountModule[] = MODULES): Promise<Counts> {
  const parts = await Promise.all(
    modules
      .filter((m) => m.ready && m.counts)
      .map((m) =>
        m.counts!(store).catch((e) => {
          logger.warn(`[${store.name}] ${m.key} counts failed: ${e?.message ?? e}`);
          return {} as Counts;
        }),
      ),
  );
  return Object.assign({}, ...parts);
}
