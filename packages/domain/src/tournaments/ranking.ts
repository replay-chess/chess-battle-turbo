// Standings order (phase-12 plan D12-13, §8.5): score DESC, gamesPlayed ASC, joinOrder ASC, everywhere (the SQL
// windows, the socket's standings mirror, finalize). Fewer games ranks higher at an equal score; the join order (a
// per-tournament counter assigned under the tournament row lock, so unique and equal to commit order) breaks the
// remaining ties. Ranks are unique: no shared podium places. Pure: the socket and the client import it.

export interface RankKey {
  score: number;
  gamesPlayed: number;
  /** NULL only on legacy rows before backfill B7; sorts last, as Postgres' default `ASC NULLS LAST` does. */
  joinOrder: number | null;
}

/** Negative when `a` ranks above `b`. */
export function compareStanding(a: RankKey, b: RankKey): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.gamesPlayed !== b.gamesPlayed) return a.gamesPlayed - b.gamesPlayed;
  if (a.joinOrder === b.joinOrder) return 0;
  if (a.joinOrder === null) return 1;
  if (b.joinOrder === null) return -1;
  return a.joinOrder - b.joinOrder;
}

/** A sorted copy with unique 1-based ranks (equal keys keep their input order). */
export function rankStandings<T extends RankKey>(rows: readonly T[]): (T & { rank: number })[] {
  return [...rows].sort(compareStanding).map((r, i) => ({ ...r, rank: i + 1 }));
}

/**
 * The same order as an SQL `ORDER BY` list for a `tournament_participants` alias, for `ROW_NUMBER() OVER (ORDER BY …)`
 * and keyset pages (e.g. `rankOrderSql("p")` → `p.score DESC, p."gamesPlayed" ASC, p."joinOrder" ASC`). The alias is
 * a code constant, never user input.
 */
export function rankOrderSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new RangeError(`rankOrderSql: bad alias ${JSON.stringify(alias)}`);
  return `${alias}.score DESC, ${alias}."gamesPlayed" ASC, ${alias}."joinOrder" ASC`;
}
