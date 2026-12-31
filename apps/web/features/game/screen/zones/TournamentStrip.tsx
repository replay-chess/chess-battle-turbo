"use client";

// The arena strip of a tournament game (phase-12 plan §4.6, board V4TournamentGame `tournament`): P2's zone slot while
// no other zone is active (study, the first-move window, viewing, reconnecting, … keep their priority), so it adds no
// height to the board budget. "Friday Opera Arena" over "18:42 LEFT · YOU’RE 3RD · 14 PTS" and [Standings] → /t/{slug};
// phones (BoardStage's stack mode under 600 px wide) read "18:42 · 3RD · 14 PTS" on one line; iPad portrait (stack mode,
// ≥ 600 px) keeps the full line (plan §4.6 collapses it on phones only; verify-1-cycle-2 UI 2). After `endsAt`: "ARENA CLOSED · THIS GAME
// STILL COUNTS". Behind `tournaments-v3`; nothing renders for a game without an arena block.
//
// `useTournamentGame()` (called once by GamePanel, which is mounted for the whole game) owns the realtime side:
// - the arena room in strip mode (P12-E1's `subscribeTournamentRoom(…, { mode: "strip" })`: `tournament:watch`, a
//   non-critical `lobby` hold), loaded on demand so the room code is not in the game page's first chunk;
// - the strip's live values from `tournament:standings_delta` (own row, else the rank-shift rule), `ending_soon` and
//   `ended`;
// - `game:result.tournament` for the result card, and the reload seed of a finished game (the RSC snapshot's values).
// It is a player-only feature: spectators keep P2's spectating zone and see no tournament line.

import { useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { QueryClientContext } from "@tanstack/react-query";
import type { TournamentEndingSoonEvent, TournamentEndedEvent, TournamentStandingsDeltaEvent } from "@repo/contracts/socket/tournament";
import { useFlag } from "@/lib/flags/client";
import { getRealtime } from "@/lib/realtime/connection";
import { useCountdown } from "../../clock/useCountdown";
import { useController, useGame } from "../GameContext";
import {
  applyStripDelta,
  ARENA_COPY,
  markFinalized,
  recordTournamentResult,
  resultOfSnapshot,
  seedTournamentResult,
  setStripLive,
  stripLiveFor,
  stripLiveOf,
  stripText,
  tournamentOf,
  useStripLive,
  withLive,
  type ArenaInfo,
} from "../tournament";

/** The arena block of this game when the strip and the tournament result line apply (flag on, a player). */
export function useArenaInfo(): ArenaInfo | null {
  const on = useFlag("tournaments-v3");
  const state = useGame((g) => g.state);
  if (!on || state.mode !== "TOURNAMENT" || state.you.role !== "player") return null;
  return tournamentOf(state);
}

/**
 * The panel header's right side for an arena game: "Arena · 5+3" while it runs (§4.6, board `tournament`), the arena's
 * name once it has ended (board `over_tournament`: "Friday Opera Arena").
 */
export function arenaHeaderRight(info: ArenaInfo | null, tcLabel: string | null | undefined, ended = false): string | null {
  if (!info) return null;
  return ended ? info.name : `Arena · ${tcLabel ?? "untimed"}`;
}

/** GamePanel's hook: the room, the strip's live values and the result for the card (see the header). */
export function useTournamentGame(): void {
  const info = useArenaInfo();
  const ref = useGame((g) => g.state.ref);
  const side = useGame((g) => (g.state.you.role === "player" ? (g.state.you.color ?? null) : null));
  const myRef = useGame((g) => (side ? g.state.players[side].ref : null));
  const endedAtRender = useGame((g) => g.state.phase === "ended");
  // useContext, not useQueryClient(): demo and bot screens outside a QueryProvider render this panel too.
  const qc = useContext(QueryClientContext);
  // The first state this screen rendered: for a finished game it is the RSC snapshot, whose arena block carries the
  // game's own game_players values (a later join ack carries the arena totals instead).
  const [seed] = useState(() => (endedAtRender && info ? resultOfSnapshot(info) : undefined));
  const slug = info?.slug ?? null;
  // The latest block (a join/sync ack replaces it), read when an event arrives.
  const latest = useRef(info);
  useEffect(() => {
    latest.current = info;
  });

  useEffect(() => {
    if (seed !== undefined) seedTournamentResult(ref, seed);
  }, [ref, seed]);

  // A join/sync ack brings the mirror's current values: they replace whatever the deltas had built (a finalize seen
  // here stays).
  const ackKey = info ? `${info.place}|${info.of}|${info.points}|${info.fire}|${info.endsAt}|${info.arenaClosed}` : null;
  useEffect(() => {
    const cur = latest.current;
    if (ackKey === null || !cur) return;
    const finalized = stripLiveFor(ref)?.finalized ?? false;
    const next = stripLiveOf(cur);
    setStripLive(ref, { ...next, closed: next.closed || finalized, finalized });
  }, [ackKey, ref]);

  useEffect(() => {
    const rt = getRealtime();
    if (!slug || !rt || !qc) return;
    const live = () => {
      const cur = latest.current;
      return stripLiveFor(ref) ?? (cur ? stripLiveOf(cur) : null);
    };
    const offs: (() => void)[] = [
      rt.on<{ ref?: string; tournament?: unknown }>("game:result", (p) => {
        if (p?.ref !== ref || !("tournament" in p)) return;
        recordTournamentResult(ref, p.tournament ?? null, side);
      }),
      rt.on<TournamentStandingsDeltaEvent>("tournament:standings_delta", (e) => {
        const prev = live();
        if (e?.slug === slug && prev) setStripLive(ref, applyStripDelta(prev, e, myRef));
      }),
      rt.on<TournamentEndingSoonEvent>("tournament:ending_soon", (e) => {
        const prev = live();
        if (e?.slug === slug && prev && typeof e.endsAt === "number") setStripLive(ref, { ...prev, endsAt: e.endsAt });
      }),
      rt.on<TournamentEndedEvent>("tournament:ended", (e) => {
        if (e?.slug !== slug) return;
        markFinalized(slug);
        const prev = live();
        if (prev) setStripLive(ref, { ...prev, closed: true, finalized: true });
      }),
    ];
    // The room itself (watch + `lobby` hold), from P12-E1's module, loaded on demand.
    let alive = true;
    let leave: (() => void) | null = null;
    void import("@/features/tournaments/useTournamentRoom").then((m) => {
      if (!alive) return;
      leave = m.subscribeTournamentRoom(rt, qc, slug, { mode: "strip", myRef }, {
        now: Date.now,
        sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
        random: Math.random,
      });
    });
    return () => {
      alive = false;
      for (const off of offs) off();
      leave?.();
    };
  }, [slug, ref, side, myRef, qc]);
}

export function TournamentStrip() {
  const info = useArenaInfo();
  const ref = useGame((g) => g.state.ref);
  const serverNow = useGame((g) => g.state.serverNow);
  const live = useStripLive(ref);
  const controller = useController();
  const shown = info ? withLive(info, live) : null;
  // The arena clock on the server clock; ticks only while the strip is mounted and the arena is open.
  const cd = useCountdown(shown && !shown.arenaClosed ? shown.endsAt : null, controller.serverNow, 0, serverNow);
  if (!shown) return null;
  // `cd.ms` starts from the snapshot's serverNow on the server and the client alike (hydration-safe), then ticks.
  const text = stripText(shown, shown.arenaClosed ? Number.POSITIVE_INFINITY : shown.endsAt - cd.ms);
  return (
    <div className="g-zone" data-variant="row" data-testid="tournament-strip" data-closed={text.closed ? "" : undefined}>
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span className="g-short-hide" style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} data-testid="tournament-strip-name">
          {text.name}
        </span>
        <span className="g-mono g-soft" style={{ fontSize: "0.75rem" }} role="timer" aria-live="off" data-testid="tournament-strip-line">
          <span className="g-tstrip__full">{text.parts.map((p) => p.text).join(" · ")}</span>
          <span className="g-tstrip__phone">{text.parts.map((p) => p.phoneText).join(" · ")}</span>
        </span>
      </span>
      <Link
        className="g-btn-t"
        href={`/t/${encodeURIComponent(shown.slug)}`}
        prefetch={false}
        style={{ minHeight: 44, alignSelf: "center", flex: "none" }}
        aria-label={ARENA_COPY.standingsLabel(shown.name)}
        data-testid="tournament-strip-standings"
      >
        {ARENA_COPY.standings}
      </Link>
    </div>
  );
}
