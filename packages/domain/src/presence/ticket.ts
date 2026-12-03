// Presence tickets (phase-10 plan D8, §7.4, §8.8): `GET /api/players/{u}/me` (and the profile RSC) signs one for a
// target the viewer may watch; the socket server verifies it on `presence:watch` with no database read. Same key ring
// as the socket token (SOCKET_TOKEN_SECRET, "kid:base64[,kid:base64]", the first entry signs, every listed kid
// verifies; parse it with `parseSocketKeyRing` of @repo/contracts/socket/token), told apart by `typ: "presence"`.
//
// The claims follow the contract (`PresenceTicketClaims` of CT/socket/presence.ts: `typ`, `w` = watcher userRef, `t` =
// target userRef, `exp` in unix seconds); the plan's sketch called them `sub`/`tgt`. The payload also carries `v: 1`
// and the signing `kid` (the socket token's layout), which the contract's non-strict schema admits.
//
//   wire: base64url(JSON({ v:1, typ:"presence", kid, w, t, exp })) + "." +
//         base64url(HMAC_SHA256(SOCKET_TOKEN_SECRET[kid], <first part>))
//
// A socket token never verifies as a ticket (no `typ`) and a ticket never verifies as a socket token (its strict
// claims need `v: 2`, `iat`, `env`, …), although both use the same ring.
//
// Lives in @repo/domain so the web (signer) and the socket server (verifier) share one implementation; the web path
// `WEB/lib/presence/ticket.ts` re-exports it. Server-only by nature (node:crypto).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { KeyRing } from "@repo/contracts/internal/auth";
import type { PresenceTicketClaims as ContractClaims } from "@repo/contracts/socket/presence";

/** Ten minutes (§7.4; = CT/socket/presence.ts `PRESENCE_TICKET_TTL_SEC`, the unit test asserts they agree). */
export const PRESENCE_TICKET_TTL_SEC = 600;
/** The contract's ticket length cap (`PRESENCE_TICKET_MAX_CHARS`). */
export const PRESENCE_TICKET_MAX_CHARS = 400;
/** The client refetches PLY-7 when its ticket has less than this long to live (the contract's 9-minute refresh). */
export const PRESENCE_TICKET_REFRESH_BEFORE_MS = 60_000;

/** A user referenceId (= CT/http/common.ts `Ref`, a cuid; the unit test asserts they agree). */
const REF_RE = /^c[a-z0-9]{20,31}$/;
const KID_RE = /^[a-z0-9]{1,8}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** HMAC-SHA256 in base64url without padding. */
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;

/** The signed payload: the contract's claims plus the layout fields `v` and `kid`. */
export type PresenceTicketClaims = ContractClaims & { v: 1; kid: string };

function sign(key: Buffer, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("base64url");
}

/** Signs a ticket for watcher `w` to watch target `t` with the ring's signing kid. Throws on an empty ring or bad refs. */
export function signPresenceTicket(
  input: { watcher: string; target: string; now: Date; ttlSec?: number },
  ring: KeyRing,
): string {
  const kid = ring.signingKid;
  const key = kid ? ring.keys.get(kid) : undefined;
  if (!kid || !key) throw new Error("signPresenceTicket: no signing key (SOCKET_TOKEN_SECRET)");
  if (!REF_RE.test(input.watcher) || !REF_RE.test(input.target)) throw new RangeError("signPresenceTicket: bad ref");
  if (input.watcher === input.target) throw new RangeError("signPresenceTicket: a member does not watch themselves");
  const ttl = input.ttlSec ?? PRESENCE_TICKET_TTL_SEC;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > PRESENCE_TICKET_TTL_SEC) {
    throw new RangeError("signPresenceTicket: lifetime must be within (0, 600] s");
  }
  const claims: PresenceTicketClaims = {
    v: 1,
    typ: "presence",
    kid,
    w: input.watcher,
    t: input.target,
    exp: Math.floor(input.now.getTime() / 1000) + ttl,
  };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${payload}.${sign(key, payload)}`;
}

export type PresenceTicketFailure =
  | "malformed"
  | "unknown_kid"
  | "bad_signature"
  | "wrong_type"
  | "expired"
  | "too_long_lived"
  | "wrong_watcher"
  | "wrong_target";

export type PresenceTicketVerification = { ok: true; claims: PresenceTicketClaims } | { ok: false; reason: PresenceTicketFailure };

/**
 * Verifies a ticket presented by the socket user `watcher` (from the socket token, never from the client) for the
 * `target` named next to it in `presence:watch`. Never throws. An invalid or expired ticket is ignored by
 * `presence:watch` (that target is left out of the ack); the reason is for metrics only.
 */
export function verifyPresenceTicket(
  ticket: unknown,
  ring: KeyRing,
  expect: { watcher: string; target?: string; now: Date },
): PresenceTicketVerification {
  if (typeof ticket !== "string" || ticket.length === 0 || ticket.length > PRESENCE_TICKET_MAX_CHARS) {
    return { ok: false, reason: "malformed" };
  }
  const parts = ticket.split(".");
  if (parts.length !== 2 || !B64URL_RE.test(parts[0]!) || !SIG_RE.test(parts[1]!)) return { ok: false, reason: "malformed" };
  const [payload, sig] = parts as [string, string];
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  // The kid is read before the signature check only to pick the key; nothing else is trusted until it verifies.
  const kid = raw && typeof raw === "object" ? (raw as { kid?: unknown }).kid : undefined;
  const key = typeof kid === "string" ? ring.keys.get(kid) : undefined;
  if (!key) return { ok: false, reason: "unknown_kid" };
  const want = Buffer.from(sign(key, payload), "base64url");
  const got = Buffer.from(sig, "base64url");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "bad_signature" };
  if (!isClaims(raw)) return { ok: false, reason: (raw as { typ?: unknown }).typ !== "presence" ? "wrong_type" : "malformed" };
  const nowSec = Math.floor(expect.now.getTime() / 1000);
  if (raw.exp <= nowSec) return { ok: false, reason: "expired" };
  if (raw.exp - nowSec > PRESENCE_TICKET_TTL_SEC) return { ok: false, reason: "too_long_lived" };
  if (raw.w !== expect.watcher) return { ok: false, reason: "wrong_watcher" };
  if (expect.target !== undefined && raw.t !== expect.target) return { ok: false, reason: "wrong_target" };
  return { ok: true, claims: raw };
}

function isClaims(value: unknown): value is PresenceTicketClaims {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    c.v === 1 &&
    c.typ === "presence" &&
    typeof c.kid === "string" &&
    KID_RE.test(c.kid) &&
    typeof c.w === "string" &&
    REF_RE.test(c.w) &&
    typeof c.t === "string" &&
    REF_RE.test(c.t) &&
    typeof c.exp === "number" &&
    Number.isInteger(c.exp) &&
    c.exp >= 0
  );
}

/** True when a ticket should be refreshed (less than a minute of its ten left, i.e. older than nine minutes). */
export function presenceTicketNeedsRefresh(claims: Pick<PresenceTicketClaims, "exp">, now: Date): boolean {
  return claims.exp * 1000 - now.getTime() < PRESENCE_TICKET_REFRESH_BEFORE_MS;
}
