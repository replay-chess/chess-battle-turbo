// Learn client telemetry (phase-08 plan §10.1 "C" events): the public catalogue islands send their events through
// `trackLearn()`. Every event is declared in `@repo/analytics` (src/events/learn.ts); this module imports TYPES only,
// so zod never reaches a public chunk (§9.5). Rules as P5's trackTrain(): the e2e telemetry sink first, PostHog only
// when loaded and not on a `/dev/**` demo route, never throws. Properties are closed: counts, slugs, visitor kinds;
// never a FEN, a move, the search text or a name (the e2e PII guard fails a spec on any of them).
import type { EventProps, LearnClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";
import { currentClientHint, type VisitorKind } from "@/lib/auth/client-hint";

export type { LearnClientEventName };

export function trackLearn<N extends LearnClientEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks a page.
  }
}

/**
 * The visitor kind right now, read from the cookie hint (not from `useVisitor()`, whose first post-hydration effect
 * still sees the server snapshot `out`). Client only; `out` on the server.
 */
export function visitorNow(): VisitorKind {
  if (typeof document === "undefined") return "out";
  try {
    return currentClientHint().kind;
  } catch {
    return "out";
  }
}

/** A click on a visitor-dependent CTA: the funnel event, plus `learn_paywall_hit` when a non-member is sent to pay. */
export function trackCtaClick(
  surface: EventProps<"legend_cta_clicked">["surface"],
  paywall: EventProps<"learn_paywall_hit">["surface"],
  slug: string | null,
  visitor: VisitorKind = visitorNow(),
): void {
  trackLearn("legend_cta_clicked", { surface, visitor, slug });
  if (visitor !== "member") trackLearn("learn_paywall_hit", { surface: paywall, visitor });
}
