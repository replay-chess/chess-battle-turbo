import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareStanding, rankOrderSql, rankStandings, type RankKey } from "./ranking";

type Row = RankKey & { name: string };

describe("compareStanding (D12-13: score DESC, gamesPlayed ASC, joinOrder ASC)", () => {
  it("higher score first", () => {
    assert.ok(compareStanding({ score: 10, gamesPlayed: 9, joinOrder: 9 }, { score: 8, gamesPlayed: 1, joinOrder: 1 }) < 0);
  });

  it("at an equal score, fewer games first (the board's `b.pts − a.pts || a.games − b.games`)", () => {
    assert.ok(compareStanding({ score: 8, gamesPlayed: 3, joinOrder: 9 }, { score: 8, gamesPlayed: 4, joinOrder: 1 }) < 0);
  });

  it("then the earlier join", () => {
    assert.ok(compareStanding({ score: 8, gamesPlayed: 3, joinOrder: 2 }, { score: 8, gamesPlayed: 3, joinOrder: 5 }) < 0);
    assert.equal(compareStanding({ score: 8, gamesPlayed: 3, joinOrder: 2 }, { score: 8, gamesPlayed: 3, joinOrder: 2 }), 0);
  });

  it("a legacy NULL joinOrder sorts last (Postgres ASC NULLS LAST)", () => {
    assert.ok(compareStanding({ score: 8, gamesPlayed: 3, joinOrder: null }, { score: 8, gamesPlayed: 3, joinOrder: 40 }) > 0);
    assert.ok(compareStanding({ score: 8, gamesPlayed: 3, joinOrder: 40 }, { score: 8, gamesPlayed: 3, joinOrder: null }) < 0);
    assert.equal(compareStanding({ score: 8, gamesPlayed: 3, joinOrder: null }, { score: 8, gamesPlayed: 3, joinOrder: null }), 0);
  });
});

describe("rankStandings", () => {
  it("gives unique 1-based ranks (no shared podium places) and leaves the input alone", () => {
    const rows: Row[] = [
      { name: "c", score: 8, gamesPlayed: 4, joinOrder: 1 },
      { name: "a", score: 19, gamesPlayed: 8, joinOrder: 3 },
      { name: "b", score: 8, gamesPlayed: 3, joinOrder: 7 },
      { name: "d", score: 8, gamesPlayed: 3, joinOrder: 9 },
      { name: "e", score: 0, gamesPlayed: 0, joinOrder: 2 },
    ];
    const copy = structuredClone(rows);
    const ranked = rankStandings(rows);
    assert.deepEqual(
      ranked.map((r) => `${r.rank}${r.name}`),
      ["1a", "2b", "3d", "4c", "5e"],
    );
    assert.deepEqual(rows, copy);
  });

  it("is a total order: the result does not depend on the input order (500 shuffles)", () => {
    let s = 7;
    const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
    for (let k = 0; k < 500; k++) {
      const n = 2 + Math.floor(rnd() * 40);
      const rows: Row[] = Array.from({ length: n }, (_, i) => ({
        name: `p${i}`,
        score: Math.floor(rnd() * 12),
        gamesPlayed: Math.floor(rnd() * 6),
        joinOrder: i + 1,
      }));
      const shuffled = [...rows].sort(() => rnd() - 0.5);
      const a = rankStandings(rows).map((r) => r.name);
      const b = rankStandings(shuffled).map((r) => r.name);
      assert.deepEqual(a, b, `fixture ${k}`);
      const ranked = rankStandings(rows);
      for (let i = 1; i < ranked.length; i++) assert.ok(compareStanding(ranked[i - 1]!, ranked[i]!) < 0, `fixture ${k}`);
    }
  });
});

describe("rankOrderSql", () => {
  it("spells the same three columns for an alias", () => {
    assert.equal(rankOrderSql("p"), `p.score DESC, p."gamesPlayed" ASC, p."joinOrder" ASC`);
  });

  it("refuses anything but a plain identifier", () => {
    assert.throws(() => rankOrderSql("p; DROP TABLE users"), RangeError);
    assert.throws(() => rankOrderSql(""), RangeError);
  });
});
