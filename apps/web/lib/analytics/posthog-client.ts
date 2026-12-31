// The PostHog browser client, loaded on demand (FIX-1). `posthog-js` (~105 kB gzipped with its recorder) used to be a
// static import of instrumentation-client.ts and of every event helper, so it shipped in the shared chunk of every
// route, even where no key is set (local, CI, the test builds) and on the public share page, whose Lighthouse gate
// (G5) it held down. Now it is a separate chunk that only loads when NEXT_PUBLIC_POSTHOG_KEY is set: instrumentation-
// client.ts calls `loadPosthog` once, and the helpers go through `withPosthog`, which runs at once when the client is
// ready and otherwise queues (bounded) until the init finishes. Without a key nothing is loaded or queued.
//
// Phase 11 (plan D6, §8.5; WP-G): with NEXT_PUBLIC_CONSENT_BAR on, the client is also consent-gated: nothing is loaded,
// queued or captured until the visitor allows analytics (lib/consent/store.ts `analyticsAllowed()`); the boot path
// (lib/consent/apply.ts) loads it after the choice. With the switch off `analyticsAllowed()` is always true, so this
// module behaves exactly as before (interface check R0.1).
import type { PostHog } from "posthog-js";
import { analyticsAllowed, consentGateOn, getConsent } from "@/lib/consent/store";

/** Calls made before the client finished loading wait here (oldest dropped past the cap). */
export const POSTHOG_QUEUE_MAX = 100;

let client: PostHog | null = null;
let loading = false;
const queue: ((ph: PostHog) => void)[] = [];

function enabled(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_POSTHOG_KEY) && typeof window !== "undefined" && analyticsAllowed();
}

/** Loads and initialises the client once (instrumentation-client.ts), then runs what was queued. */
export function loadPosthog(
  init: (ph: PostHog) => void,
  importer: () => Promise<{ default: PostHog }> = () => import("posthog-js"),
): void {
  if (!enabled() || loading || client) return;
  loading = true;
  void importer()
    .then(({ default: ph }) => {
      // Consent withdrawn while the client was loading (Accept all, then Reject before the chunk arrived): never start it.
      if (!enabled()) {
        loading = false;
        queue.length = 0;
        return;
      }
      init(ph);
      client = ph;
      for (const fn of queue.splice(0)) {
        try {
          fn(ph);
        } catch {
          // Telemetry never breaks the app.
        }
      }
    })
    .catch(() => {
      queue.length = 0;
    });
}

/** Runs `fn` with the initialised client, now or once it has loaded; a no-op without a key. */
export function withPosthog(fn: (ph: PostHog) => void): void {
  if (!enabled()) return;
  if (client) {
    try {
      fn(client);
    } catch {
      // Telemetry never breaks the app.
    }
    return;
  }
  if (queue.length >= POSTHOG_QUEUE_MAX) queue.shift();
  queue.push(fn);
}

// ── Events before the consent bar is answered (fix-r28) ─────────────────────────────────────────────────────────────
// While the visitor has not answered the bar (no stored choice), a captured event is neither sent nor lost: up to
// PENDING_MAX wait in memory with their name, properties and the time they happened. Nothing is written to a cookie or
// to storage and nothing leaves the browser. `flushPendingEvents()` (lib/consent/apply.ts, when the visitor allows
// analytics) sends them with their own timestamps; `dropPendingEvents()` (a rejection, a withdrawal) and leaving the
// page forget them. A visitor who already declined is never buffered. With the consent bar off nothing is ever held.

/** At most this many events wait for the visitor's answer (the first ones are kept: they are the landing's). */
export const PENDING_MAX = 50;

type PendingEvent = { name: string; props: Record<string, unknown>; at: number; onSend?: () => void };
const pending: PendingEvent[] = [];
let unloadArmed = false;

/** The bar is on and the visitor has not answered yet (a stored rejection is an answer). */
function undecided(): boolean {
  return consentGateOn() && getConsent() === null;
}

/**
 * Keeps an event for the visitor's answer; false when it was not kept (not in a browser, already answered, or the
 * buffer is full). `onSend` runs when (and only when) the event is sent.
 */
export function holdPendingEvent(name: string, props: Record<string, unknown>, onSend?: () => void): boolean {
  if (typeof window === "undefined" || !undecided() || pending.length >= PENDING_MAX) return false;
  pending.push({ name, props: { ...props }, at: Date.now(), ...(onSend ? { onSend } : {}) });
  if (!unloadArmed && typeof window.addEventListener === "function") {
    unloadArmed = true;
    // Leaving the page ends the wait: nothing outlives the document.
    window.addEventListener("pagehide", dropPendingEvents);
  }
  return true;
}

/** How many events wait for the visitor's answer (tests, the dev consent page). */
export function pendingEventCount(): number {
  return pending.length;
}

/**
 * Sends what was held while the bar was unanswered, each event with the time it happened. A no-op (and the buffer is
 * emptied) unless analytics is allowed now. Returns how many were sent.
 */
export function flushPendingEvents(): number {
  const held = pending.splice(0);
  try {
    if (!analyticsAllowed()) return 0;
    for (const e of held) {
      e.onSend?.();
      capturePosthog(e.name, e.props, new Date(e.at));
    }
    return held.length;
  } catch {
    return 0;
  }
}

/** Forgets what was held (a rejection, a withdrawal, leaving the page). */
export function dropPendingEvents(): void {
  pending.length = 0;
}

// ── Events tracked just before the page is left (fix-r29) ───────────────────────────────────────────────────────────
// posthog-js batches events and posts the batch a few seconds later. An event tracked right before a full-page
// navigation (the redirect to the payment provider, the billing portal, an OAuth start, a sign-out) sat in that batch
// when the document went away: `pricing_cta_clicked{plan:lifetime}` and the client `checkout_started` never arrived.
// These events are sent at once with `navigator.sendBeacon`, which the browser completes after the page is gone.
// The list is here, not at the call sites, so every per-area helper (trackBilling, trackSettings, trackAuth, …) gets
// it. `markLeaving()` does the same for whatever else is tracked in the next few seconds (a call site that is about
// to assign `location`).

/** Events that are followed by a full-page navigation away. */
export const LEAVE_EVENTS: ReadonlySet<string> = new Set([
  // → the payment provider's checkout, the billing portal
  "pricing_cta_clicked",
  "checkout_started",
  "checkout_start_failed",
  "billing_portal_opened",
  "payment_update_clicked",
  "plan_switch_confirmed",
  // → an OAuth provider (Google / Apple through Clerk, Lichess account link)
  "auth_signup_started",
  "auth_signin_submitted",
  "account_link_started",
  "onb_link_lichess_clicked",
  // → sign-out (a full load of the landing)
  "onb_signed_out",
]);

/** How long after `markLeaving()` captures still go by beacon. */
export const LEAVING_WINDOW_MS = 5_000;
let leavingUntil = 0;

/**
 * Call right before `location.assign(…)` to another document. What posthog-js still holds in its batch is handed to
 * `sendBeacon` now (its own unload step, run early: the queue is emptied, so nothing is sent twice if the page stays),
 * and events tracked in the next few seconds go by beacon too. Never throws.
 */
export function markLeaving(now: number = Date.now()): void {
  leavingUntil = now + LEAVING_WINDOW_MS;
  try {
    (client as unknown as { _requestQueue?: { unload?: () => void } } | null)?._requestQueue?.unload?.();
  } catch {
    // Telemetry never breaks a navigation.
  }
}

/** `capture` options of an event that must outlive the page, or null for the normal batch. */
export function leaveOptionsFor(event: string, now: number = Date.now()): { transport: "sendBeacon"; send_instantly: true } | null {
  return LEAVE_EVENTS.has(event) || now < leavingUntil ? { transport: "sendBeacon", send_instantly: true } : null;
}

/**
 * `posthog.capture` through the lazy client; `timestamp`: when the event happened, if not now (fix-r28).
 * Before the consent bar is answered the event is held (above) instead of dropped. fix-r29: an event that precedes a
 * full-page navigation is sent at once by beacon (above).
 */
export function capturePosthog(event: string, props: Record<string, unknown>, timestamp?: Date): void {
  if (!timestamp && !analyticsAllowed() && Boolean(process.env.NEXT_PUBLIC_POSTHOG_KEY)) {
    holdPendingEvent(event, props);
    return;
  }
  const leave = leaveOptionsFor(event);
  withPosthog((ph) => {
    if (timestamp || leave) ph.capture(event, props, { ...(timestamp ? { timestamp } : {}), ...(leave ?? {}) });
    else ph.capture(event, props);
  });
}

/** The initialised client, or null (not loaded, loading, or no key). For consent changes (lib/consent/apply.ts). */
export function loadedPosthog(): PostHog | null {
  return client;
}

/** Drops whatever waits for the client (a withdrawal must not send what was queued before it). */
export function clearPosthogQueue(): void {
  queue.length = 0;
}

/** Test seam: forget the client and the queue. */
export function resetPosthogClientForTests(): void {
  client = null;
  loading = false;
  queue.length = 0;
  pending.length = 0;
  leavingUntil = 0;
}
