/**
 * Fresh session for member islands on public pages (P8 plan D8-21). A static Learn page reads the visitor from the
 * cookie hint (client-hint.ts) without clerk-js. A member-only island that calls an API with the session cookie (the
 * lesson-progress pill, `LRN-1`) first makes sure the cookie's JWT has not expired:
 *
 * 1. not a member by the hint → `"unavailable"` (no work at all; signed-out visitors never get here);
 * 2. the JWT is still valid for at least `MIN_TTL_SEC` → `"fresh"`;
 * 3. a Clerk instance is already running on the page (`window.Clerk`, e.g. the root ClerkProvider) → its
 *    `session.getToken()` refreshes the cookie → `"refreshed"`;
 * 4. otherwise, after the browser is idle, the **headless** clerk-js is imported dynamically
 *    (`import("@clerk/clerk-js")`, never in a public chunk's static graph: the bundle gate checks), loaded with the
 *    publishable key, and asked for a token, which rewrites the cookie → `"refreshed"`. Since Clerk Core 3 (clerk-js 6)
 *    the package's main entry is headless (the prebuilt UI is @clerk/ui, loaded only when passed as `ui`); Core 2's
 *    `@clerk/clerk-js/headless` entry is gone;
 * 5. anything failing → `"unavailable"`: the island hides its member detail and shows no toast (plan S6
 *    "island unavailable"). Offline, Core 3's `getToken()` throws `ClerkOfflineError` (Core 2 returned null and the
 *    headless import then failed offline): the same `"unavailable"`, one step sooner.
 *
 * Concurrent callers share one attempt. Listeners of `CLIENT_HINT_EVENT` re-read the hint after a refresh.
 */
import { CLIENT_HINT_EVENT, readClientHint, type ClientHint } from "./client-hint";

export type FreshSessionResult = "fresh" | "refreshed" | "unavailable";

/** A token that expires within this many seconds is refreshed first (the request must not race the expiry). */
export const MIN_TTL_SEC = 10;
/** The idle wait before the headless import is capped (ms): an island does not wait forever on a busy page. */
export const IDLE_TIMEOUT_MS = 2_000;

interface SessionLike {
  getToken(): Promise<string | null>;
}
interface ClerkLike {
  session?: SessionLike | null;
  load?(options?: Record<string, unknown>): Promise<void>;
}

export interface FreshTokenDeps {
  cookie(): string;
  nowSec(): number;
  /** The Clerk instance already on the page, if any (window.Clerk). */
  runningClerk(): ClerkLike | null;
  /** Resolves once the browser is idle (requestIdleCallback, capped). */
  idle(): Promise<void>;
  /** Builds a headless Clerk from the publishable key (dynamic import), or null when there is no key. */
  loadHeadless(): Promise<ClerkLike | null>;
  /** Tells hint readers the cookie changed. */
  notify(): void;
}

/** What to do for a hint (pure; exported for tests). */
export function refreshPlan(hint: ClientHint, nowSec: number): "skip" | "fresh" | "refresh" {
  if (hint.kind !== "member") return "skip";
  if (hint.exp !== null && hint.exp - nowSec >= MIN_TTL_SEC) return "fresh";
  return "refresh";
}

async function tokenFrom(clerk: ClerkLike | null): Promise<boolean> {
  if (!clerk?.session) return false;
  const token = await clerk.session.getToken();
  return typeof token === "string" && token.length > 0;
}

/** The steps above with injectable effects (unit-tested without a browser). */
export async function ensureFreshSessionWith(deps: FreshTokenDeps): Promise<FreshSessionResult> {
  const now = deps.nowSec();
  const plan = refreshPlan(readClientHint(deps.cookie(), now), now);
  if (plan === "skip") return "unavailable";
  if (plan === "fresh") return "fresh";
  try {
    if (await tokenFrom(deps.runningClerk())) {
      deps.notify();
      return "refreshed";
    }
    await deps.idle();
    const headless = await deps.loadHeadless();
    if (!(await tokenFrom(headless))) return "unavailable";
    deps.notify();
    return "refreshed";
  } catch {
    return "unavailable";
  }
}

function browserDeps(): FreshTokenDeps {
  return {
    cookie: () => document.cookie,
    nowSec: () => Math.floor(Date.now() / 1000),
    runningClerk: () => {
      const clerk = (window as Window & { Clerk?: ClerkLike & { loaded?: boolean } }).Clerk;
      return clerk && clerk.loaded !== false ? clerk : null;
    },
    idle: () =>
      new Promise<void>((resolve) => {
        if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
        else setTimeout(resolve, 200);
      }),
    loadHeadless: async () => {
      const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      if (!key) return null;
      const { Clerk } = await import("@clerk/clerk-js");
      const clerk = new Clerk(key) as unknown as ClerkLike;
      await clerk.load?.();
      return clerk;
    },
    notify: () => window.dispatchEvent(new Event(CLIENT_HINT_EVENT)),
  };
}

let inFlight: Promise<FreshSessionResult> | null = null;

/** Makes sure a member's session cookie is usable for one API call. Browser only; never throws. */
export function ensureFreshSession(): Promise<FreshSessionResult> {
  if (typeof window === "undefined") return Promise.resolve("unavailable");
  inFlight ??= ensureFreshSessionWith(browserDeps()).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
