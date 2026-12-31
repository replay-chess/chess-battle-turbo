// The `rc_consent` cookie (phase-11 plan §8.5, D6, D7). Pure and dependency-free: it ships in the browser's
// instrumentation chunk, so it must not import zod or the contracts (cookie.test.ts checks the constants equal
// @repo/contracts/http/consent's).
//
//   rc_consent=v1:<a>:<r>:<m>:<unixSec>:<anonId>      a, r, m ∈ {0, 1}; anonId = 16 URL-safe characters
//
// The cookie is the client's source of truth. A different policy version, or anything malformed, reads as "no choice
// yet" (the bar shows again). It is readable by the client (not HttpOnly), SameSite=Lax, one year, Secure on https.

/** Policy version (consent_records.version). Equal to @repo/contracts/http/consent CONSENT_VERSION. */
export const CONSENT_VERSION = "v1";
/** Equal to @repo/contracts/http/consent CONSENT_COOKIE. */
export const CONSENT_COOKIE = "rc_consent";
/** One year. Equal to @repo/contracts/http/consent CONSENT_COOKIE_MAX_AGE_SEC. */
export const CONSENT_COOKIE_MAX_AGE_SEC = 31_536_000;
/** The anonymous device id kept in the cookie (contracts ConsentAnonId). */
export const ANON_ID_RE = /^[A-Za-z0-9_-]{16}$/;
const ANON_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

/** The three non-essential categories (essential is always on and never stored). */
export type ConsentChoice = { analytics: boolean; replay: boolean; marketing: boolean };

/** A parsed cookie. `at` is the choice time in Unix seconds. */
export type ConsentCookie = ConsentChoice & { v: typeof CONSENT_VERSION; at: number; anonId: string };

export const NO_CONSENT: Readonly<ConsentChoice> = Object.freeze({ analytics: false, replay: false, marketing: false });
/** "Accept all" (plan §5.3: marketing stays off, no ad tags exist). */
export const ACCEPT_ALL: Readonly<ConsentChoice> = Object.freeze({ analytics: true, replay: true, marketing: false });

const flag = (b: boolean) => (b ? "1" : "0");

/** `v1:1:1:0:1763560000:AbCdEfGhIjKlMnOp`. Throws on an invalid anonId or time (writers only). */
export function serializeConsent(c: ConsentCookie): string {
  if (!ANON_ID_RE.test(c.anonId)) throw new Error("serializeConsent: anonId must be 16 URL-safe characters");
  if (!Number.isInteger(c.at) || c.at < 0) throw new Error("serializeConsent: at must be whole Unix seconds");
  return [CONSENT_VERSION, flag(c.analytics), flag(c.replay), flag(c.marketing), String(c.at), c.anonId].join(":");
}

/** The cookie's value → the choice, or null (absent, malformed, or another policy version). */
export function parseConsent(value: string | null | undefined): ConsentCookie | null {
  if (!value) return null;
  let raw = value.trim();
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const parts = raw.split(":");
  if (parts.length !== 6) return null;
  const [v, a, r, m, at, anonId] = parts as [string, string, string, string, string, string];
  if (v !== CONSENT_VERSION) return null;
  if (![a, r, m].every((x) => x === "0" || x === "1")) return null;
  if (!/^\d{1,12}$/.test(at)) return null;
  if (!ANON_ID_RE.test(anonId)) return null;
  return { v: CONSENT_VERSION, analytics: a === "1", replay: r === "1", marketing: m === "1", at: Number(at), anonId };
}

/** The `rc_consent` value inside a `document.cookie` / `Cookie:` header string (the first one wins). */
export function consentValueFrom(cookieString: string | null | undefined): string | null {
  if (!cookieString) return null;
  for (const part of cookieString.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    if (part.slice(0, eq).trim() === CONSENT_COOKIE) return part.slice(eq + 1).trim();
  }
  return null;
}

/** Parses the consent out of a whole cookie string. */
export function readConsent(cookieString: string | null | undefined): ConsentCookie | null {
  return parseConsent(consentValueFrom(cookieString));
}

/** 16 URL-safe random characters from the platform CSPRNG (browser and Node). */
export function newAnonId(random: (bytes: Uint8Array) => Uint8Array = (b) => globalThis.crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(16));
  let out = "";
  for (const byte of bytes) out += ANON_ALPHABET[byte & 63];
  return out;
}

/** The cookie attributes (both the server's Set-Cookie and the client's document.cookie write). */
function attributes(secure: boolean): string {
  return `Max-Age=${CONSENT_COOKIE_MAX_AGE_SEC}; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** `Set-Cookie` header value (PUT /api/consent; not HttpOnly: the client reads it). */
export function consentSetCookie(c: ConsentCookie, opts: { secure: boolean }): string {
  return `${CONSENT_COOKIE}=${serializeConsent(c)}; ${attributes(opts.secure)}`;
}

/** The string to assign to `document.cookie` (written before the PUT, so the choice holds even offline). */
export function consentDocumentCookie(c: ConsentCookie, opts: { secure: boolean }): string {
  return consentSetCookie(c, opts);
}

/** Builds a cookie from a choice: keeps the device's anonId when there is one. */
export function consentCookieOf(
  choice: ConsentChoice,
  opts: { nowMs: number; anonId?: string | null; random?: (bytes: Uint8Array) => Uint8Array },
): ConsentCookie {
  const anonId = opts.anonId && ANON_ID_RE.test(opts.anonId) ? opts.anonId : newAnonId(opts.random);
  return {
    v: CONSENT_VERSION,
    analytics: choice.analytics,
    replay: choice.replay,
    marketing: choice.marketing,
    at: Math.floor(opts.nowMs / 1000),
    anonId,
  };
}

/** The three categories of a cookie (or of nothing: all off). */
export function choiceOf(c: ConsentChoice | null | undefined): ConsentChoice {
  return c ? { analytics: c.analytics, replay: c.replay, marketing: c.marketing } : { ...NO_CONSENT };
}

export function sameChoice(a: ConsentChoice, b: ConsentChoice): boolean {
  return a.analytics === b.analytics && a.replay === b.replay && a.marketing === b.marketing;
}
