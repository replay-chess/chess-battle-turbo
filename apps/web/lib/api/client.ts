// api(): the one fetch wrapper for /api/* (plan §7.12, CDL §4.3).
//
//   const schema = process.env.NODE_ENV === "production" ? undefined : MeData;   // client code (lib/api/schema.ts)
//   const { data } = await api(endpoints.me, { schema, signal });
//
// - Throws ApiError for every failure: server codes from the envelope (or mapped from legacy bodies) and the
//   client-only codes network, timeout, offline, aborted, contract_mismatch.
// - 304s are handled by the browser HTTP cache (`private, no-cache` + ETag), so there is no ifNoneMatch option and
//   a query never receives `undefined` data.
// - The schema is parsed only when given, and it is only ever given in dev and test builds: the inline
//   NODE_ENV check in client code, devSchema() on dev-only pages (eslint.config.js enforces the two forms).
// - `fault` (dev/test only) asks the route wrapper to answer with a test status; production bundles drop it.
// - fix-r3 (lost requests): the route class's policy (./request-policy.ts) may start a HEDGED second attempt when no
//   response headers came within its first-byte deadline; the first answer wins, the other is aborted, never more than
//   two attempts, and only for requests that cannot apply twice. A request slower than SLOW_REQUEST_MS, or one that was
//   hedged, is reported (`slow_request`, consent-gated like every event) with the phase it reached.
import type { OkMeta } from "@repo/contracts/http/envelope";
import { onlineManager } from "@tanstack/react-query";
import type { z } from "zod";
import { ApiError, getApiErrorDeps, toApiError, type SlowRequestReport } from "./errors";
import { unwrapLegacy } from "./legacy";
import { hedgeDelayMs, reachMsOf, requestPolicy, SLOW_REQUEST_MS } from "./request-policy";

export const DEFAULT_TIMEOUT_MS = 15_000;

export type ApiMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export type ApiQuery = Record<string, string | number | boolean | null | undefined>;
export type ApiFault = 401 | 402 | 429 | 500 | 503;

export type ApiInit<S extends z.ZodType = z.ZodType<unknown>> = {
  /** `process.env.NODE_ENV === "production" ? undefined : Schema` (or devSchema() on dev pages): dev/test only. */
  schema?: S;
  method?: ApiMethod;
  query?: ApiQuery;
  body?: unknown;
  signal?: AbortSignal;
  /** Default 15 s; covers the response body too. */
  timeoutMs?: number;
  /** Sent as the Idempotency-Key header (stored server-side from P2). */
  idempotencyKey?: string;
  keepalive?: boolean;
  /** Dev/test only: header x-rc-fault plus a cache-busting __rcfault=<random>. Ignored in production builds. */
  fault?: ApiFault;
  /**
   * The hedge deadline: no response headers by then → the second attempt. Default: the route class's (./request-policy.ts;
   * null for requests that may not be sent twice). `null` turns it off for this call; a number is honoured only when
   * the route class allows a hedge at all.
   */
  hedgeAfterMs?: number | null;
  /** Called once when the hedged second attempt starts (e.g. "Still joining…"). */
  onHedge?: () => void;
};

export type ApiResult<T> = { data: T; meta?: OkMeta & Record<string, unknown> };

/** The build id the server's `upgrade_required` gate (P2) reads from x-rc-build. */
// fix-r22 D: NEXT_PUBLIC_BUILD_ID first, for deploys without git (a CLI `vercel deploy --prod` has no commit SHA); set it as
// a build env (inlined here) and a runtime env (the server's serverBuildId) to the same value.
export const BUILD_ID: string = process.env.NEXT_PUBLIC_BUILD_ID || process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA || "dev";

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
}

/** Appends the query (skipping null/undefined) and, for faults, a fresh `__rcfault`. */
export function buildUrl(path: string, query: ApiQuery | undefined, faultToken?: string): string {
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) params.append(k, String(v));
  }
  if (faultToken) params.set("__rcfault", faultToken);
  const search = params.toString();
  if (!search) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${search}`;
}

/** The path without its query, for error reports. */
const routeOf = (path: string) => path.split("?")[0] ?? path;

function reportContractMismatch(path: string, issues: unknown, requestId: string | undefined): void {
  getApiErrorDeps().capture.message("contract_mismatch", { route: routeOf(path), requestId, issues });
}

type Attempt = { n: 1 | 2; ctrl: AbortController; sentAt: number };
type Won = { res: Response; n: 1 | 2; headersAt: number };

export async function api<S extends z.ZodType = z.ZodType<unknown>>(
  path: string,
  init: ApiInit<S> = {},
): Promise<ApiResult<z.infer<S>>> {
  const method = init.method ?? "GET";
  const route = routeOf(path);
  if (method !== "GET" && !onlineManager.isOnline()) throw new ApiError({ status: 0, code: "offline", path: route });

  const headers: Record<string, string> = { Accept: "application/json", "x-rc-build": BUILD_ID };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;

  let faultToken: string | undefined;
  if (process.env.NEXT_PUBLIC_APP_ENV !== "production" && init.fault) {
    headers["x-rc-fault"] = String(init.fault);
    faultToken = randomToken();
  }
  const url = buildUrl(path, init.query, faultToken);
  const policy = requestPolicy(method, route, { idempotencyKey: init.idempotencyKey, keepalive: init.keepalive });
  const hedgeAfter = policy.firstByteMs === null || init.hedgeAfterMs === null ? null : (init.hedgeAfterMs ?? hedgeDelayMs(policy.firstByteMs));

  // One controller for the caller's signal and the timeout (AbortSignal.any is missing before Safari 17.4); each attempt
  // has its own, aborted with it (and the loser's alone once the other answered).
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (init.signal?.aborted) controller.abort();
  else init.signal?.addEventListener("abort", onCallerAbort, { once: true });

  const abortedError = () =>
    new ApiError({ status: 0, code: init.signal?.aborted && !timedOut ? "aborted" : "timeout", path: route });

  const startedAt = Date.now();
  const attempts: Attempt[] = [];
  let won: Won | null = null;
  let outcome: SlowRequestReport["outcome"] = "ok";
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);

  const send = (n: 1 | 2): Promise<Response> => {
    const ctrl = new AbortController();
    attempts.push({ n, ctrl, sentAt: Date.now() });
    if (controller.signal.aborted) ctrl.abort();
    else controller.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    return fetch(url, {
      method,
      headers: n === 1 ? headers : { ...headers, "x-rc-attempt": "2" },
      signal: ctrl.signal,
      keepalive: init.keepalive,
      credentials: "same-origin",
      body,
      // The second GET must not wait behind the first one's HTTP-cache entry.
      ...(n === 2 && method === "GET" ? { cache: "no-store" as const } : {}),
    });
  };

  /** The first attempt to answer with headers; a hedged second one when the first is silent or fails at once. */
  const firstAnswer = () =>
    new Promise<Won>((resolve, reject) => {
      let settled = false;
      let pending = 0;
      let hedged = false;
      let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(hedgeTimer);
        fn();
      };
      const launch = (n: 1 | 2) => {
        pending++;
        send(n).then(
          (res) => {
            pending--;
            if (settled) {
              attempts.find((a) => a.n === n)?.ctrl.abort(); // the loser's body is never read
              return;
            }
            for (const a of attempts) if (a.n !== n) a.ctrl.abort();
            finish(() => resolve({ res, n, headersAt: Date.now() - startedAt }));
          },
          (error: unknown) => {
            pending--;
            if (settled) return;
            // A first attempt that fails at once (a reset connection) starts the second without waiting for the deadline.
            if (!hedged && hedgeAfter !== null && !controller.signal.aborted && onlineManager.isOnline()) {
              clearTimeout(hedgeTimer);
              hedgeTimer = setTimeout(hedge, Math.round(Math.random() * 250));
              return;
            }
            if (pending === 0) finish(() => reject(error));
          },
        );
      };
      const hedge = () => {
        if (settled || hedged || controller.signal.aborted) return;
        hedged = true;
        try {
          init.onHedge?.();
        } catch {
          // The caller's notice never breaks the request.
        }
        launch(2);
      };
      launch(1);
      if (hedgeAfter !== null) hedgeTimer = setTimeout(hedge, hedgeAfter);
      controller.signal.addEventListener("abort", () => {
        if (pending === 0) finish(() => reject(new DOMException("aborted", "AbortError")));
      }, { once: true });
    });

  try {
    let res: Response;
    try {
      won = await firstAnswer();
      res = won.res;
    } catch {
      if (controller.signal.aborted) {
        outcome = timedOut ? "timeout" : "aborted";
        throw abortedError();
      }
      outcome = "network";
      throw new ApiError({ status: 0, code: onlineManager.isOnline() ? "network" : "offline", path: route });
    }

    const requestId = res.headers.get("x-request-id") ?? undefined;
    if (!res.ok) outcome = "http_error";
    if (res.status === 204 || res.status === 205) return { data: undefined as z.infer<S> };

    let json: unknown = null;
    try {
      const text = await res.text();
      json = text ? JSON.parse(text) : null;
    } catch {
      if (controller.signal.aborted) {
        outcome = timedOut ? "timeout" : "aborted";
        throw abortedError();
      }
      json = null; // non-JSON body (an HTML error page): the status decides
    }

    if (!res.ok) throw withPath(toApiError(res, json, requestId), route);

    const unwrapped = unwrapLegacy(json);
    if (!unwrapped.ok) throw withPath(toApiError({ status: 500, headers: res.headers }, unwrapped.body, requestId), route);

    if (init.schema) {
      const parsed = init.schema.safeParse(unwrapped.data);
      if (!parsed.success) {
        reportContractMismatch(path, parsed.error.issues, requestId);
        throw new ApiError({ status: res.status, code: "contract_mismatch", requestId, path: route });
      }
      return { data: parsed.data as z.infer<S>, meta: unwrapped.meta };
    }
    return { data: unwrapped.data as z.infer<S>, meta: unwrapped.meta };
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", onCallerAbort);
    const durationMs = Date.now() - startedAt;
    if (durationMs >= SLOW_REQUEST_MS || attempts.length > 1) {
      const report: SlowRequestReport = {
        path: route,
        method,
        cls: policy.cls,
        phase: won && won.headersAt < SLOW_REQUEST_MS ? "body_pending" : "no_headers",
        attempt: won?.n ?? (attempts.length > 1 ? 2 : 1),
        hedged: attempts.length > 1,
        hedgeWon: won?.n === 2,
        outcome,
        durationMs,
        reachMs: won ? reachMsOf(won.res.headers.get("server-timing"), attempts.find((a) => a.n === won!.n)?.sentAt ?? startedAt) : null,
      };
      try {
        getApiErrorDeps().telemetry.slowRequest?.(report);
      } catch {
        // Telemetry never breaks a request.
      }
    }
  }
}

function withPath(err: ApiError, path: string): ApiError {
  if (err.path) return err;
  return new ApiError({
    status: err.status,
    code: err.code,
    message: err.message,
    fields: err.fields,
    details: err.details,
    retryAfterSec: err.retryAfterSec,
    requestId: err.requestId,
    path,
  });
}
