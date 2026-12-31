// The consent account sync after a sign-in (FIX-1, verify-1 correctness 5; verify-2 security N1; review round 3).
// The rc_consent cookie is a DEVICE choice and is kept on sign-out (plan §5, line 627), so when a sign-in completes on
// this tab the device cookie may be (a) the answer this tab's visitor gave signed out a moment ago, or (b) the answer
// someone else gave on this browser earlier (a shared computer), or (c) nothing. The rule (plan D7, D12):
//   - a device choice is attached to the account ONLY when this tab's signed-out visitor made it (the anonymous-choice
//     marker of ./sync-pending.ts names the very cookie: its time and anonymous id), and only when it is newer than
//     the account's stored choice: then PUT (source "banner", the method its categories imply);
//   - otherwise the account's stored choice wins: it becomes this device's cookie and is applied at once (whatever
//     the previous person allowed is withdrawn, nothing is tracked, nothing is written to the account);
//   - an account with no stored choice and a cookie it did not make: the cookie stays a device-level choice and is
//     never written to the account (no proof row says this person clicked anything).
// It runs after every sign-in flow on this tab (the "sign-in started" marker: the custom flows set it, and every auth
// page sets it while signed out, so the prebuilt kill-switch pages are covered too), not on ordinary page loads. The
// markers go only after a terminal result, so a navigation that interrupts the read retries on the next page.
import { decodeJwtPayload, clerkCookieValues, parseCookies, SESSION_COOKIE } from "@/lib/auth/auth-hint";
import { choiceOf, sameChoice, type ConsentCookie } from "./cookie";
import type { ConsentPutBody, StoredConsent } from "./client";
import { anonChoiceId } from "./sync-pending";

/** The Clerk user id (`sub`) of the session token in a cookie string, decoded and NOT verified (a storage key only). */
export function sessionSubject(cookieString: string): string | null {
  for (const token of clerkCookieValues(parseCookies(cookieString), SESSION_COOKIE)) {
    const sub = decodeJwtPayload(token)?.sub;
    if (typeof sub === "string" && /^[A-Za-z0-9_]{1,64}$/.test(sub)) return sub;
  }
  return null;
}

/** The PUT body that records a device's cookie on the account. */
export function accountBodyOf(cookie: ConsentCookie): ConsentPutBody {
  const c = choiceOf(cookie);
  // "Accept all" allows analytics and replay and leaves marketing off (no ad tags exist, plan §5.3; cookie.ts ACCEPT_ALL):
  // the proof row must say accept_all for it, not "save" (review round 3).
  const all = c.analytics && c.replay;
  const none = !c.analytics && !c.replay && !c.marketing;
  return { v: 1, ...c, method: all ? "accept_all" : none ? "reject" : "save", source: "banner" };
}

export type AccountSyncDeps = {
  cookie: () => string;
  consent: () => ConsentCookie | null;
  /** The cookie id (`<at>:<anonId>`) the bar wrote on this tab while signed out, or null (./sync-pending.ts). */
  anonChoice: () => string | null;
  read: () => Promise<{ ok: boolean; consent: StoredConsent | null }>;
  put: (body: ConsentPutBody) => Promise<StoredConsent | null>;
  /** Makes the account's stored choice this device's: the cookie, the store, and starts/stops what it allows. */
  adopt: (stored: StoredConsent) => void;
};

export type AccountSyncResult =
  /** No session cookie: nothing to do (and the markers stay for the sign-in that is still coming). */
  | "signed_out"
  /** The read or the write failed: nothing changed; the markers stay, so the next page tries again. */
  | "failed"
  /** This tab's signed-out answer became the account's choice. */
  | "stored"
  /** The account's stored choice replaced the device's (or filled an empty device). */
  | "adopted"
  /** The device already holds the account's choice. */
  | "account_has_choice"
  /** Someone else's device choice, and the account has none: the device keeps it; the account gets nothing. */
  | "not_this_visitors"
  /** No choice anywhere: the bar asks (ConsentRoot). */
  | "no_choice";

/** True when the cookie's choice was made after the account's stored one (an unreadable stored time: the cookie). */
export function cookieIsNewer(cookie: ConsentCookie, stored: StoredConsent): boolean {
  const storedMs = Date.parse(stored.at);
  return !Number.isFinite(storedMs) || cookie.at * 1000 > storedMs;
}

export async function syncDeviceChoiceToAccount(deps: AccountSyncDeps): Promise<AccountSyncResult> {
  if (!sessionSubject(deps.cookie())) return "signed_out";
  const cookie = deps.consent();
  // Only the cookie a signed-out answer on this tab wrote (not one left by someone who signed out of this browser).
  const own = cookie !== null && deps.anonChoice() === anonChoiceId(cookie);
  const stored = await deps.read();
  if (!stored.ok) return "failed";
  const account = stored.consent;
  if (own && (!account || cookieIsNewer(cookie, account))) {
    const written = await deps.put(accountBodyOf(cookie));
    return written ? "stored" : "failed";
  }
  if (account) {
    if (cookie && sameChoice(choiceOf(cookie), choiceOf(account))) return "account_has_choice";
    deps.adopt(account);
    return "adopted";
  }
  return cookie ? "not_this_visitors" : "no_choice";
}

/** The results after which the tab's markers are spent (a failure or a missing session keeps them for a retry). */
export function syncFinished(result: AccountSyncResult): boolean {
  return result !== "failed" && result !== "signed_out";
}

/** At most this long between a sign-in and its redirect (the write itself carries on; putConsent retries offline). */
export const SYNC_WAIT_MS = 1_500;
/** The sync's own read waits longer than the bar's 1.5 s (nothing waits on it; a busy server must not skip the sync). */
export const SYNC_READ_TIMEOUT_MS = 8_000;
/** A failed run is tried again on this page after these pauses (and on the next page, the markers being kept). */
export const SYNC_RETRY_DELAYS_MS = [2_000, 6_000] as const;

let running: Promise<AccountSyncResult> | null = null;

/**
 * SignInCompletion calls this once a session is active after a sign-in flow on this tab (custom sign-in, verify,
 * Google's return, a prebuilt or Clerk-finished step). NEXT_PUBLIC_CONSENT_BAR builds only; never throws; one run at a
 * time; waits at most SYNC_WAIT_MS. Ordinary page loads never ask (a member's first paint reads nothing).
 */
export async function syncConsentAfterSignIn(): Promise<void> {
  const { CONSENT_BAR } = await import("@/lib/p11/switches");
  if (!CONSENT_BAR || typeof window === "undefined") return;
  try {
    if (!running) {
      running = (async () => {
        const [{ getConsent }, { putConsent, readStoredConsent }, markers, { adoptStoredCookie }, { followChoice }] = await Promise.all([
          import("./store"),
          import("./client"),
          import("./sync-pending"),
          import("./adopt"),
          import("./apply"),
        ]);
        const once = () =>
          syncDeviceChoiceToAccount({
            cookie: () => document.cookie,
            consent: getConsent,
            anonChoice: markers.readAnonChoice,
            read: () => readStoredConsent(undefined, SYNC_READ_TIMEOUT_MS),
            put: (b) => putConsent(b),
            adopt: (stored) => {
              const prev = getConsent();
              followChoice(adoptStoredCookie(stored, prev?.anonId ?? null), prev);
            },
          });
        let result = await once();
        for (const pause of SYNC_RETRY_DELAYS_MS) {
          if (result !== "failed") break;
          await new Promise((r) => setTimeout(r, pause));
          result = await once();
        }
        // Spent: neither this answer nor this flow may reach a later account that signs in on this tab.
        if (syncFinished(result)) markers.clearConsentSyncMarkers();
        return result;
      })().finally(() => {
        running = null;
      });
    }
    await Promise.race([running.catch(() => "failed"), new Promise((r) => setTimeout(r, SYNC_WAIT_MS))]);
  } catch {
    // Consent sync never blocks or breaks a sign-in.
  }
}
