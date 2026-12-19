// The standings delta reducer (phase-12 plan §5.4 "Standings delta reducer", §8.5, D12-13). Pure and unit-tested
// (standings.test.ts). The cached value is TanStack's infinite data over TOU-6 pages: the top K loaded rows and the
// standings `version`. A `tournament:standings_delta { version, of, rows ≤ 2 }` carries the socket mirror's ranks
// (`rank`, `prevRank`), so the client never sorts or breaks ties itself:
//   - `version <= local`      → ignore (a duplicate, or an event older than the snapshot);
//   - `version > local + 1`   → refetch with `minVersion = version` (a gap; the URL differs from the cached one, §9.3);
//   - `version === local + 1` → remove the changed rows by player ref, insert each at `rank − 1` in ascending rank
//     order (unchanged rows keep their relative order, so this is exact), drop rows beyond K, renumber, set `version`.
//     A changed row ranked beyond K is not inserted.
// The viewer's own rank when it is outside the loaded prefix follows the shift rule in `shiftRank`.
import type { StandingRow } from "@repo/contracts/http/tournaments";

/** One cached TOU-6 page: the response data plus the rank cursor of the next page (null: the last page). */
export type StandingsPage = { version: number; total: number; rows: StandingRow[]; nextAfter: number | null };

/** TanStack's `InfiniteData<StandingsPage, number | undefined>` (structural, so this module needs no TanStack import). */
export type StandingsCache = { pages: StandingsPage[]; pageParams: unknown[] };

export type StandingsDelta = { version: number; of: number; rows: StandingRow[] };

export type DeltaOutcome =
  | { kind: "ignore" }
  | { kind: "refetch"; minVersion: number }
  | { kind: "apply"; next: StandingsCache };

/** The version of the cached standings (−1 when nothing is cached). */
export function localVersion(cache: StandingsCache | undefined): number {
  return cache?.pages[0]?.version ?? -1;
}

/** Every loaded row, in rank order. */
export function loadedRows(cache: StandingsCache | undefined): StandingRow[] {
  return cache ? cache.pages.flatMap((p) => p.rows) : [];
}

const sameRow = (a: StandingRow, b: StandingRow) => a.player.ref !== null && a.player.ref === b.player.ref;

/**
 * Applies one delta to the cached pages. `cache` undefined (nothing loaded yet) → ignore: the first fetch brings the
 * current version.
 */
export function applyStandingsDelta(cache: StandingsCache | undefined, delta: StandingsDelta): DeltaOutcome {
  if (!cache || cache.pages.length === 0) return { kind: "ignore" };
  const local = localVersion(cache);
  if (delta.version <= local) return { kind: "ignore" };
  if (delta.version > local + 1) return { kind: "refetch", minVersion: delta.version };

  const before = loadedRows(cache);
  const previousTotal = cache.pages[0]!.total;
  // K: the loaded prefix. When every player was loaded, the prefix is the whole field (a late entry who just finished
  // a first game is then inserted, not dropped).
  const k = before.length >= previousTotal ? Math.max(before.length, delta.of) : before.length;

  const changed = [...delta.rows].sort((a, b) => a.rank - b.rank);
  const rows = before.filter((r) => !changed.some((c) => sameRow(r, c)));
  for (const c of changed) {
    if (c.rank > k) continue;
    rows.splice(Math.min(c.rank - 1, rows.length), 0, c);
  }
  const kept = rows.slice(0, k).map((r, i) => (r.rank === i + 1 ? r : { ...r, rank: i + 1 }));
  return { kind: "apply", next: repage(cache, kept, delta.version, delta.of) };
}

/** Splits the rows back into the cached page sizes (the last page takes the rest) with the new version and total. */
function repage(cache: StandingsCache, rows: StandingRow[], version: number, total: number): StandingsCache {
  const pages: StandingsPage[] = [];
  let at = 0;
  cache.pages.forEach((page, i) => {
    const last = i === cache.pages.length - 1;
    const take = last ? rows.length - at : Math.min(page.rows.length, rows.length - at);
    const slice = rows.slice(at, at + Math.max(0, take));
    at += slice.length;
    const lastRank = slice.length ? slice[slice.length - 1]!.rank : at;
    pages.push({ version, total, rows: slice, nextAfter: last && at >= total ? null : lastRank });
  });
  return { pages, pageParams: cache.pageParams };
}

/**
 * The viewer's rank after a delta when the viewer's own row is not among the loaded rows (§5.4): for each changed row,
 * `prevRank < myRank && rank >= myRank` → one place up; `prevRank > myRank && rank <= myRank` → one place down. A row
 * with no previous rank (a first scored game) counts as coming from below. The viewer's own row in the delta wins.
 */
export function shiftRank(myRank: number | null, myRef: string | null, rows: readonly StandingRow[]): number | null {
  const own = myRef ? rows.find((r) => r.player.ref === myRef) : undefined;
  if (own) return own.rank;
  if (myRank === null) return null;
  let next = myRank;
  for (const r of rows) {
    const prev = r.prevRank ?? Number.POSITIVE_INFINITY;
    if (prev < myRank && r.rank >= myRank) next -= 1;
    else if (prev > myRank && r.rank <= myRank) next += 1;
  }
  return Math.max(1, next);
}

/** The viewer's row among the loaded rows, if any. */
export function findMine(cache: StandingsCache | undefined, myRef: string | null): StandingRow | null {
  if (!myRef) return null;
  return loadedRows(cache).find((r) => r.player.ref === myRef) ?? null;
}

/** The infinite cache built from one TOU-6 response (the RSC seed and the first client fetch). */
export function standingsCacheOf(data: { version: number; total: number; rows: StandingRow[] }, nextAfter: number | null): StandingsCache {
  return { pages: [{ ...data, nextAfter }], pageParams: [undefined] };
}
