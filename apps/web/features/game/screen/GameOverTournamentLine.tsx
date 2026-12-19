"use client";

// The tournament variant of P2's result card (phase-12 plan §4.7, board V4TournamentGameOver `over_tournament`):
// - the tournament line in the card's `tournament` slot (after the rating line, before accuracy): "+2 points · 3rd of 24
//   · 18:42 left in the arena", "+4 points · 2× streak · …" on fire, "0 points · early draw (before move 10) · …", or
//   "This game was aborted. No points either way.";
// - the CTAs instead of Rematch / New Game: [Find Match] (sends `tournament:find_match`, then goes to /t/{slug} where the
//   arena shows `searching`) and [Back to Arena] while the arena is open; once it has closed, "Waiting for the last
//   games" until it is finalized, then [See Results] → /t/{slug}/results. [New Game] stays as a text link.
// The values come from `game:result.tournament` (recorded by GamePanel's useTournamentGame) or, after a reload, from the
// snapshot's game_players values; the card makes no request for them. Only the closed-arena case reads the public
// tournament snapshot (TOU-2, CDN-cached) once, to know whether the results are out. Behind `tournaments-v3`, players
// only (useArenaInfo).

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { EventProps, TournamentsClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { trackGame } from "@/lib/analytics/game-events";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";
import { getRealtime } from "@/lib/realtime/connection";
import { useCountdown } from "../clock/useCountdown";
import { BUTTONS } from "../copy";
import { useController, useGame, useView } from "./GameContext";
import {
  ARENA_COPY,
  arenaClock,
  markFinalized,
  resultLine,
  useArenaFinalized,
  useStripLive,
  useTournamentResult,
  type ArenaInfo,
  type ArenaResult,
} from "./tournament";
import { useArenaInfo } from "./zones/TournamentStrip";

export const ARENA_BUTTONS = {
  findMatch: "Find Match",
  backToArena: "Back to Arena",
  seeResults: "See Results",
} as const;

/** Arena telemetry from the card (P12's client events; same rules as trackGame: test sink, PostHog off /dev). */
function trackArena<N extends TournamentsClientEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the game.
  }
}

const finishedSent = new Set<string>();

/** The arena clock seen by the card: closed by the block, the live strip values, the result, or the server clock. */
function useArenaClosed(info: ArenaInfo, result: ArenaResult | null | undefined): { closed: boolean; leftMs: number } {
  const controller = useController();
  const ref = useGame((g) => g.state.ref);
  const serverNow = useGame((g) => g.state.serverNow);
  const live = useStripLive(ref);
  const endsAt = live?.endsAt ?? result?.endsAt ?? info.endsAt;
  const closedBy = info.arenaClosed || !!live?.closed || !!result?.arenaClosed;
  const cd = useCountdown(closedBy ? null : endsAt, controller.serverNow, 0, serverNow);
  return arenaClock({ endsAt, arenaClosed: closedBy }, closedBy ? endsAt : endsAt - cd.ms);
}

export function GameOverTournamentLine() {
  const info = useArenaInfo();
  return info ? <TournamentLine info={info} /> : null;
}

function TournamentLine({ info }: { info: ArenaInfo }) {
  const ref = useGame((g) => g.state.ref);
  const r = useView().result;
  const result = useTournamentResult(ref);
  const clock = useArenaClosed(info, result);

  useEffect(() => {
    if (!result || finishedSent.has(ref)) return;
    finishedSent.add(ref);
    trackArena("tournament_game_finished", {
      points_awarded: Math.min(4, result.points),
      fire: result.fire,
      rank: result.place,
      of: result.of,
    });
  }, [ref, result]);

  if (!r) return null;
  let text: string;
  if (r.method === "aborted") text = ARENA_COPY.aborted;
  else if (result === undefined) text = ARENA_COPY.scoring;
  else if (result === null) text = ARENA_COPY.unscored;
  else text = resultLine({ ...result, arenaClosed: clock.closed, endsAt: result.endsAt }, r.kind, result.endsAt - clock.leftMs);
  return (
    <span
      className="g-mono"
      style={{ fontSize: "0.8125rem", fontWeight: 500 }}
      data-testid="game-result-tournament"
      data-points={result ? result.points : undefined}
      data-fire={result?.fire ? "" : undefined}
    >
      {/* The line breaks only between its parts, never inside "48:34 left in the arena" (verify-1 UI finding 15), and
          the separator travels with the part after it, so no line ends on a dangling "·" (verify-2 UI finding 9). */}
      {text.split(" · ").map((part, i) => (
        <span key={i}>
          {i > 0 ? " " : null}
          <span style={{ whiteSpace: "nowrap" }}>{i > 0 ? `· ${part}` : part}</span>
        </span>
      ))}
    </span>
  );
}

/** The card's CTA row for an arena game (replaces Rematch / New Game; Share stays the card's). */
export function GameOverTournamentCtas({ newHref }: { newHref: string }) {
  const info = useArenaInfo();
  return info ? <TournamentCtas info={info} newHref={newHref} /> : null;
}

function TournamentCtas({ info, newHref }: { info: ArenaInfo; newHref: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const ref = useGame((g) => g.state.ref);
  const result = useTournamentResult(ref);
  const clock = useArenaClosed(info, result);
  const finalized = useArenaFinalized(info.slug);
  const [finding, setFinding] = useState(false);
  const slug = info.slug;
  const arenaHref = `/t/${encodeURIComponent(slug)}`;

  // Open arena: warm the room module so Find Match sends its command at once. Closed: one public read says whether
  // the results are out (`tournament:ended` marks it too, through GamePanel's room subscription).
  useEffect(() => {
    let alive = true;
    if (!clock.closed) {
      void import("@/features/tournaments/useTournamentRoom").catch(() => undefined);
      return;
    }
    if (finalized) return;
    void import("@/features/tournaments/queries")
      .then((m) => qc.fetchQuery(m.tournamentDetailQuery(slug, false)))
      .then((snap) => {
        if (alive && snap.tournament.phase === "finished") markFinalized(slug);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [clock.closed, finalized, qc, slug]);

  const findMatch = async () => {
    if (finding) return;
    setFinding(true);
    trackGame("game_over_cta", { cta: "find_match" });
    trackArena("arena_find_match_clicked", { from_game_over: true });
    const rt = getRealtime();
    try {
      // The arena store goes to `searching` synchronously inside findMatch; the arena page shows the ack's outcome.
      if (rt) {
        const m = await import("@/features/tournaments/useTournamentRoom");
        void m.findMatch(rt, slug, Date.now);
      }
    } finally {
      router.push(arenaHref);
    }
  };

  return (
    <>
      {!clock.closed ? (
        <button type="button" className="g-act" style={{ flex: "1 1 0" }} onClick={() => void findMatch()} disabled={finding} data-testid="arena-find-match">
          {ARENA_BUTTONS.findMatch}
        </button>
      ) : null}
      {clock.closed && finalized ? (
        <Link
          className="g-act"
          style={{ flex: "1 1 0" }}
          href={`${arenaHref}/results`}
          onClick={() => trackGame("game_over_cta", { cta: "see_results" })}
          data-testid="arena-see-results"
        >
          {ARENA_BUTTONS.seeResults}
        </Link>
      ) : null}
      {clock.closed && !finalized ? (
        <span className="g-soft" role="status" style={{ flex: "1 1 100%", fontSize: "0.8125rem", alignSelf: "center" }} data-testid="arena-waiting">
          {ARENA_COPY.waiting}
        </span>
      ) : null}
      {!(clock.closed && finalized) ? (
        <Link
          className="g-act"
          style={{ flex: "1 1 0" }}
          href={arenaHref}
          onClick={() => trackGame("game_over_cta", { cta: "back_to_arena" })}
          data-testid="arena-back"
        >
          {ARENA_BUTTONS.backToArena}
        </Link>
      ) : null}
      <Link
        className="g-btn-t"
        style={{ minHeight: 44, order: 10, flex: "1 1 100%" }}
        href={newHref}
        onClick={() => trackGame("game_over_cta", { cta: "new_game" })}
        data-testid="arena-new-game"
      >
        {BUTTONS.newGame}
      </Link>
    </>
  );
}
