// Worker → web internal calls (phase-10 plan §7.1 INT-P1…P3; CT/internal/account.ts ACCOUNT_INTERNAL_PATHS): the
// analysis worker signs these with its OWN HMAC key (kid `wk`, `signInternal()` of @repo/contracts/internal/auth), so
// the web needs no static token shared with the worker. The web's INTERNAL_API_SECRET ring holds the worker's `wk` key
// for this (owner action: append `wk:<the worker's key>` to the web's ring); only `wk` is accepted here, only on the
// route ids below.
//
// Two stages, because route() checks internal auth before it reads the body:
//   1. `workerSignedHeadersOk(headers, env, nowMs)` (sync, from lib/auth/internal.ts verifyInternalRequest): the three
//      headers are present and well-formed, the kid is `wk`, the timestamp is fresh and the ring holds a `wk` key.
//   2. `requireWorkerSignature(ctx, body)` (the handler's first line): the full HMAC over METHOD, path and the body
//      bytes. The worker sends exactly `JSON.stringify(body)`, so the parsed body re-serialised is the signed text; a
//      body sent with other spacing fails closed (401), never open. A replayed signature is refused (in-memory guard).
import {
  HEADER_KID,
  HEADER_SIG,
  HEADER_TS,
  INTERNAL_MAX_SKEW_SEC,
  ReplayGuard,
  parseKeyRing,
  restrictKeyRing,
  verifyInternal,
  type KeyRing,
} from "@repo/contracts/internal/auth";
import { ApiError } from "@/lib/api/api-error";

type Env = Readonly<Record<string, string | undefined>>;

/** The kid the worker signs with. */
export const WORKER_KID = "wk";

/** The internal route ids that accept a worker signature (P10: the purge steps, the pause edge, the customer sync). */
export const WORKER_SIGNED_ROUTE_IDS: ReadonlySet<string> = new Set([
  "internal.accountPurge",
  "internal.billing.pauseEdge",
  "internal.billing.customerSync",
]);

function workerRing(env: Env): KeyRing | null {
  try {
    const ring = restrictKeyRing(parseKeyRing(env.INTERNAL_API_SECRET), [WORKER_KID]);
    return ring.keys.has(WORKER_KID) ? ring : null;
  } catch {
    return null;
  }
}

/** Stage 1 (sync, no body): headers present, kid `wk`, a fresh timestamp, and a `wk` key in the ring. */
export function workerSignedHeadersOk(headers: Pick<Headers, "get">, env: Env, nowMs: number): boolean {
  if (headers.get(HEADER_KID) !== WORKER_KID) return false;
  const ts = headers.get(HEADER_TS);
  const sig = headers.get(HEADER_SIG);
  if (!ts || !sig || !/^\d{1,12}$/.test(ts) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(ts)) > INTERNAL_MAX_SKEW_SEC) return false;
  return workerRing(env) !== null;
}

const replay = new ReplayGuard();

/** Stage 2: the full signature over the request as sent. Throws 401 `unauthorized` otherwise. */
export function requireWorkerSignature(
  req: { headers: Pick<Headers, "get">; method: string; url: string },
  body: unknown,
  env: Env = process.env,
  nowMs: number = Date.now(),
): void {
  const ring = workerRing(env);
  if (!ring) throw new ApiError("unauthorized");
  const url = new URL(req.url);
  const result = verifyInternal({
    headers: req.headers,
    method: req.method,
    path: `${url.pathname}${url.search}`,
    body: body === undefined ? "" : JSON.stringify(body),
    keys: ring,
    nowMs,
    replay,
  });
  if (!result.ok) throw new ApiError("unauthorized");
}
