// Tournament telemetry, client side (phase-12 plan §10.1 "List", "Join", "Lobby and arena", "Game over and results").
// Every event is declared in `@repo/analytics` (src/events/tournaments.ts) and this module imports TYPES only (zod never
// reaches the tournament chunks). Same rules as trackSettings(): the e2e telemetry sink first, then PostHog
// (posthog-client loads posthog-js itself on first use and only with consent), never on a `/dev/**` demo route, never
// throws. Properties are enums, counts, booleans and the public slug: never a tournament name, a username or an
// invite code.
import { useEffect, useRef } from "react";
import type { EventProps, tournamentsClientEvents } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export type TournamentEventName = keyof typeof tournamentsClientEvents;

function isDemoRoute(): boolean {
  if (typeof window === "undefined") return true;
  const p = window.location.pathname;
  return p === "/dev" || p.startsWith("/dev/");
}

export function trackTournament<N extends TournamentEventName>(name: N, props: EventProps<N>): void {
  try {
    if (isDemoRoute()) return;
    pushToTelemetrySink(name, props as Record<string, unknown>);
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks a tournament screen.
  }
}

/**
 * A view event once per mounted screen and `key` (null while the data it describes is not there yet; a new key, e.g.
 * another tab of the list, sends it again).
 */
export function useTournamentView<N extends TournamentEventName>(key: string | null, name: N, props: EventProps<N>): void {
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (key === null || sent.current === key) return;
    sent.current = key;
    trackTournament(name, props);
  });
}

/** A wait in ms for an event (clamped to the schema's 0…24 h). */
export function waitMs(since: number | null, now: number): number {
  if (since === null || !Number.isFinite(since)) return 0;
  return Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.round(now - since)));
}
