/**
 * The ratings use cases against a real Postgres after `prisma migrate deploy` (phase-09 plan 6.6, 7.7, 8.7). The inputs
 * are real P4 rows written by P4's own persona writer (@repo/db/seed/p04-personas `writeP04Persona`): `connected-both`
 * links Chess.com (rapid 1184 · 312 games, blitz 1032 · 141, bullet 871 · 27) and Lichess (blitz 1402, rapid 1350), and
 * `connected-none-member` is onboarded with a self-chosen band and nothing linked. The perf-archive member
 * (seed/perf-archive.ts) is a real member with no link and no level. The use cases run as the web role (replay_app,
 * TEST_APP_DATABASE_URL), so scripts/roles/replay_app.p9.sql is exercised. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient, createPrismaClient } from "@repo/db";
import { writeP04Persona, type LedgerKeys } from "@repo/db/seed/p04-personas";
import { getEffectiveRatings } from "../src/ratings/getEffectiveRatings";
import { readSeedInputs, seedPlayerRatings } from "../src/ratings/seedPlayerRatings";
import { settledStatements } from "@repo/db/testing/query-log";

// The INSERTs among the logged statements. Exact statement totals raced with Prisma's asynchronous query log in CI (a late
// event from the previous step: 3 of 2 on 1d3c6928), so the checks count what matters: how many rows a call writes.
const inserts = (qs: readonly string[]) => qs.filter((q) => /^\s*INSERT\b/i.test(q)).length;

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;
const NOW = new Date("2026-11-18T09:00:00.000Z");
const PEPPER = "p9-ratings-int-pepper";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** P4's ledger hash shape (WEB/lib/billing/trial-ledger.ts; injected exactly as P4's own persona test does). */
const LEDGER: LedgerKeys = {
  emailHash: (e) => sha(`${PEPPER}\n${e.trim().toLowerCase()}`),
  handleHash: (p, u, v) => `${v ? "v:" : "u:"}${sha(`${PEPPER}\n${p}:${u}`)}`,
};

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

// Needs the perf-archive seed (seed/perf-archive.ts --apply). ci.yml writes it after the whole-repo int run, because
// suites that count their own rows go red with it loaded first; that run sets INT_DEFER_SEEDED=1 and the step after the
// seed runs this file by name (ci.yml "Integration tests that need the perf-archive seed").
const DEFERRED = "INT_DEFER_SEEDED=1: runs after the perf-archive seed (ci.yml)";
describe("ratings use cases (Postgres, real P4 rows)", { skip: !TEST_URL ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let statements: string[] = [];

  before(() => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    owner = createPrismaClient({ datasourceUrl: TEST_URL });
    app = new PrismaClient({ datasourceUrl: APP_URL, log: [{ emit: "event", level: "query" }] });
    (app as unknown as { $on(e: "query", cb: (q: { query: string }) => void): void }).$on("query", (q) => statements.push(q.query));
  });

  after(async () => {
    await owner.$disconnect();
    await app.$disconnect();
  });

  async function member(label: string): Promise<{ id: bigint; email: string }> {
    n++;
    const email = `p9rt-${label}-${run}-${n}@test.invalid`;
    const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${`c${run}${String(n).padStart(4, "0")}`.slice(0, 26).padEnd(21, "0")}, ${`p9rt-${run}-${n}`}, ${`g-p9rt-${run}-${n}`},
              ${email}, ${`${label}_${n}`.slice(0, 40)}, (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, email };
  }

  async function rows(userId: bigint) {
    return owner.$queryRaw<{ pool: string; rating: number; rd: number; volatility: number; games: number; seededFrom: string | null; seedRating: number | null; seedRd: number | null; updatedAt: Date }[]>(Prisma.sql`
      SELECT pool::text AS pool, rating, rd, volatility, games, "seededFrom", "seedRating", "seedRd", "updatedAt"
        FROM player_ratings WHERE "userId" = ${userId} ORDER BY player_ratings.pool`);
  }

  it("seedPlayerRatings after a link: one Chess.com seed per pool (preferred over Lichess), games 0, anchors; never overwrites", async () => {
    const u = await member("linked");
    await writeP04Persona(owner, u.email, "connected-both", { now: NOW, ledger: LEDGER });
    const inputs = await readSeedInputs(app, u.id);
    assert.ok(inputs?.chesscom && inputs.lichess, "both links read from linked_accounts.ratings");

    statements = [];
    const out = await seedPlayerRatings(app, u.id);
    assert.equal(inserts(await settledStatements(() => statements, 2)), 1, "the inputs read and one insert");
    assert.deepEqual(out.inserted, ["BULLET", "BLITZ", "RAPID"]);
    assert.deepEqual(out.kept, []);
    const written = await rows(u.id);
    assert.deepEqual(
      written.map((r) => [r.pool, r.rating, r.rd, r.games, r.seededFrom, r.seedRating, r.seedRd]),
      [
        ["BULLET", 871, 200, 0, "chesscom", 871, 200],
        ["BLITZ", 1032, 200, 0, "chesscom", 1032, 200],
        ["RAPID", 1184, 200, 0, "chesscom", 1184, 200],
      ],
    );
    for (const r of written) {
      assert.ok(Math.abs(r.volatility - 0.06) < 1e-6);
      assert.ok(Math.abs(r.updatedAt.getTime() - Date.now()) < 120_000, "updatedAt is now, in UTC");
    }

    // A rated game moved BLITZ on; a later seed (a relink) keeps it, and passing the inputs skips the read.
    await owner.$executeRaw(Prisma.sql`UPDATE player_ratings SET rating = 1040.5, games = 1 WHERE "userId" = ${u.id} AND pool = 'BLITZ'`);
    statements = [];
    const again = await seedPlayerRatings(app, u.id, inputs!);
    assert.equal(inserts(await settledStatements(() => statements, 1)), 1, "inputs given: the insert only");
    assert.deepEqual(again.inserted, []);
    assert.deepEqual(again.kept, ["BULLET", "BLITZ", "RAPID"]);
    const blitz = (await rows(u.id)).find((r) => r.pool === "BLITZ")!;
    assert.deepEqual([blitz.rating, blitz.games, blitz.seedRating], [1040.5, 1, 1032]);
  });

  it("seedPlayerRatings after the onboarding level: the band midpoint for every pool (self, RD 300); nothing known → no rows", async () => {
    const leveled = await member("level");
    await writeP04Persona(owner, leveled.email, "connected-none-member", { now: NOW, ledger: LEDGER });
    const band = await owner.$queryRaw<{ band: string | null; initial: number | null }[]>(Prisma.sql`
      SELECT "ratingBand"::text AS band, "initialRating" AS initial FROM users WHERE id = ${leveled.id}`);
    assert.equal(band[0]!.initial, null);
    assert.equal(band[0]!.band, "R800_1200");
    const out = await seedPlayerRatings(app, leveled.id);
    assert.deepEqual(out.inserted, ["BULLET", "BLITZ", "RAPID"]);
    assert.deepEqual((await rows(leveled.id)).map((r) => [r.pool, r.rating, r.rd, r.seededFrom]), [
      ["BULLET", 1000, 300, "self"],
      ["BLITZ", 1000, 300, "self"],
      ["RAPID", 1000, 300, "self"],
    ]);

    const blank = await member("blank");
    statements = [];
    const none = await seedPlayerRatings(app, blank.id);
    assert.equal(inserts(await settledStatements(() => statements, 1)), 0, "no rule applies: the read only, no insert");
    assert.deepEqual([none.inserted, none.kept, none.seeds], [[], [], []]);
    assert.deepEqual(await rows(blank.id), []);
    await assert.rejects(seedPlayerRatings(app, 999_999_999_999n), /no user/);
  });

  it("getEffectiveRatings: ONE statement for many members; rows win, then the seed rule, then 1500 / 350", async () => {
    const linked = await member("eff-linked");
    await writeP04Persona(owner, linked.email, "connected-both", { now: NOW, ledger: LEDGER });
    await owner.$executeRaw(Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "seededFrom", "seedRating", "seedRd", "updatedAt")
      VALUES (${linked.id}, 'BLITZ', 1061.3, 140.2, 0.0601, 4, 1061, 'chesscom', 1032, 200, '2026-11-17 18:30:00.250')`);
    const leveled = await member("eff-level");
    await writeP04Persona(owner, leveled.email, "connected-none-member", { now: NOW, ledger: LEDGER });
    const perf = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE email = 'perf-archive@replaychess.local'`);
    assert.ok(perf[0], "the perf-archive member exists (db-setup.sh)");
    const perfRows = await rows(perf[0].id);

    statements = [];
    const out = await getEffectiveRatings(app, [linked.id, leveled.id, perf[0].id, linked.id, 999_999_999_999n]);
    assert.equal(inserts(await settledStatements(() => statements, 1)), 0, "a read only");
    assert.equal(out.size, 3, "duplicates collapse; unknown ids are absent");

    const l = out.get(linked.id)!;
    assert.equal(l.pools.BLITZ.source, "row");
    assert.ok(Math.abs(l.pools.BLITZ.rating - 1061.3) < 0.01);
    assert.equal(l.pools.BLITZ.games, 4);
    assert.equal(l.pools.BLITZ.updatedAt?.toISOString(), "2026-11-17T18:30:00.250Z");
    assert.deepEqual([l.pools.RAPID.source, l.pools.RAPID.rating, l.pools.RAPID.rd, l.pools.RAPID.seededFrom], ["seed", 1184, 200, "chesscom"]);
    assert.deepEqual([l.pools.BULLET.source, l.pools.BULLET.rating], ["seed", 871]);

    const s = out.get(leveled.id)!;
    for (const pool of ["BULLET", "BLITZ", "RAPID"] as const) assert.deepEqual([s.pools[pool].source, s.pools[pool].rating, s.pools[pool].rd], ["seed", 1000, 300]);

    const p = out.get(perf[0].id)!;
    for (const pool of ["BULLET", "BLITZ", "RAPID"] as const) {
      const stored = perfRows.find((r) => r.pool === pool);
      if (stored) {
        assert.equal(p.pools[pool].source, "row", `${pool}: the perf member's rated games (m9.int.test.ts) are its row`);
        assert.equal(p.pools[pool].games, stored.games);
      } else {
        assert.deepEqual([p.pools[pool].source, p.pools[pool].rating, p.pools[pool].rd], ["default", 1500, 350]);
      }
    }
    assert.equal((await getEffectiveRatings(app, [])).size, 0);
  });
});
