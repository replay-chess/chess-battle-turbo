/**
 * Stats tab maths (P10 §8.15, D3: computed on read). The DAL runs the one §8.15 statement (90-day window, one pool;
 * the public variant adds `source = 'REPLAY'`); this module turns its row into the `PlayerStatsDTO` contract:
 * phase accuracy weighted by moves per phase, the rating band, highlights, colour scores and the stat line.
 *
 * The pure helpers `bestWinStreak` and `colourScorePct` compute the same figures as the statement's gaps-and-islands
 * and colour aggregates over plain game rows, so the integration tests can compare the SQL with them on real rows.
 */
import { STATS_V1 } from "@repo/chess-analysis/codec";
import type { PhaseAcc, PlayerStatsDTO, Pool } from "@repo/contracts/http/players";

export const STATS_MIN_GAMES = 5;
export const STATS_PHASES = ["opening", "middlegame", "endgame"] as const;
export type StatsPhase = (typeof STATS_PHASES)[number];
export const BAND_MIN = 600;
export const BAND_MAX = 2200;
export const BAND_WIDTH = 200;

/** One analysed game's per-phase input: `game_players."phaseAccuracy"` (−1 = phase not reached) and `stats` (M6). */
export interface PhaseGame {
  pa: readonly number[] | null;
  st?: readonly number[] | null;
}

/**
 * §8.15 phase accuracy: `Σ(acc[p] · moves[p]) / Σ moves[p]` over analysed games where `acc[p] ≥ 0`, weights from
 * `stats[STATS_V1.PHASE_MOVES + p]`; a game without `stats` weighs 1 (before P6's column existed). `you` is rounded to
 * one decimal; null when no analysed game reached the phase.
 */
export function phaseAccuracy(games: readonly PhaseGame[]): Record<StatsPhase, { you: number | null; analysed: number }> {
  const out = {} as Record<StatsPhase, { you: number | null; analysed: number }>;
  STATS_PHASES.forEach((phase, p) => {
    let sum = 0;
    let weight = 0;
    let analysed = 0;
    for (const g of games) {
      const acc = g.pa?.[p];
      if (typeof acc !== "number" || !Number.isFinite(acc) || acc < 0) continue;
      const w = g.st ? (g.st[STATS_V1.PHASE_MOVES + p] ?? 0) : 1;
      if (w <= 0) continue;
      sum += acc * w;
      weight += w;
      analysed += 1;
    }
    out[phase] = { you: weight > 0 ? Math.round((sum / weight) * 10) / 10 : null, analysed };
  });
  return out;
}

/** §8.15 band: `[lo, lo + 200]`, `lo = clamp(round(rating / 100) × 100 − 100, 600, 2200)`. */
export function ratingBand(rating: number | null | undefined): { lo: number; hi: number; label: string } | null {
  if (typeof rating !== "number" || !Number.isFinite(rating)) return null;
  const lo = Math.min(BAND_MAX, Math.max(BAND_MIN, Math.round(rating / 100) * 100 - 100));
  const hi = lo + BAND_WIDTH;
  return { lo, hi, label: `players rated ${lo}–${hi}` };
}

export type GameResult = "WIN" | "DRAW" | "LOSS";

export interface StreakGame {
  result: GameResult;
  endedAt: Date;
  /** Tie-break of equal `endedAt` (the statement orders by `"endedAt", "gameId"`). */
  gameId: string | number | bigint;
  color?: "w" | "b";
}

function cmpGame(a: StreakGame, b: StreakGame): number {
  const d = a.endedAt.getTime() - b.endedAt.getTime();
  if (d !== 0) return d;
  const x = BigInt(a.gameId);
  const y = BigInt(b.gameId);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Longest run of consecutive wins; ties → the run that ended most recently (`ORDER BY count DESC, max DESC`). */
export function bestWinStreak(games: readonly StreakGame[]): { n: number; from: Date; to: Date } | null {
  const sorted = [...games].sort(cmpGame);
  let best: { n: number; from: Date; to: Date } | null = null;
  let run: { n: number; from: Date; to: Date } | null = null;
  for (const g of sorted) {
    if (g.result !== "WIN") {
      run = null;
      continue;
    }
    run = run ? { n: run.n + 1, from: run.from, to: g.endedAt } : { n: 1, from: g.endedAt, to: g.endedAt };
    if (!best || run.n > best.n || (run.n === best.n && run.to.getTime() >= best.to.getTime())) best = { ...run };
  }
  return best;
}

/** Score % with one colour: `round(100 × (W + ½D) / N)`; null without games in that colour. */
export function colourScorePct(games: readonly Pick<StreakGame, "result" | "color">[], color: "w" | "b"): number | null {
  const own = games.filter((g) => g.color === color);
  if (own.length === 0) return null;
  const wins = own.filter((g) => g.result === "WIN").length;
  const draws = own.filter((g) => g.result === "DRAW").length;
  return Math.round((100 * (wins + 0.5 * draws)) / own.length);
}

/**
 * §8.15 stat line (template; no LLM version is scheduled): the phase with the largest `you − band`; second person on
 * the own profile. Null with fewer than 5 analysed games or when no phase has both figures.
 */
export function statLine(
  phases: Record<StatsPhase, PhaseAcc>,
  analysedGames: number,
  subject: { self: boolean; name: string },
): string | null {
  if (analysedGames < STATS_MIN_GAMES) return null;
  let best: { phase: StatsPhase; you: number; band: number } | null = null;
  for (const phase of STATS_PHASES) {
    const { you, band } = phases[phase];
    if (you === null || band === null) continue;
    if (!best || you - band > best.you - best.band) best = { phase, you, band };
  }
  if (!best) return null;
  const who = subject.self ? "You are" : `${subject.name} is`;
  return `${who} strongest in the ${best.phase} (${Math.round(best.you)} vs ${Math.round(best.band)} for similar players).`;
}

/** The §8.15 statement's row, camel-cased by the DAL (game refs resolved). */
export interface StatsRow {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  pending: number;
  /** One entry per analysed game (`analysisStatus = 'DONE'`). */
  phases: readonly PhaseGame[];
  bestWin: { opponent: string; rating: number; gameRef: string; at: Date } | null;
  bestStreak: { n: number; from: Date; to: Date } | null;
  avgOpponent: number | null;
  whitePct: number | null;
  blackPct: number | null;
}

export interface StatsContext {
  pool: Pool;
  /** The headline pool's current rating (the band is built from it). */
  headlineRating: number | null;
  /** The P6 baseline's `phaseAccuracy` for the band's `lo` cell; null hides the ochre tick. */
  bandPhaseAccuracy: readonly [number, number, number] | null;
  /** `player_ratings.peak/peakAt` for the pool (all time). */
  highest: { rating: number; at: Date } | null;
  /** Legend position title or the game's opening name for the best win, when known. */
  bestWinTitle: string | null;
  subject: { self: boolean; name: string };
}

/** Builds the `PlayerStatsDTO` from the statement's row. */
export function assembleStats(row: StatsRow, ctx: StatsContext): PlayerStatsDTO {
  const acc = phaseAccuracy(row.phases);
  const band = ratingBand(ctx.headlineRating);
  const phases = Object.fromEntries(
    STATS_PHASES.map((phase, p) => [
      phase,
      {
        you: acc[phase].you,
        band: band && ctx.bandPhaseAccuracy ? (ctx.bandPhaseAccuracy[p] ?? null) : null,
        analysed: acc[phase].analysed,
      },
    ]),
  ) as Record<StatsPhase, PhaseAcc>;
  const title = ctx.bestWinTitle ? clipTitle(ctx.bestWinTitle, 20) : null;
  return {
    pool: ctx.pool,
    window: "90d",
    games: row.games,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    statLine: statLine(phases, row.phases.length, ctx.subject),
    phases,
    band,
    pendingAnalysis: row.pending,
    highlights: {
      highest: ctx.highest ? { rating: ctx.highest.rating, at: ctx.highest.at.toISOString() } : null,
      bestWin: row.bestWin
        ? { opponent: row.bestWin.opponent, rating: row.bestWin.rating, gameRef: row.bestWin.gameRef, title, at: row.bestWin.at.toISOString() }
        : null,
      bestStreak: row.bestStreak
        ? { n: row.bestStreak.n, from: row.bestStreak.from.toISOString(), to: row.bestStreak.to.toISOString() }
        : null,
      avgOpponent: row.avgOpponent === null ? null : Math.round(row.avgOpponent),
    },
    byColour: { whiteScorePct: row.whitePct, blackScorePct: row.blackPct },
    enough: row.games >= STATS_MIN_GAMES,
  };
}

/**
 * A title cut to `max` characters at a word boundary with an ellipsis ("Petrov's Defense: Three Knights" →
 * "Petrov's Defense…"), never mid-word (verify-1 UI 12: "Petrov's Defense: Th").
 */
export function clipTitle(title: string, max: number): string {
  const t = title.trim();
  if (t.length <= max) return t;
  const room = t.slice(0, max - 1);
  const space = room.lastIndexOf(" ");
  const cut = (space > 0 ? room.slice(0, space) : room).replace(/[\s:;,.\-–—]+$/, "");
  return `${cut}…`;
}
