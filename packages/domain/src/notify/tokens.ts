// Signed tokens of the P10 notification links (phase-10 plan §7.3 ME-17, ME-18; §11.2): the one-click unsubscribe
// token in every bulk email and the push-click signature in every push payload. HMAC-SHA256 with an injected key (or
// key list: the first signs, any verifies, so a secret can rotate), compared in constant time. Server-only by nature
// (node:crypto): the worker signs, the web verifies.
//
//   unsubscribe: base64url("<userRef>.<kind>.<exp>") + "." + base64url(HMAC(UNSUBSCRIBE_SECRET, base64url(payload)))
//   push click:  base64url(HMAC(PUSH_CLICK_SECRET, "<notificationRef>"))
import { createHmac, timingSafeEqual } from "node:crypto";
import { UNSUBSCRIBE_KINDS, UNSUBSCRIBE_TOKEN_TTL_SEC, type UnsubscribeKind } from "@repo/contracts/http/notifications.plain";

export type TokenKey = string | Uint8Array;
export type TokenKeys = TokenKey | readonly TokenKey[];

const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** Tokens longer than this are refused before any work. */
export const MAX_TOKEN_CHARS = 300;

function keyList(keys: TokenKeys): TokenKey[] {
  const list: TokenKey[] = typeof keys === "string" || keys instanceof Uint8Array ? [keys] : [...keys];
  const usable = list.filter((k) => (typeof k === "string" ? k.length > 0 : k.byteLength > 0));
  if (usable.length === 0) throw new Error("tokens: no signing key configured");
  return usable;
}

function hmac(key: TokenKey, data: string): Buffer {
  const k = typeof key === "string" ? Buffer.from(key, "utf8") : Buffer.from(key);
  return createHmac("sha256", k).update(data, "utf8").digest();
}

/** Constant-time comparison of two base64url signatures (false on any length or encoding mismatch). */
export function safeEqualSig(a: string, b: string): boolean {
  if (!B64URL_RE.test(a) || !B64URL_RE.test(b)) return false;
  const x = Buffer.from(a, "base64url");
  const y = Buffer.from(b, "base64url");
  if (x.length !== y.length || x.length === 0) return false;
  return timingSafeEqual(x, y);
}

function verifySig(keys: TokenKeys, data: string, sig: string): boolean {
  let ok = false;
  // Every key is tried (no early exit), so the timing does not reveal which key matched.
  for (const key of keyList(keys)) ok = safeEqualSig(hmac(key, data).toString("base64url"), sig) || ok;
  return ok;
}

// ── Unsubscribe (ME-17) ──────────────────────────────────────────────────────────────────────────────────────────
export function signUnsubscribeToken(
  input: { userRef: string; kind: UnsubscribeKind; now: Date; ttlSec?: number },
  keys: TokenKeys,
): string {
  if (!REF_RE.test(input.userRef)) throw new RangeError("signUnsubscribeToken: bad userRef");
  if (!(UNSUBSCRIBE_KINDS as readonly string[]).includes(input.kind)) throw new RangeError("signUnsubscribeToken: bad kind");
  const exp = Math.floor(input.now.getTime() / 1000) + (input.ttlSec ?? UNSUBSCRIBE_TOKEN_TTL_SEC);
  const payload = Buffer.from(`${input.userRef}.${input.kind}.${exp}`, "utf8").toString("base64url");
  return `${payload}.${hmac(keyList(keys)[0]!, payload).toString("base64url")}`;
}

export type UnsubscribeVerification =
  | { ok: true; userRef: string; kind: UnsubscribeKind; exp: number }
  | { ok: false; reason: "malformed" | "bad_signature" | "expired" };

/** Any failure answers 410 `gone` ("This link has expired."); the reason is for logs only. */
export function verifyUnsubscribeToken(
  token: string | null | undefined,
  keys: TokenKeys,
  now: Date,
): UnsubscribeVerification {
  if (!token || token.length > MAX_TOKEN_CHARS) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 2 || !B64URL_RE.test(parts[0]!) || !B64URL_RE.test(parts[1]!)) return { ok: false, reason: "malformed" };
  const [payload, sig] = parts as [string, string];
  if (!verifySig(keys, payload, sig)) return { ok: false, reason: "bad_signature" };
  const fields = Buffer.from(payload, "base64url").toString("utf8").split(".");
  if (fields.length !== 3) return { ok: false, reason: "malformed" };
  const [userRef, kind, expRaw] = fields as [string, string, string];
  const exp = Number(expRaw);
  if (!REF_RE.test(userRef) || !(UNSUBSCRIBE_KINDS as readonly string[]).includes(kind) || !Number.isInteger(exp)) {
    return { ok: false, reason: "malformed" };
  }
  if (exp * 1000 <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, userRef, kind: kind as UnsubscribeKind, exp };
}

// ── Push click (ME-18) ───────────────────────────────────────────────────────────────────────────────────────────
export function signPushClick(notificationRef: string, keys: TokenKeys): string {
  if (!REF_RE.test(notificationRef)) throw new RangeError("signPushClick: bad notification ref");
  return hmac(keyList(keys)[0]!, notificationRef).toString("base64url");
}

export function verifyPushClick(
  notificationRef: string | null | undefined,
  sig: string | null | undefined,
  keys: TokenKeys,
): boolean {
  if (!notificationRef || !sig || !REF_RE.test(notificationRef) || sig.length > MAX_TOKEN_CHARS) return false;
  return verifySig(keys, notificationRef, sig);
}
