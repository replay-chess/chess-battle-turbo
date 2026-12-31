// Applying a consent choice (phase-11 plan §8.5, §5.3 "Consent", D6; owner WP-G). Used only with
// NEXT_PUBLIC_CONSENT_BAR on: instrumentation-client.ts calls `bootConsent()` once per page load, ConsentRoot calls
// `changeConsent()` after a choice. Light: posthog-js, the Replay integration and the event code load on demand.
//
//   analytics on   import("posthog-js") on idle → init({ api_host: "/ingest", persistence: "localStorage+cookie",
//                  advanced_disable_feature_flags, disable_session_recording, … }) → register(super props); after a
//                  withdrawal on the same page: opt_in_capturing(). The first-touch cookie rc_ft (UTM + landing
//                  path, 30 days) is written only now.
//   analytics off  (withdraw) stop the running instance (stopPosthog: opted out by default from now on, persistence
//                  off, opt_out_capturing(), every queued or retrying request dropped at send time; never reset(),
//                  which clears the opt-out and starts a new persisted session); drop our own queue; delete every ph_*
//                  cookie and local/session storage key, and rc_ft. Also on a first rejection and on every load whose
//                  stored choice has analytics off (analytics-boot.consent-on.tsx now calls bootConsent for it): keys
//                  left from before the bar are deleted.
//                  fix-r2 (staging 2026-12-04 major 1): Accept all → Reject on one page re-created the ph_ cookie and
//                  localStorage key within seconds (a new $sesid) and kept POSTing /ingest. posthog-js reads its
//                  opt-out from storage: reset() deleted it, and so did our storage clean-up, so the instance was
//                  opted in again; already-failed batches kept retrying (retry_count=1).
//   replay on      Sentry.lazyLoadIntegration("replayIntegration") → addIntegration(replay({ mask all text, inputs
//                  and media })); sampled only on error (replaysOnErrorSampleRate 1.0, session rate 0, set at init).
//   replay off     getReplay()?.stop().
//   marketing      nothing: no ad tags exist.
// `consent_choice` is tracked only when analytics becomes true (a rejection is never sent: nothing may be).
// fix-r28: while the bar is unanswered up to 50 events wait in memory (lib/analytics/posthog-client.ts); an accept
// sends them with their own timestamps, a rejection forgets them. The first-touch cookie now holds the tab's first
// page (lib/analytics/first-touch.ts, memory until consent) and the referring host.
import type { PostHog } from "posthog-js";
import { rememberedLanding } from "@/lib/analytics/first-touch";
import { clearPosthogQueue, dropPendingEvents, flushPendingEvents, loadPosthog, loadedPosthog } from "@/lib/analytics/posthog-client";
import { redactSharePath, replayShareRedaction } from "@/lib/analytics/share-redaction";
import { posthogScrubEvent } from "@/lib/analytics/url-scrub";
import { currentSuperProps, initialMemberState, type MemberState } from "@/lib/analytics/super-props";
import { authHintFromCookies } from "@/lib/auth/auth-hint";
import { withSentry } from "@/lib/sentry/lazy";
import type { ConsentChoice, ConsentCookie } from "./cookie";

/** The first-touch cookie (only with analytics consent). */
export const FIRST_TOUCH_COOKIE = "rc_ft";
export const FIRST_TOUCH_MAX_AGE_SEC = 30 * 86_400;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

/** PostHog's init options with consent (plan §8.5). */
export function posthogInitOptions() {
  return {
    api_host: "/ingest",
    ui_host: "https://us.posthog.com",
    persistence: "localStorage+cookie" as const,
    capture_pageview: "history_change" as const,
    capture_pageleave: true,
    person_profiles: "identified_only" as const,
    disable_session_recording: true,
    // No autocapture (FIX-1, verify-1 security F5; plan §11 "no names or free text in PostHog"): posthog-js's default
    // sends the text of every clicked element (an opponent's username in a game row, the member's own name in the
    // account menu). Product events are the explicit `track()` calls of plan §10.
    autocapture: false,
    // Flags come from qk.me().flags (P1-12), never from PostHog's /decide.
    advanced_disable_feature_flags: true,
    // /r/<code> → /r/:code in every property (FIX-2); fix-r29: only allow-listed query parameters leave the browser
    // (lib/analytics/url-scrub.ts: a payment return's customer_session_token was in $current_url).
    before_send: posthogScrubEvent,
  };
}

/** Replay options (plan §8.5): masks all text, inputs and media; share codes rewritten in recordings. */
export const REPLAY_OPTIONS = { maskAllText: true, maskAllInputs: true, blockAllMedia: true, ...replayShareRedaction };

type StorageLike = Pick<Storage, "length" | "key" | "removeItem">;
type CookieJar = { cookie: string };

export type ApplyDeps = {
  posthogKey: string | undefined;
  /** Schedules work after start-up (requestIdleCallback). */
  idle: (fn: () => void) => void;
  loadPosthog: (init: (ph: PostHog) => void) => void;
  loadedPosthog: () => PostHog | null;
  clearPosthogQueue: () => void;
  /** Lazily loads and adds the Replay integration (Sentry's CDN), once. */
  startReplay: () => void;
  stopReplay: () => void;
  /** `consent_choice` through lib/analytics/track.ts (loaded on demand). */
  trackChoice: (props: ConsentChoice & { method: ConsentMethod; source: ConsentSource }) => void;
  jar: () => CookieJar | null;
  storages: () => StorageLike[];
  location: () => { pathname: string; search: string; hostname: string; protocol: string } | null;
  signedIn: () => boolean;
  /**
   * fix-r28: the tab's first page (lib/analytics/first-touch.ts) with the document's referrer, for the first-touch
   * cookie. Absent or null → the current location, no referrer.
   */
  landing?: () => { pathname: string; search: string; referrer: string } | null;
  /** fix-r28: sends the events `track()` held while the bar was unanswered (with their own timestamps). */
  flushPending?: () => void;
  /** fix-r28: forgets them (a rejection, a withdrawal). */
  dropPending?: () => void;
};

export type ConsentMethod = "accept_all" | "reject" | "save";
export type ConsentSource = "banner" | "settings";

function browserIdle(fn: () => void): void {
  const w = globalThis as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void };
  if (typeof w.requestIdleCallback === "function") w.requestIdleCallback(fn, { timeout: 2_000 });
  else setTimeout(fn, 1);
}

let replayStarted = false;

const defaultDeps: ApplyDeps = {
  posthogKey: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  idle: browserIdle,
  loadPosthog: (init) => loadPosthog(init),
  loadedPosthog,
  clearPosthogQueue,
  startReplay: () => {
    if (replayStarted) return;
    replayStarted = true;
    withSentry((Sentry) => {
      void Sentry.lazyLoadIntegration("replayIntegration")
        .then((replay) => Sentry.addIntegration(replay(REPLAY_OPTIONS)))
        .catch(() => {
          replayStarted = false;
        });
    });
  },
  stopReplay: () => {
    withSentry((Sentry) => {
      void Sentry.getReplay()?.stop();
    });
    replayStarted = false;
  },
  trackChoice: (props) => {
    void import("@/lib/analytics/track").then(({ track }) => track("consent_choice", props));
  },
  jar: () => (typeof document === "undefined" ? null : document),
  storages: () => {
    if (typeof window === "undefined") return [];
    const out: StorageLike[] = [];
    try {
      out.push(window.localStorage);
    } catch {
      // Storage blocked: nothing to clear.
    }
    try {
      out.push(window.sessionStorage);
    } catch {
      // Storage blocked.
    }
    return out;
  },
  location: () => (typeof window === "undefined" ? null : window.location),
  signedIn: () => (typeof document === "undefined" ? false : authHintFromCookies(document.cookie).signedIn),
  landing: () => {
    const first = rememberedLanding();
    if (first) return first;
    if (typeof window === "undefined") return null;
    return { pathname: window.location.pathname, search: window.location.search, referrer: document.referrer };
  },
  flushPending: () => void flushPendingEvents(),
  dropPending: dropPendingEvents,
};

/**
 * The init callback: today's PostHog options plus consent's (persistence, no flags, no recording), super props.
 * fix-r28: the super properties are registered in PostHog's `loaded` callback, which runs inside `init()` before the
 * first `$pageview` and `$web_vitals` are captured, so those carry `app_env` and the rest too. (Registering after
 * `init()` returned left the events captured during the init without them.) A client that never calls `loaded` (an
 * old build, a test double) still gets them right after `init()`.
 * fix-r29: `member_state` is no longer reset to `unknown` on every load: it is what the page knows (the identify
 * island's seeded viewer) or, for a signed-in browser, what PostHog persisted on the last load (read inside `loaded`,
 * before it is overwritten).
 */
export function initPosthogWithConsent(key: string, signedIn: boolean, memberState?: MemberState) {
  return (posthog: PostHog) => {
    const propsFor = (ph: Pick<PostHog, "get_property">) => {
      const persisted = typeof ph.get_property === "function" ? ph.get_property("member_state") : undefined;
      return currentSuperProps(signedIn, memberState ?? initialMemberState(signedIn, persisted));
    };
    let registered = false;
    posthog.init(key, {
      ...posthogInitOptions(),
      loaded: (ph) => {
        registered = true;
        ph.register(propsFor(ph));
      },
    });
    if (!registered) posthog.register(propsFor(posthog));
  };
}

function cookieNames(jar: CookieJar): string[] {
  return jar.cookie
    .split(";")
    .map((p) => p.split("=")[0]?.trim() ?? "")
    .filter(Boolean);
}

function deleteCookie(jar: CookieJar, name: string, hostname: string | null): void {
  jar.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
  // PostHog's cookie persistence writes on the registrable domain (".example.com"): clear that copy too.
  if (hostname && hostname.includes(".") && !/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    const parts = hostname.split(".");
    for (let i = 0; i < parts.length - 1; i++) {
      jar.cookie = `${name}=; Max-Age=0; Path=/; Domain=.${parts.slice(i).join(".")}; SameSite=Lax`;
    }
  }
}

/** Every PostHog key: `ph_*` (cookies, local and session storage) and the `__ph_opt_in_out_*` marker. */
export function isPosthogKey(name: string): boolean {
  return name.startsWith("ph_") || name.startsWith("__ph_");
}

/** Deletes PostHog's storage and the first-touch cookie (withdraw). Exported for the unit tests and the dev route. */
export function clearPosthogStorage(deps: Pick<ApplyDeps, "jar" | "storages" | "location"> = defaultDeps): void {
  const jar = deps.jar();
  const host = deps.location()?.hostname ?? null;
  if (jar) {
    for (const name of cookieNames(jar)) {
      if (isPosthogKey(name) || name === FIRST_TOUCH_COOKIE) deleteCookie(jar, name, host);
    }
  }
  for (const storage of deps.storages()) {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && isPosthogKey(k)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  }
}

const UTM_VALUE = /^[A-Za-z0-9_.\-+]{1,64}$/;

/**
 * The referring host of `referrer` (lower case), or null: none, unparsable, this site itself, or not a plain host name.
 * The host only: never the referring page's path or query.
 */
export function referrerHostOf(referrer: string | null | undefined, ownHostname: string | null | undefined): string | null {
  if (!referrer) return null;
  let host: string;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host || host === (ownHostname ?? "").toLowerCase()) return null;
  return host.length <= 80 && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host) && !/^[0-9.]+$/.test(host) ? host : null;
}

/**
 * The first-touch value: UTM parameters (closed charset, ≤ 64 characters), the referring host (`ref`, fix-r28) and the
 * landing path (share codes redacted).
 */
export function firstTouchValue(pathname: string, search: string, referrerHost: string | null = null): string {
  const params = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const k of UTM_KEYS) {
    const v = params.get(k);
    if (v && UTM_VALUE.test(v)) out.set(k, v);
  }
  if (referrerHost) out.set("ref", referrerHost);
  out.set("path", redactSharePath(pathname).slice(0, 120));
  return out.toString();
}

function writeFirstTouch(deps: ApplyDeps): void {
  const jar = deps.jar();
  const loc = deps.location();
  if (!jar || !loc) return;
  if (cookieNames(jar).includes(FIRST_TOUCH_COOKIE)) return;
  const secure = loc.protocol === "https:" ? "; Secure" : "";
  // fix-r28: the tab's FIRST page (held in memory until now), not the page the bar was answered on.
  const first = deps.landing?.() ?? null;
  const value = firstTouchValue(first?.pathname ?? loc.pathname, first?.search ?? loc.search, referrerHostOf(first?.referrer, loc.hostname));
  jar.cookie = `${FIRST_TOUCH_COOKIE}=${encodeURIComponent(value)}; Max-Age=${FIRST_TOUCH_MAX_AGE_SEC}; Path=/; SameSite=Lax${secure}`;
}

/** The send-time gate posthog-js consults before every request (its server rate limiter). */
type SendGate = { isServerRateLimited?: (batchKey?: string) => boolean };
const stoppedGates = new WeakMap<object, SendGate["isServerRateLimited"]>();

function sendGateOf(ph: PostHog): SendGate | null {
  const gate = (ph as unknown as { rateLimiter?: SendGate }).rateLimiter;
  return gate && typeof gate.isServerRateLimited === "function" ? gate : null;
}

/**
 * Stops a loaded PostHog instance on this page (a withdrawal). Each step on its own guard: telemetry never breaks the
 * app.
 *   1. `opt_out_capturing_by_default` + `opt_out_persistence_by_default`: with the opt-out marker deleted from storage
 *      (our clean-up), the instance stays opted out and writes nothing (posthog-js reads its consent from storage).
 *   2. `opt_out_capturing()`: no new event, persistence disabled.
 *   3. Every request it still holds (the 3 s batch, batches waiting for a retry after a 503) is dropped where it would
 *      be sent: posthog-js asks `rateLimiter.isServerRateLimited()` before each send and drops a limited batch without
 *      retrying it (posthog-js has no public shutdown).
 */
export function stopPosthog(ph: PostHog): void {
  try {
    ph.set_config({ opt_out_capturing_by_default: true, opt_out_persistence_by_default: true });
  } catch {
    // older client: the opt-out below still applies
  }
  try {
    ph.opt_out_capturing();
  } catch {
    // Telemetry never breaks the app.
  }
  const gate = sendGateOf(ph);
  if (gate && !stoppedGates.has(ph)) {
    stoppedGates.set(ph, gate.isServerRateLimited);
    gate.isServerRateLimited = () => true;
  }
}

/** Undoes stopPosthog (consent given again on the same page): sends allowed again, opted in. */
export function restartPosthog(ph: PostHog): void {
  const gate = sendGateOf(ph);
  const original = stoppedGates.get(ph);
  if (gate && original) gate.isServerRateLimited = original;
  stoppedGates.delete(ph);
  try {
    ph.set_config({ opt_out_capturing_by_default: false, opt_out_persistence_by_default: false });
  } catch {
    // older client
  }
  ph.opt_in_capturing();
}

function enableAnalytics(deps: ApplyDeps, now: boolean): void {
  const key = deps.posthogKey;
  writeFirstTouch(deps);
  const existing = deps.loadedPosthog();
  if (existing) {
    // Loaded earlier on this page and withdrawn since: capture again.
    restartPosthog(existing);
    return;
  }
  if (!key) return;
  const load = () => deps.loadPosthog(initPosthogWithConsent(key, deps.signedIn()));
  if (now) load();
  else deps.idle(load);
}

function withdrawAnalytics(deps: ApplyDeps): void {
  deps.clearPosthogQueue();
  const ph = deps.loadedPosthog();
  if (ph) stopPosthog(ph);
  clearPosthogStorage(deps);
}

/** Page load with a stored choice (instrumentation-client.ts, on branch): loads what the visitor allowed, on idle. */
export function bootConsent(consent: ConsentChoice | null, deps: ApplyDeps = defaultDeps): void {
  if (!consent) return;
  if (consent.analytics) enableAnalytics(deps, false);
  // Analytics not allowed: PostHog keys left from before the consent bar (or written by another tool) do not stay.
  else clearPosthogStorage(deps);
  if (consent.replay) deps.startReplay();
}

/**
 * A choice that was made elsewhere and only arrives here: another tab's (ConsentRoot, on focus) or the account's stored
 * choice adopted after a sign-in (lib/consent/account-sync.ts). Starts what became allowed (as at boot), withdraws what
 * was taken back, and never tracks: the choice was tracked where it was made.
 */
export function followChoice(next: ConsentChoice | null, prev: ConsentChoice | null, deps: ApplyDeps = defaultDeps): void {
  const n = next ?? { analytics: false, replay: false, marketing: false };
  const p = prev ?? { analytics: false, replay: false, marketing: false };
  if (n.analytics && !p.analytics) enableAnalytics(deps, false);
  if (!n.analytics && p.analytics) withdrawAnalytics(deps);
  // fix-r28: what `track()` held while this tab had no answer follows the answer that arrived.
  if (next) {
    if (n.analytics) deps.flushPending?.();
    else deps.dropPending?.();
  }
  if (n.replay && !p.replay) deps.startReplay();
  if (!n.replay && p.replay) deps.stopReplay();
}

/** A new choice on this page (ConsentRoot): enable or withdraw what changed, then `consent_choice` if analytics is on. */
export function changeConsent(
  next: ConsentCookie,
  prev: ConsentChoice | null,
  meta: { method: ConsentMethod; source: ConsentSource },
  deps: ApplyDeps = defaultDeps,
): void {
  const was = prev ?? { analytics: false, replay: false, marketing: false };
  if (next.analytics && !was.analytics) enableAnalytics(deps, true);
  if (!next.analytics && was.analytics) withdrawAnalytics(deps);
  // A first "Reject" (no earlier choice) clears PostHog keys too: a `ph_<key>_posthog` cookie from a visit before the
  // consent bar existed survived the rejection (staging pass 8-9-11 m9).
  else if (!next.analytics) clearPosthogStorage(deps);
  if (next.replay && !was.replay) deps.startReplay();
  if (!next.replay && was.replay) deps.stopReplay();
  // fix-r28: the events held while the bar was unanswered are sent (accepted) or forgotten (declined), before
  // `consent_choice`, each with the time it happened.
  if (next.analytics) deps.flushPending?.();
  else deps.dropPending?.();
  if (next.analytics && !was.analytics) {
    deps.trackChoice({
      analytics: next.analytics,
      replay: next.replay,
      marketing: next.marketing,
      method: meta.method,
      source: meta.source,
    });
  }
}

/** `navigator.globalPrivacyControl === true`: preferences open with everything off (an explicit accept stays allowed). */
export function gpcEnabled(nav: { globalPrivacyControl?: unknown } | undefined = globalThis.navigator as never): boolean {
  return nav?.globalPrivacyControl === true;
}

/** Test seam: forget that Replay was started. */
export function resetApplyForTests(): void {
  replayStarted = false;
}
