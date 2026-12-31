// The pending custom sign-in marker (components/auth/SignInCompletion.tsx; phase-11 plan §10.1 auth_signin_completed).
// Session storage: one tab, gone with it; at most 30 minutes old; never throws (storage can be blocked).
export const SIGN_IN_PENDING_KEY = "rc.auth.signin.pending";
const MAX_AGE_MS = 30 * 60_000;
export type SignInMethod = "password" | "google" | "apple";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const sessionStore = (): Store | null => {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

/** SignInForm, when Clerk continues on another step. */
export function markSignInPending(method: SignInMethod, store: Store | null = sessionStore(), now = Date.now()): void {
  try {
    store?.setItem(SIGN_IN_PENDING_KEY, JSON.stringify({ method, at: now }));
  } catch {
    // Blocked storage: the completion is not reported (the sign-in itself is unaffected).
  }
}

/** The pending method, once: the marker is removed whatever it held; a stale or malformed one is ignored. */
export function takeSignInPending(store: Store | null = sessionStore(), now = Date.now()): SignInMethod | null {
  try {
    const raw = store?.getItem(SIGN_IN_PENDING_KEY);
    if (!raw) return null;
    store!.removeItem(SIGN_IN_PENDING_KEY);
    const v = JSON.parse(raw) as { method?: unknown; at?: unknown };
    if (v.method !== "password" && v.method !== "google" && v.method !== "apple") return null;
    if (typeof v.at !== "number" || now - v.at > MAX_AGE_MS || v.at > now + 60_000) return null;
    return v.method;
  } catch {
    return null;
  }
}
