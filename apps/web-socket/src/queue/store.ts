// The queue's database port (phase-09 plan 7.4, 7.5, 7.7, 8.2.5): three statements, each one round trip, each with
// the 8 s budget and ONE immediate retry on a fresh connection after a transient Neon error (P1017, 57P01, 08006, 08003:
// the compute suspended). A transient retry is counted `ws.queue.create_transient`, never as a creation failure.
//
//   identity(ref)        users.id, the avatar and every player_ratings row of the member (≤ 3 rows): what the token
//                        does not carry. Once per member per process (the rating cache keeps it); it doubles as the
//                        Neon prewarm (plan 7.7: "the cold-cache rating read … doubles as the prewarm"). P10 adds the
//                        member's block set to the same statement (`"blockedRefs"`); `blocks(ref)` re-reads it alone
//                        only for a warm member whose 60 s cached set went stale.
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
  /**
   * P10: the refs this member blocked or was blocked by, read in the same statement (so a cold join stays ONE
   * statement, phase-09 plan 7.4). Absent when the row source did not carry the column.
   */
  blocks?: Set<string>;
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
  /**
   * P10 (phase-10 plan §7.4): the refs this member blocked or was blocked by (≤ tens of rows; replay_realtime reads
   * only user_blocks' two id columns). Optional so in-memory test stores need not implement it.
   */
  blocks?(userRef: string): Promise<Set<string>>;
  /**
   * P10 (verify-2 N1): of `targets`, the refs `watcherRef` may watch right now: public profiles with no block between
   * the pair in either direction. ONE statement (users by ref, user_blocks by both keys); replay_realtime reads
   * users."visibility" for it (socket.p10.sql). Optional, like `blocks`.
   */
  presenceAllowed?(watcherRef: string, targets: readonly string[]): Promise<Set<string>>;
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
  /** P10: identitySql's `"blockedRefs"` (the same array on every row of the member). */
  blockedRefs?: string[] | null;
}

/** The identity read: users by referenceId (unique) + player_ratings_pkey (≤ 3 rows). Exported for EXPLAIN and tests. */
export function identitySql(userRef: string): Prisma.Sql {
  return Prisma.sql`
    SELECT u.id, u."profilePictureUrl" AS "avatarUrl", r.pool::text AS pool, r.rating, r.rd, r.volatility, r.games, r.peak,
           r."peakAt", r."seededFrom", r."seedRating", r."seedRd", r."updatedAt",
           ARRAY(SELECT o."referenceId"
                   FROM user_blocks b
                   JOIN users o ON o.id = CASE WHEN b."blockerId" = u.id THEN b."blockedId" ELSE b."blockerId" END
                  WHERE b."blockerId" = u.id OR b."blockedId" = u.id) AS "blockedRefs"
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
  const identity: Identity = { userId: first.id, avatarUrl: first.avatarUrl, rows: ratings };
  if (first.blockedRefs !== undefined) identity.blocks = new Set(first.blockedRefs ?? []);
  return identity;
}

export const IDENTITY_BUDGET_MS = 8_000;

/** P10: both directions of a member's blocks as the other members' refs (`user_blocks_pkey` + `user_blocks_blockedId_idx`). */
export function blocksSql(userRef: string): Prisma.Sql {
  return Prisma.sql`
    SELECT o."referenceId" AS ref
      FROM users me
      JOIN user_blocks b ON b."blockerId" = me.id OR b."blockedId" = me.id
      JOIN users o ON o.id = CASE WHEN b."blockerId" = me.id THEN b."blockedId" ELSE b."blockerId" END
     WHERE me."referenceId" = ${userRef}`;
}

/** P10: the watchable targets of one `presence:watch` (see QueueStore.presenceAllowed). */
export function presenceAllowedSql(watcherRef: string, targets: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT t."referenceId" AS ref
      FROM users t
     WHERE t."referenceId" = ANY(${[...targets]}::text[]) AND t.visibility <> 'PRIVATE'
       AND NOT EXISTS (
         SELECT 1 FROM users w JOIN user_blocks b
             ON (b."blockerId" = w.id AND b."blockedId" = t.id) OR (b."blockerId" = t.id AND b."blockedId" = w.id)
          WHERE w."referenceId" = ${watcherRef})`;
}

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
    blocks: (userRef) =>
      withTransientRetry(
        () => withBudget("queue_blocks", IDENTITY_BUDGET_MS, () => db.$queryRaw<{ ref: string }[]>(blocksSql(userRef))),
        { reset, onTransient: transient("queue_blocks") },
      ).then((rows) => ok(new Set(rows.map((r) => r.ref)))),
    presenceAllowed: (watcherRef, targets) =>
      withTransientRetry(
        () => withBudget("presence_allowed", IDENTITY_BUDGET_MS, () => db.$queryRaw<{ ref: string }[]>(presenceAllowedSql(watcherRef, targets))),
        { reset, onTransient: transient("presence_allowed") },
      ).then((rows) => ok(new Set(rows.map((r) => r.ref)))),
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
