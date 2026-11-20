// The tab's consent state (phase-11 plan §8.5, D6). Light and framework-free: the telemetry helpers ask it on every
// event (`analyticsAllowed()`), instrumentation-client.ts asks it at boot, ConsentRoot writes it.
//
// With NEXT_PUBLIC_CONSENT_BAR off (the default, interface check R0.1) there is no gate: every category reads as
// allowed, so PostHog, Replay and the e2e sink behave exactly as today. With it on, nothing is allowed until the
// `rc_consent` cookie says so (default deny, worldwide).
import { CONSENT_BAR } from "@/lib/p11/switches";
import { readConsent, type ConsentCookie } from "./cookie";

type Listener = (next: ConsentCookie | null, prev: ConsentCookie | null) => void;

let gate: boolean = CONSENT_BAR;
let loaded = false;
let current: ConsentCookie | null = null;
const listeners = new Set<Listener>();

function cookieString(): string {
  return typeof document === "undefined" ? "" : document.cookie;
}

/** Whether the consent gate is on in this build (NEXT_PUBLIC_CONSENT_BAR). */
export function consentGateOn(): boolean {
  return gate;
}

/** The stored choice (read from the cookie once per tab, then kept current by `setConsent`). */
export function getConsent(): ConsentCookie | null {
  if (!loaded) {
    loaded = true;
    current = readConsent(cookieString());
  }
  return current;
}

/** Re-reads the cookie (another tab may have chosen); notifies when it changed. Returns the current choice. */
export function refreshConsentFromCookie(): ConsentCookie | null {
  const before = getConsent();
  const next = readConsent(cookieString());
  if (serialized(next) !== serialized(before)) setConsent(next);
  return current;
}

function serialized(c: ConsentCookie | null): string {
  return c ? `${c.analytics}${c.replay}${c.marketing}${c.at}${c.anonId}` : "";
}

/** Records a new choice for this tab (the caller has written the cookie) and notifies the listeners. */
export function setConsent(next: ConsentCookie | null): void {
  const prev = getConsent();
  current = next;
  loaded = true;
  for (const fn of [...listeners]) {
    try {
      fn(next, prev);
    } catch {
      // A listener never breaks the others.
    }
  }
}

export function subscribeConsent(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Product analytics (PostHog, the e2e client sink): always with the gate off; otherwise only after consent. */
export function analyticsAllowed(): boolean {
  return !gate || getConsent()?.analytics === true;
}

/** Sentry Session Replay: always with the gate off (today's sampling); otherwise only after "Error replay" consent. */
export function replayAllowed(): boolean {
  return !gate || getConsent()?.replay === true;
}

/** Test seam: forget the state; `gateOn` overrides the build constant for the next reads. */
export function resetConsentStoreForTests(opts: { gateOn?: boolean } = {}): void {
  gate = opts.gateOn ?? CONSENT_BAR;
  loaded = false;
  current = null;
  listeners.clear();
}
