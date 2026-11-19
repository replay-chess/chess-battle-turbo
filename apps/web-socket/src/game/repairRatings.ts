// The rating guard's repair path (phase-09 plan 8.6, 7.5; build plan: moved here from PKG/db because only the socket
// runs it). The finish statement's `pr` upsert applies a player's new rating only `WHERE player_ratings.games =
// EXCLUDED.games - 1`: the values the socket computed from must still be the stored ones. Fewer than 2 rows written
// (a concurrent change of a member's pool row, practically impossible: one live rated game per member) leaves the game
// finished and one or both ratings unapplied. Then this runs ONE interactive transaction:
//
//   1. SELECT … FROM player_ratings WHERE "userId" = ANY($ids) AND pool = $pool FOR UPDATE (both rows locked);
//   2. per side: the row already carries THIS game (games = the finish's games AND "updatedAt" = the game's end,
//      the values the pr CTE writes) → keep the finish's update; otherwise recompute from the CURRENT row (inflated to
//      the game's start like the session did) against the opponent's pre-game value, with the same updateAfterGame;
//   3. upsert the recomputed side(s) (seed anchors only on a first row, never overwritten);
//   4. UPDATE game_players "ratingBefore" / "ratingAfter" / "ratingDelta" of both rows of the game.
//
// Idempotent: a second repair finds both rows carrying the game and only rewrites game_players with the same values.
// The caller counts `ratings.guard_retry`, sends `ratings_repaired`, and emits `game:result` only after this settled;
// if it fails too, `game:result.ratings` is null and the recompute tool (plan 6.10) is the fix.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { updateAfterGame, type RatingUpdate } from "@repo/game-core/rating";
import { finishPlanOf, ratedSideOf, scoreOf, type FinishPlan, type RatedSide, type SessionRating } from "./ratedGame";
import { ratingOfRow, type PoolRating, type RatingRow } from "./ratingCache";

type Side = "w" | "b";

/** A client that can run an interactive transaction (PrismaClient). */
export interface TransactionRunner {
  $transaction<R>(fn: (tx: SqlClient) => Promise<R>, options?: { maxWait?: number; timeout?: number }): Promise<R>;
}

/** Interactive transactions only for accept and this never-path (plan 9.2): maxWait 2000, timeout 5000. */
export const REPAIR_TX = { maxWait: 2_000, timeout: 5_000 } as const;

export interface RepairInput {
  gameId: bigint;
  rating: SessionRating;
  winner: Side | null;
  endedAt: Date;
}

export interface RepairResult {
  updates: { w: RatingUpdate; b: RatingUpdate };
  /** The sides this repair (re)computed and wrote; the others already carried the game. */
  repaired: Side[];
  /** What each side's row now holds (for the rating cache). */
  values: { w: PoolRating; b: PoolRating };
}

interface LockedRow extends RatingRow {
  userId: bigint;
}

const sameInstant = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) < 1;

/** The rows the finish would have written, the rows found, and what to write: pure (unit-tested). */
export function planRepair(
  input: RepairInput,
  rows: readonly LockedRow[],
): { plan: FinishPlan; sides: Record<Side, { applied: boolean; side: RatedSide; update: RatingUpdate }> } {
  const plan = finishPlanOf(input.rating, input.winner, input.endedAt);
  const sr = input.rating;
  const edge = (side: Side) => (side === "w" ? sr.edgeWhite : sr.edgeWhite === 0 ? 0 : -sr.edgeWhite);
  const score = scoreOf(input.winner);
  const out = {} as Record<Side, { applied: boolean; side: RatedSide; update: RatingUpdate }>;
  for (const side of ["w", "b"] as const) {
    const mine = sr[side];
    const opp = sr[side === "w" ? "b" : "w"];
    const row = rows.find((r) => r.userId === mine.userId);
    const finishSide = plan.input[side];
    if (row && row.games === finishSide.games && sameInstant(row.updatedAt, input.endedAt)) {
      out[side] = { applied: true, side: mine, update: plan.updates[side] };
      continue;
    }
    const current = row
      ? ratedSideOf(mine.userId, mine.userRef, ratingOfRow(row), sr.startAt)
      : // No row any more (deleted meanwhile): the session's own pre-game value, a first row.
        { ...mine, seed: { from: null, rating: mine.pre.rating, rd: mine.pre.rd } };
    const s = side === "w" ? score : ((1 - score) as typeof score);
    out[side] = { applied: false, side: current, update: updateAfterGame(current.pre, opp.pre, s, edge(side)) };
  }
  return { plan, sides: out };
}

function valueAfter(side: RatedSide, u: RatingUpdate, endedAt: Date): PoolRating {
  return {
    rating: u.rating,
    rd: u.rd,
    vol: u.vol,
    games: u.games,
    peak: u.peak,
    peakAt: u.peakChanged ? endedAt.getTime() : side.peakAt,
    updatedAt: endedAt.getTime(),
    exact: true,
    row: true,
    seededFrom: side.seed.from,
    seedRating: side.seed.rating,
    seedRd: side.seed.rd,
  };
}

/** Runs the repair transaction (see the header). Throws when the database refuses; the caller sends `ratings: null`. */
export async function repairRatings(db: TransactionRunner, input: RepairInput): Promise<RepairResult> {
  const { rating: sr } = input;
  const ids = [sr.w.userId, sr.b.userId];
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedRow[]>(Prisma.sql`
      SELECT "userId", pool::text AS pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating", "seedRd",
             "updatedAt"
        FROM player_ratings
       WHERE "userId" = ANY(${ids}::bigint[]) AND pool = ${sr.pool}::"TimeClass"
       FOR UPDATE`);
    const { sides } = planRepair(input, rows);
    for (const side of ["w", "b"] as const) {
      const { applied, side: s, update: u } = sides[side];
      if (applied) continue;
      const peakAt = u.peakChanged ? input.endedAt : s.peakAt !== null ? new Date(s.peakAt) : input.endedAt;
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating",
                                    "seedRd", "updatedAt")
        VALUES (${s.userId}::bigint, ${sr.pool}::"TimeClass", ${u.rating}::real, ${u.rd}::real, ${u.vol}::real, ${u.games}::int,
                ${u.peak}::smallint, (${peakAt}::timestamptz AT TIME ZONE 'UTC'), ${s.seed.from}::varchar(12),
                ${s.seed.rating}::real, ${s.seed.rd}::real, (${input.endedAt}::timestamptz AT TIME ZONE 'UTC'))
        ON CONFLICT ("userId", pool) DO UPDATE
           SET rating = EXCLUDED.rating, rd = EXCLUDED.rd, volatility = EXCLUDED.volatility, games = EXCLUDED.games,
               peak = GREATEST(COALESCE(player_ratings.peak, 0), EXCLUDED.peak),
               "peakAt" = CASE WHEN EXCLUDED.peak > COALESCE(player_ratings.peak, 0) THEN EXCLUDED."peakAt"
                               ELSE player_ratings."peakAt" END,
               "updatedAt" = EXCLUDED."updatedAt"`);
    }
    const w = sides.w.update;
    const b = sides.b.update;
    await tx.$executeRaw(Prisma.sql`
      UPDATE game_players
         SET "ratingBefore" = CASE color WHEN 'w' THEN ${w.before}::smallint ELSE ${b.before}::smallint END,
             "ratingAfter" = CASE color WHEN 'w' THEN ${w.after}::smallint ELSE ${b.after}::smallint END,
             "ratingDelta" = CASE color WHEN 'w' THEN ${w.delta}::smallint ELSE ${b.delta}::smallint END,
             "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE "gameId" = ${input.gameId}::bigint AND rated`);
    return {
      updates: { w, b },
      repaired: (["w", "b"] as const).filter((side) => !sides[side].applied),
      values: { w: valueAfter(sides.w.side, w, input.endedAt), b: valueAfter(sides.b.side, b, input.endedAt) },
    };
  }, REPAIR_TX);
}
