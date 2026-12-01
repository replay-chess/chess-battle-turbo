// The two tab markers of the consent account sync (lib/consent/account-sync.ts, FIX-1). sessionStorage, so they survive
// the flows' full loads (Google's return, Clerk's own steps) and never leak into another tab. A tiny module of its own:
// the auth forms and the bar load it, not the consent client.
//
// - "a sign-in flow started on this tab": set by the custom auth flows (lib/auth/clerk-flows.ts) when a sign-in or
//   sign-up starts, and by SignInCompletion while a signed-out visitor is on an auth page (the prebuilt kill-switch
//   pages and Clerk's own steps too); read by SignInCompletion once the session is active and cleared by the sync
//   when it has a result (lib/consent/account-sync.ts), so an interrupted sync retries on the next page.
// - "this choice was made signed out on this tab" (verify-2 security N1): set by the bar (ConsentRoot `choose`) when a
//   signed-out visitor answers it, holding that cookie's time and anonymous id. The cookie is a device choice kept on
//   sign-out, so without this marker a member signing in on a shared browser would inherit the previous person's
//   answer as their own account's consent. The sync writes only the very cookie this marker names, and sign-out
//   (lib/auth/sign-out.ts) clears both markers.
export const CONSENT_SYNC_PENDING_KEY = "rc-consent-sync-pending";
export const CONSENT_ANON_CHOICE_KEY = "rc-consent-anon-choice";

function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function markConsentSyncPending(): void {
  try {
    session()?.setItem(CONSENT_SYNC_PENDING_KEY, "1");
  } catch {
    // Without storage the sync simply does not run.
  }
}

/** True while a sign-in flow on this tab has not been synced yet (the sync clears it once it has a result). */
export function consentSyncPending(): boolean {
  try {
    return session()?.getItem(CONSENT_SYNC_PENDING_KEY) === "1";
  } catch {
    return false;
  }
}

/** True once per marked flow (the marker is removed). */
export function takeConsentSyncPending(): boolean {
  const s = session();
  try {
    if (!s?.getItem(CONSENT_SYNC_PENDING_KEY)) return false;
    s.removeItem(CONSENT_SYNC_PENDING_KEY);
    return true;
  } catch {
    return false;
  }
}

/** The cookie's identity as the marker stores it: `<at>:<anonId>`. */
export function anonChoiceId(c: { at: number; anonId: string }): string {
  return `${c.at}:${c.anonId}`;
}

/** The bar was answered while signed out: remember which cookie that wrote. */
export function markAnonChoice(c: { at: number; anonId: string }): void {
  try {
    session()?.setItem(CONSENT_ANON_CHOICE_KEY, anonChoiceId(c));
  } catch {
    // Without storage the choice simply stays on this device.
  }
}

/** The cookie id a signed-out answer on this tab wrote, or null. */
export function readAnonChoice(): string | null {
  try {
    return session()?.getItem(CONSENT_ANON_CHOICE_KEY) ?? null;
  } catch {
    return null;
  }
}

/** Both markers go (sign-out; and the anonymous one once the sync used it). */
export function clearConsentSyncMarkers(which: "all" | "anon" = "all"): void {
  const s = session();
  try {
    s?.removeItem(CONSENT_ANON_CHOICE_KEY);
    if (which === "all") s?.removeItem(CONSENT_SYNC_PENDING_KEY);
  } catch {
    // Nothing to clear without storage.
  }
}
