// A device without the rc_consent cookie takes the account's stored choice (phase-11 plan §5.2 S21, D7): the cookie and
// the store, with no event and no PUT (the caller then starts what it allows, lib/consent/apply.ts bootConsent). Used
// by ConsentRoot (after GET /api/consent) and by the app shell's server seed (components/consent/ConsentSeed.tsx,
// verify-2 UI M3: the (app) layout already knows the stored choice, so the bar never mounts and nothing moves). A light
// module: no analytics code.
import type { StoredConsent } from "./client";
import { consentCookieOf, consentDocumentCookie, type ConsentCookie } from "./cookie";
import { setConsent } from "./store";

export function writeConsentCookie(c: ConsentCookie): void {
  document.cookie = consentDocumentCookie(c, { secure: window.location.protocol === "https:" });
}

/** Writes the stored choice as this device's cookie and into the store (keeping the device's anonId); returns it. */
export function adoptStoredCookie(stored: StoredConsent, anonId: string | null = null): ConsentCookie {
  const at = Date.parse(stored.at);
  const next = consentCookieOf(stored, { nowMs: Number.isFinite(at) ? at : Date.now(), anonId });
  writeConsentCookie(next);
  setConsent(next);
  return next;
}
