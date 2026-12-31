// The error pages' logic (phase-11 plan §4 S17/S18 "Transitions", §10.1 errors events, §10.3 Sentry rows; owner WP-D):
// the Event ID, the Sentry capture, the "Try again" bookkeeping, the report (Sentry feedback, else POST
// /api/feedback), and the global error's reload loop guard. Client code; the pure parts take their storage, clock and
// transport as arguments (route-error.test.ts).
//
// Event ID: the page makes it (32 hex) and hands it to Sentry (`captureException(error, { event_id })`), so the id on
// screen is the event's id once the SDK has loaded, and a report can name it even when the SDK never loads (the API
// fallback forwards it). The page shows the first 12 characters; Copy copies all 32.
import type { ERROR_500_BOUNDARIES } from "@repo/analytics";
import { loadedSentry, sentryEnabled, withSentry } from "@/lib/sentry/lazy";

export type ErrorBoundaryName = (typeof ERROR_500_BOUNDARIES)[number];

export const EVENT_ID_SHORT = 12;
/** sessionStorage: when "Try again" was pressed (ms) and how many times in this tab. */
export const RETRY_AT_KEY = "rc.err.retryAt";
export const RETRY_ATTEMPT_KEY = "rc.err.attempt";
/** The boundary mounting again this soon after a retry means the retry failed (`failed_again`). */
export const FAILED_AGAIN_MS = 10_000;
/** The global error's mount counter: { n, since } (ms). More than GE_MAX_RELOADS within GE_WINDOW_MS → clear caches. */
export const GE_COUNT_KEY = "rc.ge.count";
export const GE_WINDOW_MS = 60_000;
export const GE_MAX_RELOADS = 2;
/** The report text limit (CT http/feedback FEEDBACK_MESSAGE_MAX; route-error.test.ts compares them, no zod here). */
export const REPORT_MESSAGE_MAX = 2000;
/** The feedback route (registry `feedback.create`). */
export const FEEDBACK_PATH = "/api/feedback";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function sessionStore(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function get(s: Store | null, key: string): string | null {
  try {
    return s?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function set(s: Store | null, key: string, value: string): void {
  try {
    s?.setItem(key, value);
  } catch {
    // no storage: this page only
  }
}

function del(s: Store | null, key: string): void {
  try {
    s?.removeItem(key);
  } catch {
    // no storage
  }
}

/** A fresh Sentry event id: 32 lowercase hex characters. */
export function newEventId(random: () => string = () => crypto.randomUUID()): string {
  return random().replace(/-/g, "").toLowerCase().slice(0, 32).padEnd(32, "0");
}

export function shortEventId(id: string): string {
  return id.slice(0, EVENT_ID_SHORT);
}

/**
 * Read once on mount: did a "Try again" just fail? (The marker is consumed, so a later, unrelated error starts at
 * `default`.) Returns the attempt count of this tab too.
 */
export function consumeRetry(s: Store | null, now: number): { failedAgain: boolean; attempt: number } {
  const at = Number(get(s, RETRY_AT_KEY));
  del(s, RETRY_AT_KEY);
  const attempt = Number(get(s, RETRY_ATTEMPT_KEY)) || 0;
  return { failedAgain: Number.isFinite(at) && at > 0 && now - at >= 0 && now - at < FAILED_AGAIN_MS, attempt };
}

/** "Try again" pressed: stamp it and count the attempt (returned). */
export function markRetry(s: Store | null, now: number): number {
  const attempt = (Number(get(s, RETRY_ATTEMPT_KEY)) || 0) + 1;
  set(s, RETRY_AT_KEY, String(now));
  set(s, RETRY_ATTEMPT_KEY, String(attempt));
  return attempt;
}

/** The retry stamp is still there (nobody consumed it): the boundary did not come back, the retry worked. */
export function retryOutcomeAfter(s: Store | null, stampedAt: number): "succeeded" | "failed" {
  return get(s, RETRY_AT_KEY) === String(stampedAt) ? "succeeded" : "failed";
}

/** A route template for telemetry and the Sentry tag: P1's rule (lib/analytics/route-template.ts, FIX-1). */
export { routeTemplateOf } from "@/lib/analytics/route-template";

/** `direct` (no referrer), `internal` (this host) or the referrer's hostname. */
export function referrerHostOf(referrer: string, host: string): string {
  if (!referrer) return "direct";
  try {
    const h = new URL(referrer).hostname.toLowerCase();
    if (!h) return "direct";
    if (h === host.toLowerCase()) return "internal";
    return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(h) && h.length <= 253 ? h : "direct";
  } catch {
    return "direct";
  }
}

/** Reports the error to Sentry with the page's event id, the boundary and route template as tags, the digest as context. */
export function captureRouteError(error: Error & { digest?: string }, opts: { boundary: ErrorBoundaryName | "global"; eventId: string; route: string }): void {
  withSentry((Sentry) =>
    Sentry.captureException(error, {
      event_id: opts.eventId,
      captureContext: {
        tags: { boundary: opts.boundary, route_template: opts.route },
        ...(error.digest ? { contexts: { digest: { digest: error.digest } } } : {}),
      },
    }),
  );
}

/** Whether the browser SDK can take the report itself (else the API fallback). */
export function sentryReady(): boolean {
  return sentryEnabled() && loadedSentry() !== null;
}

export type ReportInput = { eventId: string; message: string; path: string };
export type ReportDeps = {
  sentry: (input: ReportInput) => boolean;
  post: (input: ReportInput) => Promise<{ ok: boolean; status: number }>;
};

/** Sentry feedback when the SDK is loaded, else POST /api/feedback. Rejects when neither took it. */
export async function sendErrorReport(input: ReportInput, deps: ReportDeps = defaultReportDeps): Promise<"sentry" | "api"> {
  if (deps.sentry(input)) return "sentry";
  const res = await deps.post(input);
  if (!res.ok) throw new Error(`feedback ${res.status}`);
  return "api";
}

const defaultReportDeps: ReportDeps = {
  sentry: ({ eventId, message, path }) => {
    const Sentry = sentryReady() ? loadedSentry() : null;
    if (!Sentry) return false;
    Sentry.captureFeedback({ message: message || "(no message)", associatedEventId: eventId, url: path, source: "error_page" });
    return true;
  },
  post: async ({ eventId, message, path }) => {
    const res = await fetch(FEEDBACK_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ eventId, message, path: path.slice(0, 200) }),
    });
    return { ok: res.ok, status: res.status };
  },
};

// ── Global error: the reload loop guard ──────────────────────────────────────────────────────────────────────────

/** Counts this mount; true when the page has come back more than GE_MAX_RELOADS times within GE_WINDOW_MS. */
export function noteGlobalErrorMount(s: Store | null, now: number): boolean {
  let n = 0;
  let since = now;
  try {
    const prev = JSON.parse(get(s, GE_COUNT_KEY) ?? "null") as { n?: unknown; since?: unknown } | null;
    if (prev && typeof prev.n === "number" && typeof prev.since === "number" && now - prev.since < GE_WINDOW_MS) {
      n = prev.n;
      since = prev.since;
    }
  } catch {
    // a bad value starts over
  }
  n += 1;
  set(s, GE_COUNT_KEY, JSON.stringify({ n, since }));
  return n > GE_MAX_RELOADS;
}

/** "Clear Cached Data and Reload": every service worker unregistered, every Cache Storage entry deleted, then reload. */
export async function clearCachedDataAndReload(): Promise<void> {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
  } catch {
    // keep going
  }
  try {
    if (typeof caches !== "undefined") await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  } catch {
    // keep going
  }
  del(sessionStore(), GE_COUNT_KEY);
  window.location.reload();
}
