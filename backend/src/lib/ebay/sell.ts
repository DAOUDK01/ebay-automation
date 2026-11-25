/**
 * User-token clients for one connected eBay account, shared by every account-management module:
 *  - SellClient: the REST "Sell" APIs (Fulfillment, Finances, Marketing, Analytics, Account, Inventory)
 *  - PostOrderClient: the Post-Order API (returns, cancellations, cases) - same token, "IAF" auth header
 *  - TradingClient: the XML Trading API (messages, feedback, relist...) - see trading.ts
 * Use `clientsFor(store)`; each client refreshes the account's token as needed.
 */
import { env } from "../../config/env";
import { decrypt } from "../crypto";
import { logger, sleep } from "../logger";
import { Store, type StoreDocument } from "../../models/Store";
import { ConnectionRejected, userAccessToken } from "./auth";
import { TradingClient } from "./trading";

export class EbayApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;

const qs = (q?: Query) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q ?? {})) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/**
 * First readable message from an eBay error body: REST APIs send { errors: [...] }, the Post-Order API
 * { error: [...] }, OAuth { error, error_description }. The parameter eBay names is kept (it says what was wrong).
 */
export function errorMessage(body: any, status: number): string {
  const list = Array.isArray(body?.errors) ? body.errors : Array.isArray(body?.error) ? body.error : null;
  const e = list ? list[0] : body?.error ?? body;
  const msg = String(e?.longMessage || e?.message || body?.error_description || (typeof body === "string" ? body : "") || "");
  const params = (Array.isArray(e?.parameter) ? e.parameter : Array.isArray(e?.parameters) ? e.parameters : [])
    .map((p: any) => (p?.name ? `${p.name}: ${p.value ?? ""}` : String(p?.value ?? "")))
    .filter(Boolean);
  const detail = msg ? `${msg}${params.length ? ` (${params.join(", ")})` : ""}${e?.errorId ? ` [${e.errorId}]` : ""}` : "request failed";
  return `eBay API ${status}: ${detail.slice(0, 400)}`;
}

abstract class BaseClient {
  constructor(protected token: () => Promise<string>) {}

  protected abstract authHeader(token: string): string;
  protected extraHeaders(): Record<string, string> {
    return {};
  }

  /** JSON request with retries on 429 / 5xx / network errors. `path` is relative to the API host. */
  async request<T = any>(method: string, path: string, opts: { query?: Query; body?: unknown; attempts?: number } = {}): Promise<T> {
    const url = `${env.ebay.apiBase}${path}${qs(opts.query)}`;
    const attempts = opts.attempts ?? 3;
    for (let i = 1; ; i++) {
      // outside the network retry: a refused account token is not a network blip - fail at once
      const authorization = this.authHeader(await this.token());
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers: {
            Authorization: authorization,
            "Content-Type": "application/json",
            Accept: "application/json",
            ...this.extraHeaders(),
          },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e: any) {
        if (i >= attempts) throw new EbayApiError(`eBay API network error: ${e?.message ?? e}`, 0, null);
        await sleep(1000 * i);
        continue;
      }
      const text = await res.text();
      let body: any = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        /* not JSON */
      }
      if (res.ok) return body as T;
      if ((res.status === 429 || res.status >= 500) && i < attempts) {
        logger.warn(`${method} ${path} -> ${res.status}, retry ${i}`);
        await sleep(1500 * i);
        continue;
      }
      throw new EbayApiError(errorMessage(body, res.status), res.status, body);
    }
  }

  get<T = any>(path: string, query?: Query) {
    return this.request<T>("GET", path, { query });
  }
  post<T = any>(path: string, body?: unknown, query?: Query) {
    return this.request<T>("POST", path, { body: body ?? {}, query });
  }
  put<T = any>(path: string, body?: unknown, query?: Query) {
    return this.request<T>("PUT", path, { body: body ?? {}, query });
  }
  delete<T = any>(path: string, query?: Query) {
    return this.request<T>("DELETE", path, { query });
  }
}

export class SellClient extends BaseClient {
  constructor(
    token: () => Promise<string>,
    public marketplaceId = "EBAY_US",
  ) {
    super(token);
  }
  protected authHeader(t: string) {
    return `Bearer ${t}`;
  }
  protected extraHeaders() {
    return { "X-EBAY-C-MARKETPLACE-ID": this.marketplaceId, "Accept-Language": "en-US", "Content-Language": "en-US" };
  }

  /**
   * Walk an offset/limit paged collection (most Sell APIs: `{ total, limit, offset, <key>: [...] }`).
   * Stops after `max` items so a sync can't run forever.
   */
  async *paged<T = any>(path: string, key: string, query: Query = {}, pageSize = 200, max = 10_000): AsyncGenerator<T> {
    let offset = 0;
    let seen = 0;
    for (;;) {
      const page: any = await this.get(path, { ...query, limit: pageSize, offset });
      const rows: T[] = page?.[key] ?? [];
      for (const r of rows) {
        yield r;
        if (++seen >= max) return;
      }
      offset += rows.length;
      if (!rows.length || offset >= (page?.total ?? 0)) return;
    }
  }
}

export class PostOrderClient extends BaseClient {
  protected authHeader(t: string) {
    return `IAF ${t}`;
  }
  protected extraHeaders() {
    return { "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" };
  }
}

export interface StoreClients {
  trading: TradingClient;
  sell: SellClient;
  postOrder: PostOrderClient;
}

/**
 * The account's access-token getter (refreshed with the scopes it granted). When eBay refuses the saved
 * connection, the store is marked so the app shows "Reconnect eBay". The mark is tied to the refresh token that
 * failed: a job still holding the old token after a reconnect can't flag the new connection.
 */
export function storeToken(store: StoreDocument): () => Promise<string> {
  const enc = store.auth.refreshTokenEnc;
  const refresh = decrypt(enc);
  let marked = !!store.auth.rejectedAt;
  return async () => {
    try {
      const token = await userAccessToken(String(store._id), refresh, store.auth.scopes);
      if (marked) {
        marked = false;
        await Store.updateOne({ _id: store._id, "auth.refreshTokenEnc": enc }, { $unset: { "auth.rejectedAt": "", "auth.rejectedError": "" } }).catch(
          (err) => logger.warn("could not clear the store's rejected-connection mark", err),
        );
      }
      return token;
    } catch (e) {
      if (e instanceof ConnectionRejected && !marked) {
        marked = true;
        await Store.updateOne(
          { _id: store._id, "auth.refreshTokenEnc": enc, "auth.rejectedAt": null },
          { $set: { "auth.rejectedAt": new Date(), "auth.rejectedError": e.message.slice(0, 500) } },
        ).catch((err) => logger.warn("could not mark the store's eBay connection as rejected", err));
      }
      throw e;
    }
  };
}

/** All API clients for one connected account. */
export function clientsFor(store: StoreDocument): StoreClients {
  const token = storeToken(store);
  return {
    trading: new TradingClient(token, store.siteId),
    sell: new SellClient(token, store.marketplaceId || "EBAY_US"),
    postOrder: new PostOrderClient(token),
  };
}
