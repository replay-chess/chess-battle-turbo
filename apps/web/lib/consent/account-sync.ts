// A choice made while signed out reaches the account (FIX-1, verify-1 correctness 5). The normal path is: answer the
// bar on the landing page signed out (an anonymous proof row, or none for a rejection, D7), then sign up or sign in.
// After that the device has its cookie, so ConsentRoot neither asks nor writes, and the account has no stored choice:
// on the member's next device GET /api/consent answered null and the bar showed again.
//
// So once per device and account, when a signed-in visitor has a cookie THAT THIS TAB'S SIGNED-OUT VISITOR WROTE (the
// anonymous-choice marker of ./sync-pending.ts names the cookie's time and anonymous id; verify-2 security N1: the
// cookie is kept on sign-out, so on a shared browser it may be the previous person's answer, which must never become
// another account's consent): ask the account (GET); if it has no stored choice, write this device's (PUT, source
// "banner", the method its categories imply). An account that already has a
// choice keeps it (it may be newer, from another device). A failed read writes nothing and tries again on a later page.
// The "done" marker is per device (localStorage, keyed by the Clerk user id from the session token): a convenience, not
// state the server needs.
import { decodeJwtPayload, clerkCookieValues, parseCookies, SESSION_COOKIE } from "@/lib/auth/auth-hint";
import { choiceOf, type ConsentCookie } from "./cookie";
import type { ConsentPutBody, StoredConsent } from "./client";
import { anonChoiceId } from "./sync-pending";

export const SYNCED_KEY_PREFIX = "rc-consent-synced:";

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
  const all = c.analytics && c.replay && c.marketing;
  const none = !c.analytics && !c.replay && !c.marketing;
  return { v: 1, ...c, method: all ? "accept_all" : none ? "reject" : "save", source: "banner" };
}

export type AccountSyncDeps = {
  cookie: () => string;
  consent: () => ConsentCookie | null;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  /** The cookie id (`<at>:<anonId>`) the bar wrote on this tab while signed out, or null (./sync-pending.ts). */
  anonChoice: () => string | null;
  read: () => Promise<{ ok: boolean; consent: StoredConsent | null }>;
  put: (body: ConsentPutBody) => Promise<StoredConsent | null>;
};

export type AccountSyncResult =
  | "no_choice"
  | "not_this_visitors"
  | "signed_out"
  | "done_before"
  | "account_has_choice"
  | "stored"
  | "failed";

export async function syncDeviceChoiceToAccount(deps: AccountSyncDeps): Promise<AccountSyncResult> {
  const cookie = deps.consent();
  if (!cookie) return "no_choice";
  // Only the cookie a signed-out answer on this tab wrote (not one left by someone who signed out of this browser).
  if (deps.anonChoice() !== anonChoiceId(cookie)) return "not_this_visitors";
  const sub = sessionSubject(deps.cookie());
  if (!sub) return "signed_out";
  const key = `${SYNCED_KEY_PREFIX}${sub}`;
  let done: string | null = null;
  try {
    done = deps.storage?.getItem(key) ?? null;
  } catch {
    done = null;
  }
  if (done) return "done_before";
  const mark = () => {
    try {
      deps.storage?.setItem(key, "1");
    } catch {
      // A blocked storage only means the check runs again on a later page.
    }
  };
  const stored = await deps.read();
  if (!stored.ok) return "failed";
  if (stored.consent) {
    mark();
    return "account_has_choice";
  }
  const written = await deps.put(accountBodyOf(cookie));
  if (!written) return "failed";
  mark();
  return "stored";
}

/** At most this long between a sign-in and its redirect (the write itself carries on; putConsent retries offline). */
export const SYNC_WAIT_MS = 1_500;

/**
 * The auth flows call this right after a sign-in or sign-up activated the session (custom sign-in, verify, Google's
 * return, a Clerk-finished step), before they navigate. NEXT_PUBLIC_CONSENT_BAR builds only; never throws; waits at
 * most SYNC_WAIT_MS. Ordinary page loads never ask (a member's first paint reads nothing).
 */
export async function syncConsentAfterSignIn(): Promise<void> {
  const { CONSENT_BAR } = await import("@/lib/p11/switches");
  if (!CONSENT_BAR || typeof window === "undefined") return;
  try {
    const [{ getConsent }, { putConsent, readStoredConsent }, markers] = await Promise.all([
      import("./store"),
      import("./client"),
      import("./sync-pending"),
    ]);
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    const run = syncDeviceChoiceToAccount({
      cookie: () => document.cookie,
      consent: getConsent,
      storage,
      anonChoice: markers.readAnonChoice,
      read: () => readStoredConsent(),
      put: (b) => putConsent(b),
    }).then((result) => {
      // Used (or kept by the account): it must never reach a later account that signs in on this tab.
      if (result === "stored" || result === "account_has_choice" || result === "done_before") markers.clearConsentSyncMarkers("anon");
      return result;
    });
    await Promise.race([run.catch(() => "failed"), new Promise((r) => setTimeout(r, SYNC_WAIT_MS))]);
  } catch {
    // Consent sync never blocks or breaks a sign-in.
  }
}
