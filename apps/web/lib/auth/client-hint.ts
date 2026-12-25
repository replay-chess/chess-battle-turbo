/**
 * The client-side auth hint (P8 plan D8-21; P11 plan D3 "signed-in hint on static pages without a request"). Pure: it
 * reads a `document.cookie` string and a clock, never fetches and never loads clerk-js, so a static public page can
 * tell a signed-out visitor from a member after hydration without a network round trip.
 *
 * Inputs (Clerk's own cookies, readable by JavaScript):
 * - `__client_uat` (or the suffixed `__client_uat_<suffix>` form): the "client updated at" second. `> 0` = signed in.
 * - `__session` (or `__session_<suffix>`): the session JWT. Its payload is decoded (base64url), **never verified**: it
 *   only picks a label and an href. Every API still decides from the database (lib/auth/claims.ts, CDL §6.2). The
 *   `md` claim is the session template `{"md": "{{user.public_metadata}}"}` (lib/auth/claims.ts `RcPublicMetadata`);
 *   `ini` / `usn` (initials, username) are P11's planned claims and are read when present.
 *
 * Visitor kinds (plan §4 "Visitor kinds"): `out` signed out; `none` signed in, never subscribed (`!md.entitled &&
 * !md.lapsed`, also when the claim is missing or unreadable, so a signed-in visitor never sees the sign-up CTA);
 * `lapsed` (`md.lapsed`); `member` when the member routes would open for them (./member-access.ts, the route's own
 * rule: `md.entitled`, an admin, or anyone signed in while this build's paywall is off; fix-r23 A).
 *
 * Shared with P11 (interface-check §6: "first to merge creates"). P11 calls its module `lib/auth/auth-hint.ts`; it can
 * re-export this one or extend it. Keep it dependency-free: it is in every public island's chunk.
 */
import type { RcPublicMetadata } from "./claims";
import { BUILD_PAYWALL_ON, hasMemberAccess } from "./member-access";

export type VisitorKind = "out" | "none" | "lapsed" | "member";

export const VISITOR_KINDS: readonly VisitorKind[] = ["out", "none", "lapsed", "member"];

export interface ClientHint {
  kind: VisitorKind;
  signedIn: boolean;
  /** The decoded `md` claim, or null when there is no readable session token. */
  md: Partial<RcPublicMetadata> | null;
  /** `ini` claim (P11), else null. */
  initials: string | null;
  /** `usn` claim (P11), else null. */
  username: string | null;
  /** The session token's `exp` (seconds), or null when there is none. */
  exp: number | null;
  /** True when there is a session token and `exp` is in the past (the hint is still used for display). */
  expired: boolean;
}

export const SIGNED_OUT_HINT: ClientHint = Object.freeze({
  kind: "out",
  signedIn: false,
  md: null,
  initials: null,
  username: null,
  exp: null,
  expired: false,
}) as ClientHint;

/** `name=value` pairs of a cookie header / `document.cookie` (values URI-decoded when they decode). */
export function parseCookies(cookie: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of String(cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep the raw value
    }
    if (name && !out.has(name)) out.set(name, value);
  }
  return out;
}

/** Values of `base` and `base_<suffix>` (Clerk's suffixed cookie names), suffixed first. */
function cookieFamily(cookies: Map<string, string>, base: string): string[] {
  const suffixed: string[] = [];
  let plain: string | undefined;
  for (const [name, value] of cookies) {
    if (name === base) plain = value;
    else if (name.startsWith(`${base}_`)) suffixed.push(value);
  }
  return plain === undefined ? suffixed : [...suffixed, plain];
}

function base64UrlDecode(segment: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) return null;
  const b64 = segment.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((segment.length + 3) % 4);
  try {
    const binary = atob(b64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** The payload of a compact JWT, decoded without verification; null when it is not one. */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  const json = base64UrlDecode(parts[1]);
  if (json === null) return null;
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const shortString = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null;

function mdOf(payload: Record<string, unknown>): Partial<RcPublicMetadata> | null {
  const md = payload.md;
  if (!md || typeof md !== "object" || Array.isArray(md)) return null;
  const m = md as Record<string, unknown>;
  const out: Partial<RcPublicMetadata> = {};
  if (typeof m.entitled === "boolean") out.entitled = m.entitled;
  if (typeof m.lapsed === "boolean") out.lapsed = m.lapsed;
  if (typeof m.onboarded === "boolean") out.onboarded = m.onboarded;
  if (typeof m.trialUsed === "boolean") out.trialUsed = m.trialUsed;
  if (m.role === "ADMIN" || m.role === "USER") out.role = m.role;
  if (m.v === 1) out.v = 1;
  return out;
}

/**
 * Kind from the claim: member access wins (entitled, admin, or the paywall off), then lapsed; a signed-in visitor
 * without a readable claim is `none` (or `member` while the paywall is off: the route opens for anyone signed in).
 */
export function kindOf(signedIn: boolean, md: Partial<RcPublicMetadata> | null, paywall: boolean = BUILD_PAYWALL_ON): VisitorKind {
  if (!signedIn) return "out";
  if (hasMemberAccess({ entitled: md?.entitled === true, admin: md?.role === "ADMIN", paywall })) return "member";
  if (md?.lapsed === true) return "lapsed";
  return "none";
}

/**
 * Reads the hint from a cookie string at `nowSec` (Unix seconds). Signed in iff some `__client_uat*` is a positive
 * integer. Of several `__session*` tokens the newest (`iat`) wins. Never throws.
 */
export function readClientHint(cookie: string, nowSec: number, paywall: boolean = BUILD_PAYWALL_ON): ClientHint {
  const cookies = parseCookies(cookie);
  const signedIn = cookieFamily(cookies, "__client_uat").some((v) => /^\d+$/.test(v) && Number(v) > 0);
  if (!signedIn) return SIGNED_OUT_HINT;
  let best: Record<string, unknown> | null = null;
  for (const token of cookieFamily(cookies, "__session")) {
    const payload = decodeJwtPayload(token);
    if (!payload) continue;
    if (!best || (num(payload.iat) ?? 0) > (num(best.iat) ?? 0)) best = payload;
  }
  const md = best ? mdOf(best) : null;
  const exp = best ? num(best.exp) : null;
  return {
    kind: kindOf(true, md, paywall),
    signedIn: true,
    md,
    initials: best ? shortString(best.ini, 3) : null,
    username: best ? shortString(best.usn, 40) : null,
    exp,
    expired: exp !== null && exp <= nowSec,
  };
}

/** The hint for this tab (signed out on the server, where there is no `document`). */
export function currentClientHint(nowMs: number = Date.now()): ClientHint {
  if (typeof document === "undefined") return SIGNED_OUT_HINT;
  return readClientHint(document.cookie, Math.floor(nowMs / 1000));
}

/** Window event fired after something refreshed the session cookie (fresh-token.ts), so hint readers re-read it. */
export const CLIENT_HINT_EVENT = "rc:client-hint";
