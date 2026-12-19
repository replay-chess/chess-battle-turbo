// Socket → web internal calls (phase-12 plan §7.4 INT-9/10/11, D12-15; interface check §1.2): the socket server signs
// these with its OWN HMAC key (kid `ws`, `signInternal()` of @repo/contracts/internal/auth, the key it already signs its
// worker kicks with), so no static token is shared with the socket box. The web's INTERNAL_API_SECRET ring holds the
// socket's `ws` key for this (owner action: append `ws:<the socket's key>` to the web's ring); only `ws` is accepted
// here, only on the route ids below. Modelled on ./internal-worker.ts (P10's `wk`).
//
// Two stages, because route() checks internal auth before it reads the body:
//   1. `socketSignedHeadersOk(headers, env, nowMs)` (sync, from lib/auth/internal.ts verifyInternalRequest): the three
//      headers are present and well-formed, the kid is `ws`, the timestamp is fresh and the ring holds a `ws` key.
//   2. `requireSocketSignature(req, body)` (each handler's first line): the full HMAC over METHOD, path + query and the
//      body bytes. The socket sends exactly `JSON.stringify(body)` of a body whose keys are in the contract's order
//      (CT/internal/tournaments.ts), so the parsed body re-serialised is the signed text; a body sent with other
//      spacing or key order fails closed (401), never open. A replayed signature is refused (in-memory guard).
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

/** The kid the socket server signs with. */
export const SOCKET_KID = "ws";

/** The internal route ids that accept a socket signature (INT-9, INT-10, INT-11a, INT-11b). */
export const SOCKET_SIGNED_ROUTE_IDS: ReadonlySet<string> = new Set([
  "internal.tournaments.schedule",
  "internal.tournaments.pairings",
  "internal.tournaments.start",
  "internal.tournaments.finalize",
]);

function socketRing(env: Env): KeyRing | null {
  try {
    const ring = restrictKeyRing(parseKeyRing(env.INTERNAL_API_SECRET), [SOCKET_KID]);
    return ring.keys.has(SOCKET_KID) ? ring : null;
  } catch {
    return null;
  }
}

/** Stage 1 (sync, no body): headers present, kid `ws`, a fresh timestamp, and a `ws` key in the ring. */
export function socketSignedHeadersOk(headers: Pick<Headers, "get">, env: Env, nowMs: number): boolean {
  if (headers.get(HEADER_KID) !== SOCKET_KID) return false;
  const ts = headers.get(HEADER_TS);
  const sig = headers.get(HEADER_SIG);
  if (!ts || !sig || !/^\d{1,12}$/.test(ts) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(ts)) > INTERNAL_MAX_SKEW_SEC) return false;
  return socketRing(env) !== null;
}

const replay = new ReplayGuard();

/** Stage 2: the full signature over the request as sent. Throws 401 `unauthorized` otherwise. */
export function requireSocketSignature(
  req: { headers: Pick<Headers, "get">; method: string; url: string },
  body: unknown,
  env: Env = process.env,
  nowMs: number = Date.now(),
): void {
  const ring = socketRing(env);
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
