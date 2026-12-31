// The page-load half of `slow_request` (fix-r3, lost-request diagnostics): reads this page's navigation timing once
// after `load`. Pure and import-free, so instrumentation-client.ts can run it on every page and load the reporter
// (./system-events.ts, a lazy chunk) only when the load was slow.

export const SLOW_DOCUMENT_MS = 5_000;

export type SlowDocument = {
  phase: "no_headers" | "body_pending";
  durationMs: number;
  sw: boolean;
  /** Request sent → the middleware saw it (Server-Timing `mwt`, epoch ms; outside production only), or null. */
  reachMs: number | null;
};

type NavTiming = Pick<PerformanceNavigationTiming, "startTime" | "requestStart" | "responseStart" | "responseEnd" | "workerStart"> & {
  serverTiming?: readonly { name: string; description: string }[];
};

/** The slow load's phase at the mark (no first byte yet, or the body still streaming), or null for a load under it. */
export function slowDocumentOf(nav: NavTiming | undefined, slowMs: number = SLOW_DOCUMENT_MS, timeOrigin = 0): SlowDocument | null {
  if (!nav || nav.responseEnd <= 0) return null;
  const firstByte = nav.responseStart - nav.startTime;
  const total = nav.responseEnd - nav.startTime;
  if (total < slowMs) return null;
  const mwt = Number(nav.serverTiming?.find((e) => e.name === "mwt")?.description ?? NaN);
  const sentAt = timeOrigin + (nav.requestStart > 0 ? nav.requestStart : nav.startTime);
  const reachMs = Number.isFinite(mwt) && mwt > 0 && timeOrigin > 0 ? Math.max(-600_000, Math.min(600_000, Math.round(mwt - sentAt))) : null;
  return { phase: firstByte >= slowMs ? "no_headers" : "body_pending", durationMs: Math.round(total), sw: nav.workerStart > 0, reachMs };
}

/** This page's own load, when it was slow. Never throws. */
export function currentSlowDocument(slowMs: number = SLOW_DOCUMENT_MS): SlowDocument | null {
  try {
    return slowDocumentOf(performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined, slowMs, performance.timeOrigin);
  } catch {
    return null;
  }
}
