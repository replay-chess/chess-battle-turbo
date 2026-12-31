// The rating seed backfill's pure parts (phase-09 plan 6.6, 8.7): the batch planner (the seed rule per member minus the
// pools that hold a row), the stage-A target guard (loopback only without --remote) and the report. The database run
// (links imported through the upstream mock, dry run = apply) is seed-player-ratings.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBackfillArgs } from "./p04-common";
import { assertSeedTarget, formatSeedReport, planSeedBatch, seedBatchSql, type SeedBatchRow, type SeedBackfillResult } from "./seed-player-ratings";

const CC = { v: 1, blitz: { rating: 1184, best: 1231, games: 420 }, rapid: { rating: 1320, best: null, games: 6 }, daily: { rating: 1500, best: null, games: 9 } };
const LI = { v: 1, bullet: { rating: 1600, best: null, games: 12 }, blitz: { rating: 1500, best: null, games: 80 } };

function row(userId: bigint, over: Partial<SeedBatchRow> = {}): SeedBatchRow {
  return { userId, initialRating: null, ratingBand: null, chesscom: null, lichess: null, pools: null, ...over };
}

describe("planSeedBatch (the seed rule per member, existing rows kept)", () => {
  it("Chess.com first, then Lichess − offset, then the level; nothing known → no row", () => {
    const plan = planSeedBatch([
      row(1n, { chesscom: CC, lichess: LI, ratingBand: "R800_1200" }),
      row(2n, { initialRating: 950 }),
      row(3n),
      row(4n, { chesscom: { v: 2, broken: true } }),
    ]);
    assert.deepEqual(
      plan.rows.map((r) => [r.userId, r.seed.pool, r.seed.rating, r.seed.rd, r.seed.seededFrom]),
      [
        [1n, "BULLET", 1350, 250, "lichess"],
        [1n, "BLITZ", 1184, 200, "chesscom"],
        [1n, "RAPID", 1320, 250, "chesscom"],
        [2n, "BULLET", 950, 300, "self"],
        [2n, "BLITZ", 950, 300, "self"],
        [2n, "RAPID", 950, 300, "self"],
      ],
    );
    assert.deepEqual(plan.byPool, { BULLET: 2, BLITZ: 2, RAPID: 2 });
    assert.deepEqual(plan.bySource, { chesscom: 2, lichess: 1, self: 3 });
    assert.equal(plan.unknown, 2, "nothing known, and an unreadable RatingsV1 (reads as no pools)");
    assert.equal(plan.kept, 0);
  });

  it("a pool that already holds a row (a seed or an earned rating) is never planned again", () => {
    const plan = planSeedBatch([row(1n, { chesscom: CC, initialRating: 1000, pools: ["BLITZ"] }), row(2n, { ratingBand: "R2000_PLUS", pools: ["BULLET", "BLITZ", "RAPID"] })]);
    assert.deepEqual(plan.rows.map((r) => [r.userId, r.seed.pool, r.seed.seededFrom]), [
      [1n, "BULLET", "self"],
      [1n, "RAPID", "chesscom"],
    ]);
    assert.equal(plan.kept, 4);
  });

  it("seeds are clamped to 400 … 2800", () => {
    const plan = planSeedBatch([row(1n, { initialRating: 150 }), row(2n, { chesscom: { v: 1, blitz: { rating: 3100, best: null, games: 50 } } })]);
    assert.deepEqual(
      plan.rows.filter((r) => r.seed.pool === "BLITZ").map((r) => r.seed.rating),
      [400, 2800],
    );
  });

  it("the batch read is a keyset over users.id with the existing pools", () => {
    const sql = seedBatchSql(500n, 500);
    assert.match(sql.text, /FROM player_ratings p WHERE p\."userId" = u\.id\) AS pools/);
    assert.match(sql.text, /WHERE u\.id > \$1\s+ORDER BY u\.id\s+LIMIT \$2/);
    assert.deepEqual(sql.values, [500n, 500]);
  });
});

describe("target guard and CLI (stage A: loopback only)", () => {
  it("loopback always; the Neon dev endpoint or a listed host only with --remote; anything else never", () => {
    assert.equal(assertSeedTarget("postgresql://u:p@127.0.0.1:55900/p9", false).host, "127.0.0.1");
    assert.equal(assertSeedTarget("postgresql://u:p@localhost:5432/x", false).kind, "local");
    const dev = "postgresql://u:p@ep-fancy-dust-b8b3dp81.c-14.us-east-1.aws.neon.tech/neondb";
    assert.throws(() => assertSeedTarget(dev, false), /not a loopback Postgres; pass --remote/);
    assert.equal(assertSeedTarget(dev, true).kind, "neon-dev");
    assert.throws(() => assertSeedTarget("postgresql://u:p@ep-other.us-east-1.aws.neon.tech/neondb", true), /BACKFILL_ALLOWED_HOSTS/);
    assert.equal(assertSeedTarget("postgresql://u:p@prod.example.com/x", true, { BACKFILL_ALLOWED_HOSTS: "prod.example.com" }).kind, "listed");
    assert.throws(() => assertSeedTarget("postgresql://u:p@prod.example.com/x", false, { BACKFILL_ALLOWED_HOSTS: "prod.example.com" }), /--remote/);
  });

  it("--dry-run by default, --apply writes, --remote is the only extra flag", () => {
    assert.equal(parseBackfillArgs([], ["--remote"]).apply, false);
    assert.equal(parseBackfillArgs(["--apply", "--remote"], ["--remote"]).flags.has("--remote"), true);
    assert.throws(() => parseBackfillArgs(["--force"], ["--remote"]), /unknown argument/);
  });

  it("the report prints counts only", () => {
    const r: SeedBackfillResult = {
      apply: true,
      users: 1150,
      batches: 3,
      planned: { BULLET: 10, BLITZ: 12, RAPID: 12 },
      plannedBySource: { chesscom: 20, lichess: 2, self: 12 },
      inserted: { BULLET: 10, BLITZ: 12, RAPID: 12 },
      kept: 6,
      unknown: 1100,
      verification: [{ pool: "BLITZ", n: 12, avg: 1180 }],
    };
    const lines = formatSeedReport(r);
    assert.equal(lines[0], "mode     apply");
    assert.ok(lines.some((l) => l.startsWith("planned  34 row(s): bullet 10, blitz 12, rapid 12")));
    assert.ok(lines.some((l) => l.startsWith("inserted 34 row(s)")));
    assert.ok(lines.some((l) => l.includes("BLITZ 12 (avg 1180)")));
    assert.ok(!formatSeedReport({ ...r, apply: false }).some((l) => l.startsWith("inserted")));
  });
});
