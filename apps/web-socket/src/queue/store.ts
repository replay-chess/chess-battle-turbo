// The queue's database port (phase-09 plan 7.4, 7.5, 7.7, 8.2.5): three statements, each one round trip, each with
// the 8 s budget and ONE immediate retry on a fresh connection after a transient Neon error (P1017, 57P01, 08006, 08003:
// the compute suspended). A transient retry is counted `ws.queue.create_transient`, never as a creation failure.
//
//   identity(ref)        users.id, the avatar and every player_ratings row of the member (≤ 3 rows): what the token
//                        does not carry. Once per member per process (the rating cache keeps it); it doubles as the
//                        Neon prewarm (plan 7.7: "the cold-cache rating read … doubles as the prewarm").
//   createMatchedGame()  @repo/db/live's single CTE (games + both game_players rows), idempotent on the socket's ref.
//   prewarm()            `SELECT 1`, fire-and-forget (prewarm.ts decides when).
import { Prisma } from "@repo/db";
import {
  abortGame,
  createMatchedGame,
  createPoolReset,
  prewarm as prewarmDb,
  withTransientRetry,
  type CreateMatchedGameInput,
  type CreateMatchedGameResult,
  type SqlClient,
} from "@repo/db/live";
import type { RatedPool, RatingRow } from "../game/ratingCache";
import type { Metrics } from "../ports";
import { QUEUE_METRICS } from "./metrics";

export interface Identity {
  userId: bigint;
  avatarUrl: string | null;
  rows: RatingRow[];
}

export interface QueueStore {
  /** Null when no user has this ref. */
  identity(userRef: string): Promise<Identity | null>;
  /**
   * The creation statement within `budgetMs`. A budget overrun rejects with BudgetExceeded but cannot cancel the
   * statement: its outcome is unknown, and when the statement still returns a row later, `onLate` receives it (the caller
   * either adopts that game through a retry with the same ref, or aborts it).
   */
  createMatchedGame(
    input: CreateMatchedGameInput,
    budgetMs: number,
    onLate?: (late: CreateMatchedGameResult) => void,
  ): Promise<CreateMatchedGameResult>;
  /** Aborts a matched game nobody was told about (abortedBy "stale"); false when it was no longer in progress. */
  abortUnannounced(gameId: bigint): Promise<boolean>;
  prewarm(): void;
  /** Epoch ms of this store's last successful statement (null before the first). */
  lastStatementAt(): number | null;
}

export class BudgetExceeded extends Error {
  constructor(op: string, ms: number) {
    super(`${op} exceeded its ${ms} ms budget`);
    this.name = "BudgetExceeded";
  }
}

/** The statement outlived its budget: it may still commit (the outcome is unknown, not a failure). */
export function isBudgetExceeded(error: unknown): error is BudgetExceeded {
  return error instanceof BudgetExceeded;
}

/**
 * `fn()` within `ms`. The budget cannot cancel a statement already sent: when it resolves after the budget, `onLate`
 * gets the value (regression: orphan-matched-game, verify-1 correctness #1).
 */
function withBudget<T>(op: string, ms: number, fn: () => PromiseLike<T>, onLate?: (late: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    const t = setTimeout(() => {
      expired = true;
      reject(new BudgetExceeded(op, ms));
    }, ms);
    t.unref?.();
    Promise.resolve(fn()).then(
      (v) => {
        clearTimeout(t);
        if (expired) onLate?.(v);
        else resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

interface IdentityRow {
  id: bigint;
  avatarUrl: string | null;
  pool: string | null;
  rating: number | null;
  rd: number | null;
  volatility: number | null;
  games: number | null;
  peak: number | null;
  peakAt: Date | null;
  seededFrom: string | null;
  seedRating: number | null;
  seedRd: number | null;
  updatedAt: Date | null;
}

/** The identity read: users by referenceId (unique) + player_ratings_pkey (≤ 3 rows). Exported for EXPLAIN and tests. */
export function identitySql(userRef: string): Prisma.Sql {
  return Prisma.sql`
    SELECT u.id, u."profilePictureUrl" AS "avatarUrl", r.pool::text AS pool, r.rating, r.rd, r.volatility, r.games, r.peak,
           r."peakAt", r."seededFrom", r."seedRating", r."seedRd", r."updatedAt"
      FROM users u
      LEFT JOIN player_ratings r ON r."userId" = u.id AND r.pool IN ('BULLET', 'BLITZ', 'RAPID')
     WHERE u."referenceId" = ${userRef}`;
}

export function identityOf(rows: readonly IdentityRow[]): Identity | null {
  const first = rows[0];
  if (!first) return null;
  const ratings: RatingRow[] = [];
  for (const r of rows) {
    if (r.pool === null || r.rating === null || r.rd === null || r.volatility === null || r.games === null || r.updatedAt === null) continue;
    ratings.push({
      pool: r.pool as RatedPool,
      rating: r.rating,
      rd: r.rd,
      volatility: r.volatility,
      games: r.games,
      peak: r.peak,
      peakAt: r.peakAt,
      seededFrom: r.seededFrom,
      seedRating: r.seedRating,
      seedRd: r.seedRd,
      updatedAt: r.updatedAt,
    });
  }
  return { userId: first.id, avatarUrl: first.avatarUrl, rows: ratings };
}

export const IDENTITY_BUDGET_MS = 8_000;

export function createQueueStore(deps: {
  db: SqlClient & { $disconnect(): Promise<void> };
  metrics: Metrics;
  now(): number;
}): QueueStore {
  const { db, metrics, now } = deps;
  const reset = createPoolReset(db);
  let last: number | null = null;
  const ok = <T>(v: T): T => {
    last = now();
    return v;
  };
  const transient = (op: string) => () => {
    metrics.count(QUEUE_METRICS.createTransient, { op });
    metrics.count("ws.persist.reconnect", { op });
  };
  return {
    identity: (userRef) =>
      withTransientRetry(
        () => withBudget("queue_identity", IDENTITY_BUDGET_MS, () => db.$queryRaw<IdentityRow[]>(identitySql(userRef))),
        { reset, onTransient: transient("queue_identity") },
      ).then((rows) => ok(identityOf(rows))),
    createMatchedGame: (input, budgetMs, onLate) =>
      withTransientRetry(() => withBudget("queue_create", budgetMs, () => createMatchedGame(db, input), onLate), {
        reset,
        onTransient: transient("queue_create"),
      }).then(ok),
    abortUnannounced: (gameId) =>
      abortGame(db, { gameId, abortedBy: "stale", endedAt: new Date(now()) }).then((r) => ok(r.aborted)),
    prewarm() {
      void prewarmDb(db).then(
        () => ok(undefined),
        () => undefined,
      );
    },
    lastStatementAt: () => last,
  };
}
