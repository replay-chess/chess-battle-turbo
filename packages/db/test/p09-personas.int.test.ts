/**
 * P9 personas against a real Postgres (phase-09 plan 6.8): a member who played a rated quick-match game against the
 * perf-archive member (createMatchedGame + finishGame with ratings: the socket's own writers) and owns challenge links
 * and shares is reset to `ratings-fresh` the way apps/web/scripts/dev/personas.ts does it (P3's clearMemberGames, then
 * writeP09Persona): no games, no rating rows, the pair cap back at 0, no links or position shares of their own, while
 * other members' rows (the perf member's ratings, a link the member accepted, P3 REVIEW shares) stay. The challenge and
 * POSITION share rows are inserted with SQL in the shape of plan 6.2: their writers (WP-F, WP-G) build on this schema in
 * the next wave. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, type PrismaClient } from "#generated";
import { createPrismaClient } from "../src/client";
import { INITIAL_FEN } from "../src/games";
import { createMatchedGame, finishGame, ratedRowsOf } from "../src/live";
import { writeP09Persona } from "../seed/p09-personas";
import { clearMemberGames } from "../seed/writer";
import { TEST_URL, assertLocalTestUrl, makeUser, run, settleLiveGames, type TestUser } from "./helpers";

// Needs the perf-archive seed (seed/perf-archive.ts --apply). ci.yml writes it after the whole-repo int run, because
// suites that count their own rows go red with it loaded first; that run sets INT_DEFER_SEEDED=1 and the step after the
// seed runs this file by name (ci.yml "Integration tests that need the perf-archive seed").
const DEFERRED = "INT_DEFER_SEEDED=1: runs after the perf-archive seed (ci.yml)";
describe("P9 personas (Postgres)", { skip: !TEST_URL ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
  let db: PrismaClient;
  let perf: TestUser;

  before(async () => {
    assertLocalTestUrl(TEST_URL!);
    db = createPrismaClient({ datasourceUrl: TEST_URL });
    const rows = await db.$queryRaw<{ id: bigint; ref: string; name: string }[]>(Prisma.sql`
      SELECT id, "referenceId" AS ref, name FROM users WHERE email = 'perf-archive@replaychess.local'`);
    assert.ok(rows[0], "the perf-archive member exists (db-setup.sh)");
    perf = rows[0];
  });

  after(async () => {
    await db.$disconnect();
  });

  const emailOf = async (id: bigint) =>
    (await db.$queryRaw<{ email: string }[]>(Prisma.sql`SELECT email FROM users WHERE id = ${id}`))[0]!.email;

  async function counts(userId: bigint) {
    const rows = await db.$queryRaw<{ challenges: number; ratings: number; positions: number; reviews: number; games: number; cap: number }[]>(Prisma.sql`
      SELECT (SELECT count(*)::int FROM challenges WHERE "creatorId" = ${userId}) AS challenges,
             (SELECT count(*)::int FROM player_ratings WHERE "userId" = ${userId}) AS ratings,
             (SELECT count(*)::int FROM shares WHERE "ownerId" = ${userId} AND kind = 'POSITION') AS positions,
             (SELECT count(*)::int FROM shares WHERE "ownerId" = ${userId} AND kind = 'REVIEW') AS reviews,
             (SELECT count(*)::int FROM game_players WHERE "userId" = ${userId}) AS games,
             (SELECT count(*)::int FROM game_players WHERE "userId" = ${perf.id} AND "opponentUserId" = ${userId} AND rated
                 AND result IN ('WIN', 'LOSS', 'DRAW') AND "endedAt" > (now() AT TIME ZONE 'UTC') - interval '24 hours') AS cap`);
    return rows[0]!;
  }

  async function challenge(code: string, creatorId: bigint, status: string, acceptedById: bigint | null = null, gameId: bigint | null = null) {
    await db.$executeRaw(Prisma.sql`
      INSERT INTO challenges (code, "creatorId", "startFrom", "startFen", "initialSeconds", "incrementSeconds", "creatorColor",
                              rated, status, "expiresAt", "acceptedById", "acceptedAt", "gameId", "createdAt")
      VALUES (${code}, ${creatorId}, 'START', ${INITIAL_FEN}, 300, 3, 'random', true, ${status}::"ChallengeStatus",
              (now() AT TIME ZONE 'UTC') + interval '24 hours', ${acceptedById}::bigint,
              CASE WHEN ${acceptedById}::bigint IS NULL THEN NULL ELSE (now() AT TIME ZONE 'UTC') END, ${gameId}::bigint,
              (now() AT TIME ZONE 'UTC'))`);
  }

  async function share(code: string, ownerId: bigint, kind: "POSITION" | "REVIEW") {
    await db.$executeRaw(Prisma.sql`
      INSERT INTO shares (code, kind, "ownerId", fen, title, "createdAt")
      VALUES (${code}, ${kind}::"ShareKind", ${ownerId}, ${INITIAL_FEN}, 'p9 persona test', (now() AT TIME ZONE 'UTC'))`);
  }

  /** Crockford codes, unique per run (8 chars: challenges upper case, shares lower case). */
  const code = (i: number, lower = false) => {
    const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let x = BigInt(`0x${Buffer.from(run).toString("hex").slice(-10)}`) * 7n + BigInt(i);
    let out = "";
    for (let k = 0; k < 8; k++) {
      out += alphabet[Number(x % 32n)];
      x /= 32n;
    }
    return lower ? out.toLowerCase() : out;
  };

  it("ratings-fresh: the member's games, rating rows, links and position shares go; other members' rows stay; idempotent", async () => {
    const m = await makeUser(db, "p9persona");
    const other = await makeUser(db, "p9other");
    const email = await emailOf(m.id);
    // A rated quick-match game against the perf member, finished with ratings by the socket's statement.
    const startsAt = new Date(Date.now() + 3000);
    await settleLiveGames(db, [m.id, perf.id]);
    const g = await createMatchedGame(db, {
      white: { userId: m.id, name: m.name, rating: 1500 },
      black: { userId: perf.id, name: perf.name, rating: 1500 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: INITIAL_FEN,
      ratedEligible: true,
      startsAt,
      joinDeadline: new Date(startsAt.getTime() + 15_000),
    });
    const perfBefore = await db.$queryRaw<{ games: number }[]>(Prisma.sql`SELECT games FROM player_ratings WHERE "userId" = ${perf.id} AND pool = 'BLITZ'`);
    const perfGames = perfBefore[0]?.games ?? 0;
    const endedAt = new Date();
    const side = (userId: bigint, rating: number, games: number, delta: number) => ({
      userId, rating, rd: 290, volatility: 0.06, games, peak: Math.round(rating), peakAt: endedAt,
      seededFrom: null, seedRating: null, seedRd: null, ratingAfter: Math.round(rating), ratingDelta: delta,
    });
    const out = await finishGame(db, {
      gameId: g.id, moves: "e2e4 e7e5 g1f3 b8c6 f1c4 g8f6", clocksMs: [], plyCount: 6,
      fen: "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4", whiteTimeMs: null, blackTimeMs: null,
      method: "resignation", winner: "w", pgn: null, endedAt,
      ratings: { pool: "BLITZ", w: side(m.id, 1662, 1, 162), b: side(perf.id, 1338, perfGames + 1, -162) },
    });
    assert.equal(ratedRowsOf(out), 2);
    await challenge(code(1), m.id, "OPEN");
    await challenge(code(2), m.id, "EXPIRED");
    await challenge(code(3), other.id, "ACCEPTED", m.id, g.id);
    await share(code(4, true), m.id, "POSITION");
    await share(code(5, true), m.id, "REVIEW");

    const before = await counts(m.id);
    assert.deepEqual(before, { challenges: 2, ratings: 1, positions: 1, reviews: 1, games: 1, cap: 1 });
    const perfRatingsBefore = await db.$queryRaw<unknown[]>(Prisma.sql`SELECT * FROM player_ratings WHERE "userId" = ${perf.id} ORDER BY pool`);

    // What scripts/dev/personas.ts runs for ratings-fresh: P3's game clear (games.clear), then the P9 writer.
    const lines: string[] = [];
    assert.equal(await clearMemberGames(db, email), 1);
    const report = await writeP09Persona(db, email, "ratings-fresh", { log: (l) => lines.push(l) });
    assert.deepEqual([report.challenges, report.ratings, report.positionShares], [2, 1, 1]);
    assert.match(lines.join("\n"), /p9 ratings-fresh: removed 2 challenge link\(s\), 1 rating row\(s\), 1 position share\(s\)/);
    assert.deepEqual(await counts(m.id), { challenges: 0, ratings: 0, positions: 0, reviews: 1, games: 0, cap: 0 });
    // The link the member accepted is the other creator's: it stays, its game link cleared by the FK (SET NULL).
    const accepted = await db.$queryRaw<{ status: string; acceptedById: bigint | null; gameId: bigint | null }[]>(Prisma.sql`
      SELECT status::text AS status, "acceptedById", "gameId" FROM challenges WHERE code = ${code(3)}`);
    assert.deepEqual(accepted, [{ status: "ACCEPTED", acceptedById: m.id, gameId: null }]);
    const perfRatingsAfter = await db.$queryRaw<unknown[]>(Prisma.sql`SELECT * FROM player_ratings WHERE "userId" = ${perf.id} ORDER BY pool`);
    assert.deepEqual(perfRatingsAfter, perfRatingsBefore, "another member's ratings are untouched");

    const again = await writeP09Persona(db, email, "challenge-cap");
    assert.deepEqual([again.challenges, again.ratings, again.positionShares], [0, 0, 0]);
  });

  it("refuses a shared e2e letter and an unknown persona", async () => {
    await assert.rejects(writeP09Persona(db, "e2e-playera+clerk_test@replaychess.local", "share-cap"), /shared e2e user/);
    const m = await makeUser(db, "p9unknown");
    await assert.rejects(writeP09Persona(db, await emailOf(m.id), "bank-member"), /unknown P9 persona/);
  });
});
