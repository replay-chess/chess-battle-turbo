// TOURNAMENT_PODIUM's source on the web (phase-10 plan §8.9, phase-12 plan §8.7): podium finishes read from the rank
// P12's finalize freezes (`tournament_participants."finalRank"` ≤ 3 in a tournament with `finalizedAt` set). The
// statement lives in `@repo/domain/milestones/tournament-standings` because the worker (MILESTONES_EVALUATE and the
// p10-milestones backstop) runs the same one and cannot import apps/web; this module runs it through Prisma for web
// callers (scripts, the B14 backfill's verification, tests). Finalize (INT-11b) enqueues MILESTONES_EVALUATE for the
// podium members, so the award follows within a minute.

import { PODIUM_FINISHES_SQL, podiumOf, podiumWindowParam, type PodiumFinish } from "@repo/domain/milestones/tournament-standings";

export interface RawSql {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

/** Rank ≤ 3 finishes of these members in COMPLETED tournaments, optionally completed inside `[from, to)`. */
export async function podiumFinishes(
  db: RawSql,
  userIds: readonly bigint[],
  window: { from?: Date | null; to?: Date | null } = {},
): Promise<PodiumFinish[]> {
  if (userIds.length === 0) return [];
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
    PODIUM_FINISHES_SQL,
    userIds.map((id) => id.toString()),
    podiumWindowParam(window.from),
    podiumWindowParam(window.to),
  );
  return rows.map(podiumOf);
}

export type { PodiumFinish };
