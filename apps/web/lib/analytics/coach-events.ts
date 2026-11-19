// AI coach telemetry, client side (phase-07 plan §10.1). Every event is declared in `@repo/analytics`
// (src/events/coach.ts); this module imports TYPES only, so zod never reaches the coach chunks. Same rules as
// trackTrain(): the e2e telemetry sink first, PostHog only when loaded and not on a `/dev/**` demo route, never throws.
// Properties are closed: lengths, counts, keys and enums. Never a question or answer text, a FEN, a SAN, a ref or an
// opponent name (the e2e PII guard fails a spec on any of them). Plies leave the client bucketed to multiples of 10.
import type { CoachClientEventName, EventProps } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "./shell-events";

export type { CoachClientEventName };

export function trackCoach<N extends CoachClientEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the coach.
  }
}

/** The `from` search param values that name an entry point (§4.2.1); anything else is `direct`. */
const OPEN_SOURCES = ["moment", "summary", "complete", "archive", "bank", "palette", "phone_topbar", "shortcut", "compare"] as const;
export type CoachOpenSource = (typeof OPEN_SOURCES)[number] | "direct";

/** `coach_opened.source` from the URL's `from` (analytics only; never trusted for anything else). */
export function coachOpenSource(from: string | null | undefined): CoachOpenSource {
  return (OPEN_SOURCES as readonly string[]).includes(from ?? "") ? (from as CoachOpenSource) : "direct";
}

/** A ply rounded down to a multiple of 10 (the registry's ply bucket; no exact move number leaves the client). */
export function coachPlyBucket(ply: number): number {
  return Math.min(1_200, Math.max(0, Math.floor(ply / 10) * 10));
}

/** `coach_rate_limited` from a 429: `burst` for `rate_limited`, else the fair-use cap that was hit. */
export function coachRateLimitedProps(
  code: "rate_limited" | "fair_use_limit",
  fairUseScope: "day" | "month" | "trial" | "cost" | null,
  retryAfterSec: number | undefined,
): EventProps<"coach_rate_limited"> {
  return {
    code,
    scope: code === "rate_limited" ? "burst" : (fairUseScope ?? "day"),
    retryAfterSec: Math.max(0, Math.min(3_000_000, Math.round(retryAfterSec ?? 0))),
  };
}

/** Whole seconds since a message was created (`coach_show_on_board` / `coach_listen` / `coach_copy`). */
export function messageAgeSec(createdAt: string | number, now: number): number {
  const t = typeof createdAt === "number" ? createdAt : Date.parse(createdAt);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.min(31_536_000, Math.floor((now - t) / 1000)));
}
