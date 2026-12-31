// The arena's Sentry spans (phase-12 plan §10.2): `tournament.pair_batch` (sampled 0.1), `tournament.scheduler.fire`
// with its `kind` (1.0) and `tournament.mirror.load` (1.0), the rates set by `tournamentTraceRate` in the socket's
// tracesSampler (src/instrument.ts). The INT-10 / INT-11 calls made inside a span carry its `sentry-trace` and `baggage`
// headers (Sentry's fetch instrumentation), so the web's internal routes (sampled 1.0 there) join the same trace.
// Without a DSN (tests, local runs) Sentry records nothing and the callback simply runs.
import * as Sentry from "@sentry/node";

export type TournamentSpanName = "tournament.pair_batch" | "tournament.scheduler.fire" | "tournament.mirror.load";

/** The sampling rate of a tournament span by name; null for any other span (the default rate applies). */
export function tournamentTraceRate(name: string | undefined): number | null {
  if (!name) return null;
  if (name === "tournament.pair_batch") return 0.1;
  if (name === "tournament.scheduler.fire" || name === "tournament.mirror.load") return 1;
  return null;
}

/** Runs `fn` inside the span (attributes: no user data, the slug and the kind only). */
export function tournamentSpan<T>(name: TournamentSpanName, attributes: Record<string, string | number>, fn: () => T): T {
  return Sentry.startSpan({ name, op: "tournament", attributes }, fn);
}
