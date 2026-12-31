/**
 * The raw viewer statement against a real Postgres after `prisma migrate deploy` (plan §12.1): one row with the
 * chess.com ratings through the LEFT JOIN, the same row by id (the provisioning re-read), no row for an unknown
 * googleId; P4 (phase-04 §7.2): the onboarding columns, the linked accounts and the active run through the LATERALs.
 * A renamed or dropped column fails here, not in production.
 *
 * Skipped unless TEST_DATABASE_URL is set: Docker in CI; locally a throwaway container or the Neon dev branch
 * (it creates and deletes one throwaway user). Never production.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { VIEWER_COLUMNS, queryViewerRecord, readViewerRecordById, toViewer } from "./viewer";
import { settledStatements } from "@repo/db/testing/query-log";

const url = process.env.TEST_DATABASE_URL;

describe("viewer statement (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = Date.now().toString(36);
  const googleId = `user_viewerint_${run}`;
  const email = `viewer-int-${run}@example.test`;
  let userId: bigint;

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    const user = await db.user.create({
      data: {
        googleId,
        email,
        name: "Viewer Int",
        code: run.slice(-6).toUpperCase().padStart(6, "V"),
        subscriptionId: `sub_viewerint_${run}`,
        subscriptionStatus: "past_due",
        currentPeriodEnd: new Date(Date.now() + 30 * 3_600_000),
        billingCustomerId: `cus_viewerint_${run}`,
        chessComProfile: { create: { chessComHandle: `viewerint_${run}`, blitzRating: 1184, rapidRating: 1320 } },
      },
      select: { id: true },
    });
    userId = user.id;
  });

  after(async () => {
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  });

  it("one row with the profile ratings, every column typed as the record says", async () => {
    const record = await queryViewerRecord(db, googleId);
    assert.ok(record);
    for (const column of VIEWER_COLUMNS) assert.ok(column in record, column);
    assert.equal(record.id, userId);
    assert.equal(typeof record.id, "bigint");
    assert.equal(record.role, "USER");
    assert.equal(record.isActive, true);
    assert.equal(record.gamesVersion, 0);
    assert.ok(record.currentPeriodEnd instanceof Date);
    assert.equal(record.subscriptionSourceAt, null);
    assert.equal(record.blitzRating, 1184);
    assert.equal(record.rapidRating, 1320);

    const v = toViewer(record, { now: new Date(), paywallEnabled: true, catalog: {} });
    assert.equal(v.user.ratingLabel, "Blitz 1184");
    assert.equal(v.entitlement.state, "grace");
    assert.equal(v.entitlement.paymentIssue?.state, "last_day");
  });

  it("the provisioning re-read (VIEWER_SELECT by id) returns the same row", async () => {
    const raw = await queryViewerRecord(db, googleId);
    const byId = await readViewerRecordById(db, userId);
    assert.deepEqual(byId, raw);
  });

  it("P4: onboarding columns, the linked accounts (link order) and the newest active run, one statement", async () => {
    await db.$executeRawUnsafe(
      `UPDATE users SET "onboardingStep" = 'GOALS', goals = '{STOP_BLUNDERING,LEARN_OPENINGS}', "timeZone" = 'Asia/Kolkata', "ratingBand" = 'R800_1200' WHERE id = $1::bigint`,
      userId.toString(),
    );
    const now = new Date();
    const accounts = await db.$queryRawUnsafe<{ id: bigint }[]>(
      `INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", "importState", "lastSyncAt", "updatedAt")
       VALUES ($1::bigint, 'CHESSCOM', '9001', 'Knight_${run}', 'knight_${run}', 'RUNNING', $2::timestamptz AT TIME ZONE 'UTC', now()),
              ($1::bigint, 'LICHESS', 'li${run}', 'Li_${run}', 'li_${run}', 'IDLE', NULL, now())
       RETURNING id`,
      userId.toString(),
      now.toISOString(),
    );
    await db.$executeRawUnsafe(
      `INSERT INTO import_runs ("referenceId", "userId", "linkedAccountId", provider, trigger, status, phase, imported, total, "updatedAt")
       VALUES ($1, $2::bigint, $3::bigint, 'CHESSCOM', 'INITIAL', 'RUNNING', 'saving', 212, 480, now())`,
      `cviewerint${run}`.padEnd(25, "0").slice(0, 25),
      userId.toString(),
      accounts[0]!.id.toString(),
    );
    const record = await queryViewerRecord(db, googleId);
    assert.equal(record?.onboardingStep, "GOALS");
    assert.deepEqual(record?.goals, ["STOP_BLUNDERING", "LEARN_OPENINGS"]);
    assert.equal(record?.timeZone, "Asia/Kolkata");
    assert.equal(record?.ratingBand, "R800_1200");
    assert.equal(record?.linkedAccounts.length, 2);
    assert.equal(record?.linkedAccounts[0]?.provider, "CHESSCOM");
    assert.equal(record?.linkedAccounts[0]?.lastSyncAt?.toISOString(), now.toISOString());
    assert.equal(record?.linkedAccounts[1]?.lastSyncAt, null);
    assert.deepEqual(record?.importRun, {
      referenceId: `cviewerint${run}`.padEnd(25, "0").slice(0, 25),
      provider: "CHESSCOM",
      status: "RUNNING",
      phase: "saving",
      imported: 212,
      total: 480,
    });
    assert.deepEqual(await readViewerRecordById(db, userId), record);
    await db.$executeRawUnsafe(`DELETE FROM linked_accounts WHERE "userId" = $1::bigint`, userId.toString());
  });

  it("P9: the game ratings LATERAL and each link's RatingsV1, still one statement; the effective ratings and headline", async () => {
    const { seedPlayerRatings } = await import("@repo/domain/ratings/seedPlayerRatings");
    const { getEffectiveRatings } = await import("@repo/domain/ratings/getEffectiveRatings");
    const { ratingHeadline } = await import("./viewer-dto");
    const ratings = { v: 1, blitz: { rating: 1184, best: 1231, games: 420 }, rapid: { rating: 1320, best: null, games: 6 } };
    await db.$executeRawUnsafe(
      `INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", ratings, "importState", "updatedAt")
       VALUES ($1::bigint, 'CHESSCOM', 'p9v${run}', 'P9v_${run}', 'p9v_${run}', $2::jsonb, 'IDLE', now())`,
      userId.toString(),
      JSON.stringify(ratings),
    );
    await db.$executeRawUnsafe(`UPDATE users SET "ratingBand" = 'R800_1200' WHERE id = $1::bigint`, userId.toString());
    // Before any row: the viewer's ratings are the seed rule (Chess.com blitz/rapid, the level for bullet).
    const logged = new PrismaClient({ datasourceUrl: url, log: [{ emit: "event", level: "query" }] });
    const statements: string[] = [];
    (logged as unknown as { $on(e: "query", cb: (q: { query: string }) => void): void }).$on("query", (q) => statements.push(q.query));
    const first = await queryViewerRecord(logged, googleId);
    // Query events trail the call on a busy runner (CI run 51608212906): wait for them before counting.
    await settledStatements(() => statements, 1);
    await logged.$disconnect();
    assert.equal(statements.length, 1, "still one statement");
    assert.match(statements[0]!, /FROM player_ratings p WHERE p\."userId" = u\.id\) pr ON true/);
    let v = toViewer(first!, { now: new Date(), paywallEnabled: true, catalog: {} });
    assert.deepEqual(
      v.ratings?.map((r) => [r.pool, r.rating, r.rd, r.games, r.source, r.seededFrom]),
      [
        ["BULLET", 1000, 300, 0, "seed", "self"],
        ["BLITZ", 1184, 200, 0, "seed", "chesscom"],
        ["RAPID", 1320, 250, 0, "seed", "chesscom"],
      ],
    );
    assert.equal(ratingHeadline(v.ratings!), "Blitz 1184?");
    assert.deepEqual(first?.linkedAccounts[0]?.ratings, ratings);

    // The link's seed rows (the product writer), then a moved Blitz row: the statement reads them back.
    await seedPlayerRatings(db, userId);
    await db.$executeRawUnsafe(
      `UPDATE player_ratings SET rating = 1190.25, rd = 61.5, games = 7, peak = 1201, "updatedAt" = '2026-11-17 18:30:00.250' WHERE "userId" = $1::bigint AND pool = 'BLITZ'`,
      userId.toString(),
    );
    const record = await queryViewerRecord(db, googleId);
    v = toViewer(record!, { now: new Date(), paywallEnabled: true, catalog: {} });
    const blitz = v.ratings!.find((r) => r.pool === "BLITZ")!;
    assert.deepEqual([blitz.rating, blitz.rd, blitz.games, blitz.peak, blitz.source], [1190.25, 61.5, 7, 1201, "row"]);
    assert.equal(blitz.updatedAt?.toISOString(), "2026-11-17T18:30:00.250Z");
    assert.equal(ratingHeadline(v.ratings!), "Blitz 1190");
    // The same values getEffectiveRatings (its own statement) gives the socket token's fallback.
    const eff = (await getEffectiveRatings(db, [userId])).get(userId)!;
    for (const r of v.ratings!) {
      const e = eff.pools[r.pool];
      assert.deepEqual([r.rating, r.rd, r.games, r.source], [e.rating, e.rd, e.games, e.source], r.pool);
    }
    assert.deepEqual(await readViewerRecordById(db, userId), record);
    await db.$executeRawUnsafe(`DELETE FROM player_ratings WHERE "userId" = $1::bigint`, userId.toString());
    await db.$executeRawUnsafe(`DELETE FROM linked_accounts WHERE "userId" = $1::bigint`, userId.toString());
    await db.$executeRawUnsafe(`UPDATE users SET "ratingBand" = NULL WHERE id = $1::bigint`, userId.toString());
  });

  it("no row for an unknown googleId; a user without a profile has null ratings", async () => {
    assert.equal(await queryViewerRecord(db, `user_nobody_${run}`), null);
    await db.chessComProfile.deleteMany({ where: { userId } });
    const record = await queryViewerRecord(db, googleId);
    assert.equal(record?.blitzRating, null);
    assert.equal(record?.rapidRating, null);
  });
});
