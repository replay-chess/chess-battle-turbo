// The connection state machine behind useOnline() (phase-11 plan §8.9, S19, D13). Pure: lib/offline/useOnline.ts
// feeds it browser events, probe results and clock ticks, and runs the probes it asks for.
//
//   navigator.onLine false (an `offline` event)              → offline, now
//   `online` event, the 15 s timer while offline, Retry     → checking: probe GET /api/health (no-store, 4 s)
//   probe ok (`r.ok && json.data.ok`)                       → back_online for 4 s (then online) if we were offline,
//                                                             else stays online; consecutive failures reset
//   probe failed while offline/checking                     → offline, the 15 s timer restarts
//   probe failed while online (a query failed with a network error first: captive portal)
//                                                           → one failure is noted; two in a row → offline
// `checking` and `offline` both count as offline for the app (queries paused, network-only actions disabled).

export type OnlineStatus = "online" | "offline" | "checking" | "back_online";

export type OnlineState = {
  status: OnlineStatus;
  /** When the device went offline (for the offline duration bucket), else null. */
  offlineSince: number | null;
  /** While offline: when the next automatic probe runs (the "Retrying on its own in 0:15" timer). */
  nextProbeAt: number | null;
  /** back_online ends at this time. */
  backUntil: number | null;
  /** Consecutive failed probes while the browser says it is online (captive portal detection). */
  failures: number;
  /** A probe is in flight (no second one starts). */
  probing: boolean;
};

export type OnlineEvent =
  | { type: "browser_offline"; at: number }
  | { type: "browser_online"; at: number }
  | { type: "probe_start"; at: number }
  | { type: "probe_ok"; at: number }
  | { type: "probe_failed"; at: number }
  | { type: "tick"; at: number };

/** Automatic retry while offline. */
export const RETRY_EVERY_MS = 15_000;
/** "Back online" lasts this long, then the chip goes. */
export const BACK_ONLINE_MS = 4_000;
/** One probe's budget (AbortSignal.timeout). */
export const PROBE_TIMEOUT_MS = 4_000;
/** Two failed probes in a row while navigator.onLine is true = a captive portal (or a dead upstream). */
export const CAPTIVE_FAILURES = 2;
/** The offline page shows "Checking…" at least this long, so a fast answer does not flash. */
export const CHECKING_MIN_MS = 1_400;

export function initialOnlineState(navigatorOnline: boolean, now: number): OnlineState {
  return navigatorOnline
    ? { status: "online", offlineSince: null, nextProbeAt: null, backUntil: null, failures: 0, probing: false }
    : { status: "offline", offlineSince: now, nextProbeAt: now + RETRY_EVERY_MS, backUntil: null, failures: 0, probing: false };
}

export function isOnlineStatus(status: OnlineStatus): boolean {
  return status === "online" || status === "back_online";
}

function goOffline(s: OnlineState, at: number): OnlineState {
  return {
    status: "offline",
    offlineSince: s.offlineSince ?? at,
    nextProbeAt: at + RETRY_EVERY_MS,
    backUntil: null,
    failures: 0,
    probing: false,
  };
}

export function onlineReducer(s: OnlineState, e: OnlineEvent): OnlineState {
  switch (e.type) {
    case "browser_offline":
      return goOffline(s, e.at);
    case "browser_online":
      // The browser thinks the link is back; only a probe can say the app is reachable.
      return isOnlineStatus(s.status) ? s : { ...s, status: "checking", probing: true, nextProbeAt: null };
    case "probe_start":
      if (s.probing) return s;
      return isOnlineStatus(s.status) ? { ...s, probing: true } : { ...s, status: "checking", probing: true, nextProbeAt: null };
    case "probe_ok":
      if (isOnlineStatus(s.status)) return { ...s, failures: 0, probing: false };
      return { status: "back_online", offlineSince: null, nextProbeAt: null, backUntil: e.at + BACK_ONLINE_MS, failures: 0, probing: false };
    case "probe_failed": {
      if (!isOnlineStatus(s.status)) return goOffline(s, e.at);
      const failures = s.failures + 1;
      return failures >= CAPTIVE_FAILURES ? goOffline(s, e.at) : { ...s, failures, probing: false };
    }
    case "tick":
      if (s.status === "back_online" && s.backUntil !== null && e.at >= s.backUntil) {
        return { ...s, status: "online", backUntil: null };
      }
      return s;
  }
}

/** True when a probe is due now (the 15 s timer while offline). */
export function probeDue(s: OnlineState, now: number): boolean {
  return s.status === "offline" && !s.probing && s.nextProbeAt !== null && now >= s.nextProbeAt;
}

/** Seconds left on the automatic retry (0 when due or not offline). */
export function secondsToRetry(s: OnlineState, now: number): number {
  if (s.status !== "offline" || s.nextProbeAt === null) return 0;
  return Math.max(0, Math.ceil((s.nextProbeAt - now) / 1000));
}

/** "0:15". */
export function mmss(seconds: number): string {
  const n = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

/** P1's envelope: `{ data: { ok: true, … } }` with a 2xx. */
export function healthOk(status: number, body: unknown): boolean {
  if (status < 200 || status >= 300 || !body || typeof body !== "object") return false;
  const data = (body as { data?: { ok?: unknown } }).data;
  return Boolean(data && data.ok === true);
}
