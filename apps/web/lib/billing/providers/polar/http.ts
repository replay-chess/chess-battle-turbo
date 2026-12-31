// A small fetch client for the Polar REST API (no SDK: one pinned API version, our own timeouts and retry rules, and a
// base URL the local e2e fake can replace in test builds). Every request:
//   - carries `Authorization: Bearer <token>` and `Polar-Version: <POLAR_API_VERSION>` (polar-api-notes §1);
//   - is bounded by a timeout (AbortSignal), default 5 s;
//   - is retried once only when it is a GET and the failure is a timeout, a network error, a 5xx or a 429 whose
//     Retry-After is ≤ 2 s, or a DELETE whose connection failed before any response (a reused keep-alive socket the
//     server had closed); never a POST or PATCH (Polar has no idempotency keys, a retried POST could refund twice).
//     `retry: false` (the webhook's calls: the provider's 10 s answer window) turns the retry off;
//   - a connection failure carries the runtime's error code (`UND_ERR_SOCKET`, `ECONNRESET`) as the error's code, for
//     the logs (never the message or the URL);
//   - maps failures to BillingProviderError (kind + status + Polar's error name), never echoing a response body (it can
//     hold names and emails) into an error message or a log.
import { BillingProviderError, type CallOptions } from "../types";
import { POLAR_API_VERSION } from "./info";

export const DEFAULT_TIMEOUT_MS = 5_000;
/** The checkout create is a click the member waits on (the first one also creates the customer). */
export const CHECKOUT_CREATE_TIMEOUT_MS = 12_000;
const MAX_RETRY_AFTER_SEC = 2;

export type HttpConfig = { baseUrl: string; accessToken: string; fetchImpl?: typeof fetch };

export type RequestOptions = CallOptions & {
  query?: Record<string, string | number | boolean | readonly string[] | undefined | null>;
  body?: unknown;
  /** Read the body as JSON (default) or return nothing (204). */
  expect?: "json" | "none";
};

function buildUrl(base: string, path: string, query?: RequestOptions["query"]): string {
  const url = new URL(`${base}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else url.searchParams.set(k, String(v));
  }
  return url.toString();
}

function retryAfterSec(res: Response): number | null {
  const raw = res.headers.get("retry-after");
  if (!raw) return null;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/**
 * Polar's error name, plus — for a 422 — the request fields it refused (`RequestValidationError:customer_email`). Only
 * names: never the message or the input values (they can echo an email).
 */
async function errorName(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown; detail?: unknown };
    const name = typeof body?.error === "string" && /^[A-Za-z]{1,64}$/.test(body.error) ? body.error : null;
    if (res.status !== 422 || !Array.isArray(body?.detail)) return name;
    const fields = new Set<string>();
    for (const d of body.detail as { loc?: unknown }[]) {
      const last = Array.isArray(d?.loc) ? d.loc[d.loc.length - 1] : null;
      if (typeof last === "string" && /^[a-z_]{1,40}$/.test(last)) fields.add(last);
    }
    return `${name ?? "RequestValidationError"}${fields.size ? `:${[...fields].sort().join(",")}` : ""}`.slice(0, 120);
  } catch {
    return null;
  }
}

async function toError(res: Response): Promise<BillingProviderError> {
  const code = await errorName(res);
  const s = res.status;
  if (s === 429) return new BillingProviderError("provider rate limit", "rate_limited", s, code, retryAfterSec(res));
  if (s === 404) return new BillingProviderError("provider object not found", "not_found", s, code);
  if (s === 401 || (s === 403 && code !== "AlreadyCanceledSubscription" && code !== "RefundedAlready" && code !== "InactiveSubscription")) {
    return new BillingProviderError("provider refused the credentials or scope", "unauthorized", s, code);
  }
  if (s >= 500) return new BillingProviderError("provider unavailable", "unavailable", s, code);
  return new BillingProviderError(`provider rejected the request (${s}${code ? ` ${code}` : ""})`, "rejected", s, code);
}

/** The runtime's code of a failed connection (`fetch failed` → cause.code), when it is a short code token. */
export function connectionCode(err: unknown): string | null {
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : null;
}

/** A failure before any response arrived (the request may never have reached the provider). */
function beforeResponse(err: unknown): boolean {
  return err instanceof BillingProviderError && err.kind === "unavailable" && err.status === null;
}

function isRetryable(err: unknown): boolean {
  if (err instanceof BillingProviderError) {
    if (err.kind === "unavailable" || err.kind === "timeout") return true;
    return err.kind === "rate_limited" && (err.retryAfterSec ?? 0) <= MAX_RETRY_AFTER_SEC;
  }
  return false;
}

export function createHttp(config: HttpConfig) {
  const doFetch = config.fetchImpl ?? fetch;

  async function once<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const signals = [AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])];
    let res: Response;
    try {
      res = await doFetch(buildUrl(config.baseUrl, path, options.query), {
        method,
        headers: {
          authorization: `Bearer ${config.accessToken}`,
          "polar-version": POLAR_API_VERSION,
          accept: "application/json",
          ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
          "user-agent": "replay-chess-billing/1",
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.any(signals),
        redirect: "error",
        cache: "no-store",
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new BillingProviderError("provider timed out", "timeout");
      // No response at all (status null): the connection failed. Only the cause's code is kept.
      throw new BillingProviderError("provider unreachable", "unavailable", null, connectionCode(err));
    }
    if (!res.ok) throw await toError(res);
    if (options.expect === "none" || res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch {
      throw new BillingProviderError("provider answered without JSON", "bad_response", res.status);
    }
  }

  async function request<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, options: RequestOptions = {}): Promise<T> {
    try {
      return await once<T>(method, path, options);
    } catch (err) {
      if (options.retry === false) throw err;
      const again = method === "GET" ? isRetryable(err) : method === "DELETE" && beforeResponse(err);
      if (!again) throw err;
      const wait = err instanceof BillingProviderError && err.retryAfterSec ? err.retryAfterSec * 1000 : 250;
      await new Promise((r) => setTimeout(r, wait));
      return once<T>(method, path, options);
    }
  }

  return { request };
}

export type PolarHttp = ReturnType<typeof createHttp>;
