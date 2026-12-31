/**
 * The `.int` twin of `src/tournaments/ranking.test.ts` (phase-12 plan §12.1): `compareStanding` equals Postgres'
 * `ROW_NUMBER() OVER (ORDER BY <rankOrderSql>)` on 500 random fixtures, including a legacy NULL `joinOrder`. Runs on a
 * session-local TEMP table with the three `tournament_participants` columns, so it needs no tournament rows and writes
 * nothing that outlives the connection. Skipped unless TEST_DATABASE_URL is set (local Postgres only).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { compareStanding, rankOrderSql, rankStandings } from "../src/tournaments/ranking";

const TEST_URL = process.env.TEST_DATABASE_URL;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

interface Row {
  fixture: number;
  id: number;
  score: number;
  gamesPlayed: number;
  joinOrder: number | null;
}

function fixtures(): Row[] {
  let s = 20261203;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  const rows: Row[] = [];
  let id = 0;
  for (let f = 0; f < 500; f++) {
    const n = 2 + Math.floor(rnd() * 30);
    const nullAt = rnd() < 0.2 ? Math.floor(rnd() * n) : -1; // at most one legacy NULL per tournament
    // join orders are unique per tournament, assigned in a shuffled order so they do not follow `id`
    const orders = Array.from({ length: n }, (_, i) => i + 1).sort(() => rnd() - 0.5);
    for (let i = 0; i < n; i++) {
      rows.push({
        fixture: f,
        id: ++id,
        score: Math.floor(rnd() * 10) * (rnd() < 0.5 ? 1 : 2),
        gamesPlayed: Math.floor(rnd() * 6),
        joinOrder: i === nullAt ? null : orders[i]!,
      });
    }
  }
  return rows;
}

describe("ranking comparator vs the SQL window (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  before(() => {
    assertLocal(TEST_URL!);
    db = createPrismaClient({ datasourceUrl: TEST_URL });
  });
  after(async () => {
    await db?.$disconnect();
  });

  it("equal ranks on 500 random fixtures", async () => {
    const rows = fixtures();
    const sqlRanks = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `CREATE TEMP TABLE rank_fixture (fixture int, id int, score int, "gamesPlayed" int, "joinOrder" int) ON COMMIT DROP`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO rank_fixture SELECT * FROM jsonb_to_recordset($1::jsonb)
           AS x(fixture int, id int, score int, "gamesPlayed" int, "joinOrder" int)`,
        JSON.stringify(rows),
      );
      return tx.$queryRawUnsafe<{ fixture: number; id: number; rank: bigint }[]>(
        `SELECT p.fixture, p.id, ROW_NUMBER() OVER (PARTITION BY p.fixture ORDER BY ${rankOrderSql("p")}) AS rank
           FROM rank_fixture p`,
      );
    });
    assert.equal(sqlRanks.length, rows.length);
    const sql = new Map(sqlRanks.map((r) => [r.id, Number(r.rank)]));

    const byFixture = new Map<number, Row[]>();
    for (const r of rows) byFixture.set(r.fixture, [...(byFixture.get(r.fixture) ?? []), r]);
    for (const [f, list] of byFixture) {
      const ranked = rankStandings(list);
      for (const r of ranked) assert.equal(sql.get(r.id), r.rank, `fixture ${f} id ${r.id}`);
      for (let i = 1; i < ranked.length; i++) assert.ok(compareStanding(ranked[i - 1]!, ranked[i]!) < 0, `fixture ${f}: a total order`);
    }
  });
});
