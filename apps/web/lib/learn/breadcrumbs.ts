// P8 (phase-08 §10.2, FIX-2): client breadcrumbs for the Learn outbox flushes (`lessonEvents`, `openingDrills`) and
// the engine prefetch, so an error report from a lesson or a drill shows what was queued and sent before it. Counts
// and outcomes only: never a slug, a move, a FEN or a member ref. The SDK stays lazy (lib/sentry/lazy.ts).
import type { KindFlushOutcome } from "@/lib/offline/outbox";
import { withSentry } from "@/lib/sentry/lazy";

export type LearnCrumb = { category: "learn.outbox" | "learn.engine"; level: "info" | "warning"; message: string; data?: Record<string, number | string> };

/** The breadcrumb of one kind flush, or null when nothing happened (an empty queue, another tab holding the lock). */
export function flushCrumb(kind: "lessonEvents" | "openingDrills", o: Pick<KindFlushOutcome, "status" | "sent" | "pending">): LearnCrumb | null {
  if (o.status === "empty" || o.status === "busy") return null;
  const level = o.status === "sent" || o.status === "beacon" ? "info" : "warning";
  return { category: "learn.outbox", level, message: `${kind} flush ${o.status}`, data: { sent: o.sent, pending: o.pending } };
}

export function addLearnCrumb(crumb: LearnCrumb | null): void {
  if (crumb) withSentry((Sentry) => Sentry.addBreadcrumb(crumb));
}

/** Passes a flush outcome through, leaving its breadcrumb. */
export function crumbFlush(kind: "lessonEvents" | "openingDrills", p: Promise<KindFlushOutcome>): Promise<KindFlushOutcome> {
  return p.then((o) => {
    addLearnCrumb(flushCrumb(kind, o));
    return o;
  });
}

let enginePrefetchCrumbed = false;

/** One breadcrumb per page load when the engine prefetch is first asked for (intent or idle). */
export function enginePrefetchCrumb(trigger: "intent" | "idle"): void {
  if (enginePrefetchCrumbed) return;
  enginePrefetchCrumbed = true;
  addLearnCrumb({ category: "learn.engine", level: "info", message: "engine prefetch", data: { trigger } });
}
