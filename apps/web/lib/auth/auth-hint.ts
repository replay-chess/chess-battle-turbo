// The signed-in hint for static pages (phase-11 plan D3, §4.0 `AuthHint`, §12.1 `auth-hint.test.ts`). Owner WP0-SHELL.
//
// Static marketing pages render the same HTML for everyone and load no clerk-js (D2), so their header asks the
// browser's cookies, never the server and never Clerk:
// - Clerk's non-HttpOnly `__client_uat` cookie holds the time of the last sign-in (seconds) and `0` when signed out.
//   Clerk names it `__client_uat_<suffix>` (the suffix comes from the publishable key) next to the plain name; when a
//   suffixed cookie exists only the suffixed ones count, so a stale plain cookie of another instance on the same host
//   (localhost) never decides. Signed in = a value > 0.
// - `__session` (or `__session_<suffix>`, same preference) is the short-lived session JWT, also readable by script.
//   Its payload is decoded, NOT verified, for two display-only claims the session token template adds: `ini` (the
//   viewer's initials) and `usn` (the username). An expired token still decodes: the header only draws initials.
// Recorded names (WP0 spike on the Clerk development instance, 2026-11-19, Chromium and WebKit): Clerk sets all four of
// `__client_uat`, `__client_uat_<suffix>`, `__session`, `__session_<suffix>` (an 8-character suffix derived from the
// publishable key), so the suffixed pair is the one read.
//
// Never use the hint for access: it is a hint for drawing the right chrome without a flash. Pages that draw two
// chromes (the root 404) also inline AUTH_HINT_SCRIPT in <head>, which sets `html[data-rc-auth="in"|"out"]` before
// the first paint with the same rule (auth-hint.test.ts runs the script against the function).

export const CLIENT_UAT_COOKIE = "__client_uat";
export const SESSION_COOKIE = "__session";

export type AuthHint = {
  signedIn: boolean;
  /** `ini` claim: up to two letters, upper case; null when absent or malformed. */
  initials: string | null;
  /** `usn` claim; null when absent or malformed. */
  username: string | null;
};

export const SIGNED_OUT: AuthHint = Object.freeze({ signedIn: false, initials: null, username: null });

/** `a=1; b=2` → Map (first occurrence of a name wins, as the browser sends the most specific first). */
export function parseCookies(cookieString: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (cookieString ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || out.has(name)) continue;
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep the raw value
    }
    out.set(name, value);
  }
  return out;
}

/** The values of `base` and `base_<suffix>` cookies, the suffixed ones only when at least one exists. */
export function clerkCookieValues(cookies: Map<string, string>, base: string): string[] {
  const suffixed: string[] = [];
  let plain: string | undefined;
  for (const [name, value] of cookies) {
    if (name === base) plain = value;
    else if (name.startsWith(`${base}_`) && name.length > base.length + 1) suffixed.push(value);
  }
  if (suffixed.length) return suffixed;
  return plain === undefined ? [] : [plain];
}

function signedInFrom(values: readonly string[]): boolean {
  return values.some((v) => /^\d+$/.test(v) && Number(v) > 0);
}

/** base64url → string (no padding needed); null when it is not base64url. */
function base64UrlDecode(input: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) return null;
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  try {
    const binary = atob(b64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** The payload of a JWT, decoded and NOT verified (display only). Null for anything that is not a 3-part JWT. */
export function decodeJwtPayload(token: string | null | undefined): Record<string, unknown> | null {
  const parts = (token ?? "").split(".");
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

const INITIALS = /^[\p{L}\p{N}]{1,2}$/u;
const USERNAME = /^[A-Za-z0-9_.-]{1,40}$/;

/** The hint for a `document.cookie` string. */
export function authHintFromCookies(cookieString: string | null | undefined): AuthHint {
  const cookies = parseCookies(cookieString);
  if (!signedInFrom(clerkCookieValues(cookies, CLIENT_UAT_COOKIE))) return SIGNED_OUT;
  let initials: string | null = null;
  let username: string | null = null;
  for (const token of clerkCookieValues(cookies, SESSION_COOKIE)) {
    const payload = decodeJwtPayload(token);
    if (!payload) continue;
    if (typeof payload.ini === "string" && INITIALS.test(payload.ini.trim())) initials = payload.ini.trim().toUpperCase();
    if (typeof payload.usn === "string" && USERNAME.test(payload.usn)) username = payload.usn;
    break;
  }
  return { signedIn: true, initials, username };
}

/**
 * The pre-paint script (≈ 450 bytes; inline in <head> on pages with two chromes): `html[data-rc-auth]` = "in" when
 * a `__client_uat` cookie (suffixed ones preferred, as above) is > 0, else "out". Never throws.
 */
export const AUTH_HINT_SCRIPT =
  '(function(){try{var c=document.cookie.split(";"),s=[],p=null,i=0,k,v,q;for(;i<c.length;i++){q=c[i].indexOf("=");if(q<1)continue;k=c[i].slice(0,q).trim();v=c[i].slice(q+1).trim();if(k=="__client_uat"){if(p===null)p=v}else if(k.indexOf("__client_uat_")==0&&k.length>13)s.push(v)}if(!s.length&&p!==null)s=[p];var o="out";for(i=0;i<s.length;i++)if(/^\\d+$/.test(s[i])&&+s[i]>0)o="in";document.documentElement.setAttribute("data-rc-auth",o)}catch(e){}})()';
