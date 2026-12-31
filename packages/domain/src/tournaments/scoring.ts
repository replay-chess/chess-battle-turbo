// Arena scoring (phase-12 plan §8.1): the Lichess arena format. Base win 2 / draw 1 / loss 0; after two consecutive
// wins a player is "on fire" and every result is doubled until they fail to win; a draw before `earlyDrawPly` plies
// (counted from the game's start position) scores nothing. This is the reference function: the oracle for the SQL
// finish clause (`DB/src/live/fragments/tournament.ts`, proven equal by `DB/test/live/tournament-score.int.test.ts`)
// and the socket's optimistic preview. Pure: no Prisma, no env, no I/O (the socket and the client import it).

/**
 * `tournaments.scoring` (JSON column registry `ScoringV1` in `@repo/db/json`, plan §6.8): win and draw are fixed by
 * the registry, `fire` and `earlyDrawPly` (0..40) vary. Structurally equal to the registry's zod type
 * (`contract-parity.test.ts` checks both directions).
 */
export interface ScoringRules {
  v: 1;
  win: 2;
  draw: 1;
  fire: boolean;
  earlyDrawPly: number;
}

/** The column default (plan §6.1) and the only rules ADM-8b writes. */
export const DEFAULT_SCORING: Readonly<ScoringRules> = Object.freeze({ v: 1, win: 2, draw: 1, fire: true, earlyDrawPly: 20 });

/** Bounds of `earlyDrawPly` in the registry (`0..40`). */
export const EARLY_DRAW_PLY_MAX = 40;

export type Outcome = "win" | "draw" | "loss";

/** A participant's streak state before the game. */
export interface Before {
  streak: number;
  fire: boolean;
}

export interface Scored {
  points: number;
  streak: number;
  fire: boolean;
  earlyDraw: boolean;
}

/** A participant who has not played yet. */
export const FRESH: Readonly<Before> = Object.freeze({ streak: 0, fire: false });

export function scoreResult(b: Before, o: Outcome, plyCount: number, s: ScoringRules): Scored {
  const earlyDraw = o === "draw" && plyCount < s.earlyDrawPly; // 20 plies = 10 moves each, from the game's start position
  const base = o === "win" ? s.win : o === "draw" && !earlyDraw ? s.draw : 0;
  const points = s.fire && b.fire ? base * 2 : base; // on fire: win 4, draw 2, loss 0
  const streak = o === "win" ? b.streak + 1 : 0; // any non-win (draws included) resets
  return { points, streak, fire: s.fire && streak >= 2, earlyDraw };
}

/** The stored game outcome (`games.outcome`) seen from one side. */
export function outcomeFor(gameOutcome: "WHITE" | "BLACK" | "DRAW", color: "w" | "b"): Outcome {
  if (gameOutcome === "DRAW") return "draw";
  return (gameOutcome === "WHITE") === (color === "w") ? "win" : "loss";
}

/** The legacy `tournament_participants.points` increment (until contract step C7): 1 / 0.5 / 0. */
export function legacyPoints(o: Outcome): number {
  return o === "win" ? 1 : o === "draw" ? 0.5 : 0;
}

/** One participant's running totals, as the finish clause leaves `tournament_participants`. */
export interface Totals extends Before {
  score: number;
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
}

export const EMPTY_TOTALS: Readonly<Totals> = Object.freeze({
  score: 0,
  gamesPlayed: 0,
  wins: 0,
  draws: 0,
  losses: 0,
  streak: 0,
  fire: false,
});

/** Applies one scored game to a participant's totals (the `tpu` fragment's arithmetic). */
export function applyResult(t: Totals, o: Outcome, plyCount: number, s: ScoringRules): { totals: Totals; scored: Scored } {
  const scored = scoreResult(t, o, plyCount, s);
  return {
    scored,
    totals: {
      score: t.score + scored.points,
      gamesPlayed: t.gamesPlayed + 1,
      wins: t.wins + (o === "win" ? 1 : 0),
      draws: t.draws + (o === "draw" ? 1 : 0),
      losses: t.losses + (o === "loss" ? 1 : 0),
      streak: scored.streak,
      fire: scored.fire,
    },
  };
}

/** Folds a player's results in order: the totals plus each game's award. */
export function scoreSequence(
  games: readonly { outcome: Outcome; plyCount: number }[],
  s: ScoringRules,
): { totals: Totals; awards: Scored[] } {
  let totals: Totals = { ...EMPTY_TOTALS };
  const awards: Scored[] = [];
  for (const g of games) {
    const r = applyResult(totals, g.outcome, g.plyCount, s);
    totals = r.totals;
    awards.push(r.scored);
  }
  return { totals, awards };
}
