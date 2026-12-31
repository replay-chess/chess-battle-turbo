// The standings delta reducer (phase-12 plan §12.1 `standings.test.ts`, §5.4): in-order apply by rank insertion,
// duplicates ignored, a gap refetches with `minVersion`, a changed row ranked beyond K is dropped, the prefix is cut at
// K, and the viewer's rank shifts by ±1 in both directions. The expected orders are computed independently with the
// domain comparator (`compareStanding`: score DESC, games ASC, join order ASC, D12-13) over the whole field.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StandingRow } from "@repo/contracts/http/tournaments";
import { compareStanding } from "@repo/domain/tournaments/ranking";
import { applyStandingsDelta, findMine, loadedRows, shiftRank, standingsCacheOf, type StandingsCache } from "./standings";

type P = { ref: string; name: string; score: number; games: number; joinOrder: number };

const person = (p: P) => ({ ref: p.ref, username: p.name, displayName: p.name, initials: p.name.slice(0, 2).toUpperCase(), avatarUrl: null, rating: 1200 });
const refOf = (i: number) => `cm${String(i).padStart(3, "0")}playerref0000000000x`;

/** The whole field ranked by the domain comparator (what the socket mirror computes). */
function rank(field: P[]): StandingRow[] {
  const sorted = [...field].sort((a, b) => compareStanding({ score: a.score, gamesPlayed: a.games, joinOrder: a.joinOrder }, { score: b.score, gamesPlayed: b.games, joinOrder: b.joinOrder }));
  return sorted.map((p, i) => ({ rank: i + 1, prevRank: null, player: person(p), games: p.games, score: p.score, w: 0, d: 0, l: 0, streak: 0, fire: false }));
}

function field(n: number): P[] {
  return Array.from({ length: n }, (_, i) => ({ ref: refOf(i), name: `player_${i}`, score: (n - i) * 2, games: 5, joinOrder: i + 1 }));
}

/** The server's top-K cache split into pages of `size`. */
function cacheOf(rows: StandingRow[], k: number, size: number, version: number, total: number): StandingsCache {
  const top = rows.slice(0, k);
  const pages = [];
  for (let at = 0; at < top.length; at += size) {
    const slice = top.slice(at, at + size);
    const last = at + size >= top.length;
    pages.push({ version, total, rows: slice, nextAfter: last && top.length >= total ? null : slice[slice.length - 1]!.rank });
  }
  return { pages, pageParams: pages.map((_, i) => (i === 0 ? undefined : i * size)) };
}

/** A finished game between a and b: scores move, ranks come from the comparator, prevRank from before. */
function finish(fieldNow: P[], a: number, b: number, pa: number, pb: number): { next: P[]; delta: StandingRow[] } {
  const before = rank(fieldNow);
  const next = fieldNow.map((p, i) => (i === a ? { ...p, score: p.score + pa, games: p.games + 1 } : i === b ? { ...p, score: p.score + pb, games: p.games + 1 } : p));
  const after = rank(next);
  const pick = (i: number) => {
    const r = after.find((x) => x.player.ref === refOf(i))!;
    return { ...r, prevRank: before.find((x) => x.player.ref === refOf(i))!.rank };
  };
  return { next, delta: [pick(a), pick(b)] };
}

const refs = (rows: StandingRow[]) => rows.map((r) => r.player.ref);

describe("applyStandingsDelta", () => {
  it("applies N+1 after N by rank insertion and equals the comparator's order (100 random games, K = 20 of 30)", () => {
    let f = field(30);
    let cache = cacheOf(rank(f), 20, 10, 7, 30);
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let v = 8; v < 108; v++) {
      const a = Math.floor(rnd() * 30);
      let b = Math.floor(rnd() * 30);
      if (b === a) b = (a + 1) % 30;
      const r = rnd();
      const [pa, pb] = r < 0.45 ? [2, 0] : r < 0.9 ? [0, 2] : [1, 1];
      const { next, delta } = finish(f, a, b, pa, pb);
      f = next;
      const out = applyStandingsDelta(cache, { version: v, of: 30, rows: delta });
      assert.equal(out.kind, "apply");
      if (out.kind !== "apply") return;
      cache = out.next;
      const truth = rank(f);
      const got = loadedRows(cache);
      // every loaded row is the true row at its rank; rows can only go missing at the end (a row that left the top K)
      got.forEach((row, i) => {
        assert.equal(row.rank, i + 1);
        assert.equal(row.player.ref, truth[i]!.player.ref, `v${v}: rank ${i + 1}`);
      });
      assert.ok(got.length <= 20 && got.length >= 18, `v${v}: the prefix stays near K (${got.length})`);
      assert.equal(cache.pages[0]!.version, v);
      // re-seed the prefix as a scroll would (keeps the test field realistic: the client refills on demand)
      if (got.length < 20) cache = cacheOf(truth, 20, 10, v, 30);
    }
  });

  it("ignores a duplicate or an older version and never touches the cache", () => {
    const cache = cacheOf(rank(field(5)), 5, 50, 12, 5);
    const { delta } = finish(field(5), 4, 0, 2, 0);
    assert.deepEqual(applyStandingsDelta(cache, { version: 12, of: 5, rows: delta }), { kind: "ignore" });
    assert.deepEqual(applyStandingsDelta(cache, { version: 3, of: 5, rows: delta }), { kind: "ignore" });
    assert.deepEqual(applyStandingsDelta(undefined, { version: 13, of: 5, rows: delta }), { kind: "ignore" });
  });

  it("a gap refetches with minVersion = the delta's version", () => {
    const cache = cacheOf(rank(field(5)), 5, 50, 12, 5);
    const { delta } = finish(field(5), 4, 0, 2, 0);
    assert.deepEqual(applyStandingsDelta(cache, { version: 14, of: 5, rows: delta }), { kind: "refetch", minVersion: 14 });
  });

  it("a changed row ranked beyond K is dropped; the prefix is cut at K", () => {
    const f = field(10);
    const cache = cacheOf(rank(f), 4, 50, 1, 10); // ranks 1..4 loaded
    // player 0 (rank 1) loses big; player 9 (rank 10) wins: 0 falls below K, 9 stays below K
    const f2 = f.map((p, i) => (i === 0 ? { ...p, score: 0, games: 6 } : i === 9 ? { ...p, score: p.score + 2, games: 6 } : p));
    const truth = rank(f2);
    const delta = [truth.find((r) => r.player.ref === refOf(0))!, truth.find((r) => r.player.ref === refOf(9))!].map((r) => ({ ...r, prevRank: r.player.ref === refOf(0) ? 1 : 10 }));
    const out = applyStandingsDelta(cache, { version: 2, of: 10, rows: delta });
    assert.equal(out.kind, "apply");
    if (out.kind !== "apply") return;
    const got = loadedRows(out.next);
    assert.deepEqual(refs(got), refs(truth.slice(0, 3)), "rank 1 left: ranks 2..4 move up, nothing from beyond K is invented");
    assert.ok(!got.some((r) => r.player.ref === refOf(9)));
    assert.equal(out.next.pages[0]!.nextAfter, 3, "the next page starts after the last loaded rank");

    // a row from beyond K that climbs into the prefix is inserted and the prefix is cut back to K
    const f3 = f.map((p, i) => (i === 9 ? { ...p, score: 100, games: 6 } : i === 8 ? { ...p, score: p.score, games: 6 } : p));
    const t3 = rank(f3);
    const d3 = [t3.find((r) => r.player.ref === refOf(9))!, t3.find((r) => r.player.ref === refOf(8))!].map((r) => ({ ...r, prevRank: r.player.ref === refOf(9) ? 10 : 9 }));
    const out3 = applyStandingsDelta(cache, { version: 2, of: 10, rows: d3 });
    assert.equal(out3.kind, "apply");
    if (out3.kind === "apply") assert.deepEqual(refs(loadedRows(out3.next)), refs(t3.slice(0, 4)));
  });

  it("when the whole field is loaded, a late entry's first scored game is inserted, not dropped", () => {
    const f = field(4);
    const cache = cacheOf(rank(f), 4, 50, 5, 4);
    const late: P = { ref: refOf(99), name: "late_entry", score: 2, games: 1, joinOrder: 5 };
    const f2 = [...f.map((p, i) => (i === 3 ? { ...p, games: 6 } : p)), late];
    const truth = rank(f2);
    const rows = [truth.find((r) => r.player.ref === refOf(99))!, truth.find((r) => r.player.ref === refOf(3))!].map((r) => ({ ...r, prevRank: r.player.ref === refOf(3) ? 4 : null }));
    const out = applyStandingsDelta(cache, { version: 6, of: 5, rows });
    assert.equal(out.kind, "apply");
    if (out.kind !== "apply") return;
    assert.deepEqual(refs(loadedRows(out.next)), refs(truth));
    assert.equal(out.next.pages[0]!.total, 5);
    assert.equal(out.next.pages[0]!.nextAfter, null, "everyone is loaded");
  });

  it("keeps the cached page sizes and the page params", () => {
    const f = field(30);
    const cache = cacheOf(rank(f), 20, 10, 1, 30);
    const { delta } = finish(f, 15, 2, 2, 0);
    const out = applyStandingsDelta(cache, { version: 2, of: 30, rows: delta });
    assert.equal(out.kind, "apply");
    if (out.kind !== "apply") return;
    assert.deepEqual(out.next.pages.map((p) => p.rows.length), [10, 10]);
    assert.deepEqual(out.next.pageParams, cache.pageParams);
  });
});

describe("shiftRank (the viewer outside the loaded prefix)", () => {
  const row = (ref: string, rank: number, prevRank: number | null): StandingRow => ({
    rank,
    prevRank,
    player: person({ ref, name: ref, score: 0, games: 0, joinOrder: 1 }),
    games: 1,
    score: 2,
    w: 1,
    d: 0,
    l: 0,
    streak: 1,
    fire: false,
  });
  const me = refOf(500);

  it("a player passing the viewer from below pushes the viewer down one place", () => {
    assert.equal(shiftRank(40, me, [row(refOf(1), 38, 45)]), 41);
  });
  it("a player falling from above to below the viewer lifts the viewer one place", () => {
    assert.equal(shiftRank(40, me, [row(refOf(1), 44, 36)]), 39);
  });
  it("moves that stay on one side change nothing; a first scored game counts as coming from below", () => {
    assert.equal(shiftRank(40, me, [row(refOf(1), 10, 20), row(refOf(2), 60, 50)]), 40);
    assert.equal(shiftRank(40, me, [row(refOf(3), 12, null)]), 41);
  });
  it("both rows of one game: one passes up, the other drops below", () => {
    assert.equal(shiftRank(40, me, [row(refOf(1), 39, 41), row(refOf(2), 41, 39)]), 40);
  });
  it("the viewer's own row in the delta wins", () => {
    assert.equal(shiftRank(40, me, [row(me, 33, 40), row(refOf(2), 41, 33)]), 33);
    assert.equal(shiftRank(null, me, [row(refOf(2), 41, 33)]), null);
  });
});

describe("helpers", () => {
  it("findMine and standingsCacheOf", () => {
    const rows = rank(field(3));
    const cache = standingsCacheOf({ version: 4, total: 3, rows }, null);
    assert.equal(findMine(cache, refOf(1))?.rank, rows.find((r) => r.player.ref === refOf(1))!.rank);
    assert.equal(findMine(cache, null), null);
    assert.equal(findMine(cache, refOf(77)), null);
  });
});
