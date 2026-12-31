/**
 * Account deletion on a real Postgres (phase-10 plan §8.12, §12.3 `account-deletion.int.test.ts`, §11.3; D7).
 *
 * The world (every row through the product's own pipelines where one exists):
 *   - members U (deleted) and O (opponent) and their three CC0 blitz games, graded by the worker's grader and written
 *     with every row the worker writes (P3 seed writer through test/api/weakness-world.ts), O's Mistake Bank (A6
 *     `setMomentInBank` on O's reviews: mistakes + cards), U's P6 weakness snapshot (the real computeWeakness);
 *   - U's five bot games (P3 perf-archive builder: graded oracle games and their analyses) and two imported Chess.com
 *     games (the real fixture archive through @repo/chess-import's mapper, on a linked account);
 *   - U's username (the Clerk `user.created` generator), prefs (@repo/domain/prefs patchPreferences), a push
 *     subscription (ME-9b's upsert), an ACCOUNT notification (WP3A's producer), a review share, a P7 coach thread with a
 *     usage day, P8 lesson progress, P9 ratings and an open challenge, a finished tournament with both and a lobby
 *     tournament with U, an OPEN and a DISMISSED report about U and one U made, a P11 consent record, a synthetic
 *     subscription and a trial (so the ledger and the billing cancel step have something to do).
 *
 * After `deleteAccount(U)`: O's games stay with "Deleted player" on U's side and null FKs (incl. the FK-less
 * `game_players."opponentUserId"`), O's rows (players, reviews, mistakes, cards) are intact, U's bot and imported games
 * are gone with their analyses, the finished standing keeps "Deleted player" with userId NULL, the lobby seat is gone,
 * the ledger holds `trialLedgerEmailHash(U.email)`, the open report is gone, the resolved one is unlinked, U's own
 * report has `reporterId NULL`, the consent record is unlinked, one audit row and one ACCOUNT_PURGE job exist, and no
 * row of any table references U's id (every FK column to users, plus the FK-less user columns; audit_logs keep actor
 * ids by design, §11.3). The inline web steps then run through the seams (a provider fake, the Clerk fake): never a
 * real Clerk delete. Also the heavy-persona timing gate: the transaction on a 2,000-game member (seed/perf-archive.ts)
 * at p95 ≤ 1.5 s over 5 runs.
 *
 * Skipped unless TEST_DATABASE_URL is set. Never Neon.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { DELETED_PLAYER_NAME } from "@repo/contracts/http/account";
import { Prisma, PrismaClient } from "@repo/db";
import { openSealed } from "@repo/domain/account/seal";
import { patchPreferences } from "@repo/domain/prefs/patchPreferences";
import { perfFixtures, runPerfSeed } from "@repo/db/seed/perf-archive";
import { writeFixtures } from "@repo/db/seed/writer";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import { installTestDeps } from "../helpers/route-harness";
import { weaknessWorld, type Member } from "../api/weakness-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const PEPPER = randomBytes(32).toString("hex");
const KEY = randomBytes(32);
const ENV = {
  HASH_PEPPER: PEPPER,
  ACCOUNT_DATA_KEYS: `t1:${KEY.toString("base64")}`,
} as const;

/** User columns that carry a member id without a foreign key (the rest come from pg_constraint). */
const FK_LESS_USER_COLUMNS: readonly [string, string][] = [
  ["game_players", "opponentUserId"],
  ["reports", "reportedUserId"],
  ["consent_records", "userId"],
  ["jobs", "userId"],
  ["coach_messages", "userId"],
];

describe("P10 account deletion (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const world = weaknessWorld(url ?? "");
  let db!: PrismaClient;
  let U!: Member;
  let O!: Member;
  let username = "";
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const cancelled: string[] = [];
  const clerkDeleted: string[] = [];
  const kicks: unknown[] = [];
  const events: { event: string; props: Record<string, unknown>; distinctId: string }[] = [];
  const purged: string[] = [];
  const refs = { shared: [] as string[], bot: [] as string[], imported: [] as string[] };
  let deletionId = "";
  let before_: { oPlayers: number; oReviews: number; oMistakes: number; oCards: number } = { oPlayers: 0, oReviews: 0, oMistakes: 0, oCards: 0 };
  const ids = { finished: 0n, lobby: 0n, openReport: "", resolvedReport: "", madeReport: "", consent: 0n };

  const count = async (sql: Prisma.Sql) => Number((await db.$queryRaw<{ n: bigint | number }[]>(sql))[0]!.n);

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    await world.setup();
    db = new PrismaClient({ datasourceUrl: url });
    U = await world.member("del_u");
    O = await world.member("del_o");
    const now = new Date();

    // Seams: the flag, the provider, Clerk, the kick, the server events, the player purge.
    const [profile, billing, deletion, kick, telemetry, dispatch] = await Promise.all([
      import("@/lib/services/profile"),
      import("@/lib/billing/providers"),
      import("@/lib/services/account-deletion"),
      import("@/lib/services/analysis/kick"),
      import("@/lib/account/telemetry.server"),
      import("@/lib/notify/dispatch-policy.server"),
    ]);
    restores.push(profile.setAccountV3Flag(async () => true));
    restores.push(dispatch.setAccountV3Check(async () => true));
    restores.push(profile.setPlayerPurger({ page: (t) => void purged.push(`page:${t}`), cdn: async (t) => void purged.push(`cdn:${t}`) }));
    const provider = createMemoryProvider();
    provider.cancelNow = async (id) => void cancelled.push(id);
    restores.push(billing.setBillingProviderForTests(provider));
    restores.push(deletion.setClerkUserDeleter(async (id) => void clerkDeleted.push(id)));
    restores.push(
      kick.setKickTransport(async (_u, init) => {
        kicks.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 });
      }),
    );
    restores.push(telemetry.setAccountEventSink((event, props, distinctId) => void events.push({ event, props, distinctId })));

    // U's handle (the Clerk user.created generator) and the billing facts of a member who started a trial.
    const { assignGeneratedUsername } = await import("@/lib/services/username");
    username = (await assignGeneratedUsername(U.id, { displayName: "Del Member", now }))!;
    assert.ok(username, "U got a username");
    await db.$executeRaw(Prisma.sql`UPDATE users SET "trialStartedAt" = now() - interval '40 days', "trialEndsAt" = now() - interval '33 days',
        "subscriptionId" = ${`sub_del_${U.ref}`}, "subscriptionStatus" = 'active', "billingCustomerId" = ${`cus_del_${U.ref}`},
        "currentPeriodEnd" = now() + interval '20 days' WHERE id = ${U.id}`);

    // Shared games, O's bank, U's snapshot.
    // O is the fixture's "member" (the side the seed writes the review and moments for), U the member opponent.
    // The oracle games (real best moves, so O's errors become moments the Mistake Bank takes).
    await world.playOracles(O, U, { count: 3 });
    refs.shared = (
      await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT g."referenceId" AS ref FROM games g
        WHERE EXISTS (SELECT 1 FROM game_players a WHERE a."gameId" = g.id AND a."userId" = ${O.id})
          AND EXISTS (SELECT 1 FROM game_players b WHERE b."gameId" = g.id AND b."userId" = ${U.id})`)
    ).map((r) => r.ref);
    assert.equal(refs.shared.length, 3);
    assert.ok((await world.bank(O)) > 0, "O's moments are banked (mistakes + cards)");
    await world.recompute(U);

    // U's bot games (graded) and imported games.
    const bot = perfFixtures({ id: U.id, ref: U.ref, name: U.name, rating: 1350 }, 5, null);
    await writeFixtures(db, bot);
    refs.bot = bot.map((f) => f.game.ref);
    refs.imported = await writeImported(U, 2, now);

    // Settings, push, a notification, a review share.
    await patchPreferences(db as never, U.id, { board: { theme: "walnut" } });
    const { upsertSubscription } = await import("@/lib/notify/subscriptions.server");
    await upsertSubscription(db as never, U.id, { endpoint: `https://push.example.test/${U.ref}`, keys: { p256dh: "BPkey", auth: "authkey" }, platform: "desktop" }, now);
    const { notifyAccount } = await import("@/lib/notify/producers.server");
    await notifyAccount(db as never, { userId: U.id, template: "email_changed", dedupeId: `del-${U.ref}`, now }, { kick: false });
    await db.$executeRaw(Prisma.sql`INSERT INTO shares (code, kind, "ownerId", "gameId", "createdAt")
      SELECT ${randomBytes(5).toString("hex")}, 'REVIEW'::"ShareKind", ${U.id}, g.id, now() FROM games g WHERE g."referenceId" = ${refs.shared[0]!}`);

    // P7 coach thread + usage, P8 lesson progress, P9 ratings + an open challenge.
    await db.$executeRaw(Prisma.sql`WITH t AS (
        INSERT INTO coach_threads ("referenceId", "userId", kind, "subjectKey") VALUES (${`ct${U.ref}`}, ${U.id}, 'GENERAL', 'general') RETURNING id)
      INSERT INTO coach_messages ("referenceId", "threadId", "userId", role, kind) SELECT ${`cm${U.ref}`}, t.id, ${U.id}, 'USER', 'TYPED' FROM t`);
    await db.$executeRaw(Prisma.sql`INSERT INTO coach_usage_days ("userId", day, questions) VALUES (${U.id}, current_date, 3)`);
    await db.$executeRaw(Prisma.sql`INSERT INTO lesson_progress ("userId", "lessonId", "updatedAt") SELECT ${U.id}, id, now() FROM lessons ORDER BY id LIMIT 1`);
    await db.$executeRaw(Prisma.sql`INSERT INTO player_ratings ("userId", pool, rating, "updatedAt") VALUES (${U.id}, 'BLITZ', 1411, now())
      ON CONFLICT DO NOTHING`);
    await db.$executeRaw(Prisma.sql`INSERT INTO challenges (code, "creatorId", "startFrom", "startFen", "initialSeconds", "incrementSeconds", "creatorColor", "expiresAt")
      VALUES (${randomBytes(5).toString("hex")}, ${U.id}, 'START', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 300, 3, 'random', now() + interval '1 day')`);

    // Tournaments: a finished one with both members, a lobby one with U.
    const tour = async (status: string, suffix: string) =>
      (
        await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`INSERT INTO tournaments ("referenceId", name, mode, status, "initialTimeSeconds", "incrementSeconds", "durationMinutes", "createdByUserId", "updatedAt")
          VALUES (${`ctour${suffix}${U.ref}`.slice(0, 30)}, ${`Del ${suffix}`}, 'FREE', ${status}::"TournamentStatus", 180, 2, 30, ${O.id}, now()) RETURNING id`)
      )[0]!.id;
    ids.finished = await tour("COMPLETED", "f");
    ids.lobby = await tour("LOBBY", "l");
    for (const [t, m, n] of [[ids.finished, U, "u"], [ids.finished, O, "o"], [ids.lobby, U, "l"]] as const) {
      await db.$executeRaw(Prisma.sql`INSERT INTO tournament_participants ("referenceId", "tournamentId", "userId", "displayName", points, "updatedAt")
        VALUES (${`ctp${n}${U.ref}`.slice(0, 30)}, ${t}, ${m.id}, ${m === U ? username : "Opp"}, 2.5, now())`);
    }

    // Reports: OPEN and DISMISSED about U, one U made about O; a consent record of U.
    const rep = async (k: string, reporter: bigint, target: Member, status: string) => {
      const ref = `crep${k}${U.ref}`.slice(0, 30);
      await db.$executeRaw(Prisma.sql`INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", "reportedUserId", reason, status, "createdAt")
        VALUES (${ref}, ${reporter}, 'USER'::"ReportTarget", ${target.ref}, ${target.id}, 'ABUSE'::"ReportReason", ${status}::"ReportStatus", now())`);
      return ref;
    };
    ids.openReport = await rep("o", O.id, U, "OPEN");
    ids.resolvedReport = await rep("r", O.id, U, "DISMISSED");
    ids.madeReport = await rep("m", U.id, O, "OPEN");
    ids.consent = (
      await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`INSERT INTO consent_records ("userId", version, analytics, replay, marketing, method, source)
        VALUES (${U.id}, 'v1', true, false, false, 'save', 'settings') RETURNING id`)
    )[0]!.id;

    before_ = {
      oPlayers: await count(Prisma.sql`SELECT count(*) AS n FROM game_players WHERE "userId" = ${O.id}`),
      oReviews: await count(Prisma.sql`SELECT count(*) AS n FROM player_reviews pr JOIN game_players gp ON gp."gameId" = pr."gameId" AND gp.color = pr.color WHERE gp."userId" = ${O.id}`),
      oMistakes: await count(Prisma.sql`SELECT count(*) AS n FROM mistakes WHERE "userId" = ${O.id}`),
      oCards: await count(Prisma.sql`SELECT count(*) AS n FROM training_cards WHERE "userId" = ${O.id}`),
    };
    assert.ok(before_.oMistakes > 0 && before_.oCards > 0, "O has a Mistake Bank to keep");
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    if (db) {
      await db.$executeRaw(Prisma.sql`DELETE FROM tournament_participants WHERE "tournamentId" IN (${ids.finished}, ${ids.lobby})`);
      await db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE id IN (${ids.finished}, ${ids.lobby})`);
      await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "referenceId" IN (${ids.openReport}, ${ids.resolvedReport}, ${ids.madeReport})`);
      await db.$executeRaw(Prisma.sql`DELETE FROM consent_records WHERE id = ${ids.consent}`);
      if (deletionId) await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" = ${`purge:${deletionId}`}`);
      if (deletionId) await db.$executeRaw(Prisma.sql`DELETE FROM account_deletions WHERE id = ${deletionId}`);
      await db.$disconnect();
    }
    await world.teardown();
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  /** Two real Chess.com games of the P4 fixture archive, mapped by @repo/chess-import, on a linked account of `m`. */
  async function writeImported(m: Member, n: number, now: Date): Promise<string[]> {
    const { fixtureGames } = await import("@repo/db/seed/p04-personas");
    const games = fixtureGames("chesscom-knightowl_88").slice(0, n);
    const account = (
      await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", "linkedAt", "updatedAt")
        VALUES (${m.id}, 'CHESSCOM', ${`ext-${m.ref}`}, 'knightowl_88', 'knightowl_88', now(), now()) RETURNING id`)
    )[0]!.id;
    const out: string[] = [];
    for (const [i, g] of games.entries()) {
      const ref = `cimp${i}${m.ref}`.slice(0, 30);
      await db.$executeRaw(Prisma.sql`
        WITH ins AS (
          INSERT INTO games ("referenceId", source, "externalId", "externalUrl", mode, status, rated, "timeClass",
              "completedAt", "expiresAt", "whiteName", "blackName", "whiteRating", "blackRating", "whiteTitle", "blackTitle",
              outcome, "endMethod", result, "winnerId", "ecoCode", "openingName", moves, "moveClocksMs", "plyCount", "startPly",
              "startingFen", fen, "initialTimeSeconds", "incrementSeconds", "creatorTimeRemaining", "opponentTimeRemaining",
              "creatorId", "whitePlayerId", "blackPlayerId", "analysisStatus", "createdAt", "updatedAt")
          VALUES (${ref}, 'CHESSCOM'::"GameSource", ${`${g.externalId}-${m.ref}`}, ${g.externalUrl}, 'IMPORTED', 'COMPLETED', ${g.rated},
              ${g.timeClass}::"TimeClass", ${g.endedAt}, ${g.endedAt}, ${g.whiteName}, ${g.blackName}, ${g.whiteRating}, ${g.blackRating},
              ${g.whiteTitle}, ${g.blackTitle}, ${g.outcome}::"GameWinner", ${g.endMethod}::"GameEndMethod", ${g.legacyResult}::"GameResult",
              ${g.memberWon ? m.id : null}::bigint, ${g.ecoCode}, ${g.openingName}, ${g.moves}, ${g.moveClocksMs}::int[], ${g.plyCount},
              ${g.startPly}, ${g.startingFen}, ${g.fen}, ${g.initialTimeSeconds}, ${g.incrementSeconds}, ${g.creatorTimeRemaining},
              ${g.opponentTimeRemaining}, ${m.id}, ${g.color === "w" ? m.id : null}::bigint, ${g.color === "b" ? m.id : null}::bigint, 'NONE',
              ${now}, ${now})
          RETURNING id)
        INSERT INTO game_players ("gameId", "userId", color, source, mode, "timeClass", rated, "endedAt", result,
            "ratingBefore", "ratingDelta", "opponentName", "opponentRating", "ecoCode", "linkedAccountId", "createdAt", "updatedAt")
        SELECT ins.id, ${m.id}, ${g.color}, 'CHESSCOM'::"GameSource", 'IMPORTED', ${g.timeClass}::"TimeClass", ${g.rated}, ${g.endedAt},
            ${g.result}::"PlayerResult", ${g.ratingBefore}, ${g.ratingDelta}, ${g.opponentName.slice(0, 40)}, ${g.opponentRating},
            ${g.ecoCode}, ${account}, ${now}, ${now}
          FROM ins`);
      out.push(ref);
    }
    return out;
  }

  it("blockers: a live game answers 409 in_game and changes nothing", async () => {
    const { deleteAccount } = await import("@/lib/services/account-deletion");
    const live = await import("@repo/db/live");
    const g = await live.createMatchedGame(db as never, {
      white: { userId: U.id, name: "U", rating: 1500 },
      black: { userId: O.id, name: "O", rating: 1500 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      ratedEligible: false,
      startsAt: new Date(Date.now() - 5_000),
      joinDeadline: new Date(Date.now() + 10_000),
    });
    try {
      await assert.rejects(
        deleteAccount({ userId: U.id, source: "user", confirm: username, now: new Date(), after: () => undefined }),
        (err: { code?: string; details?: { reason?: string } }) => err.code === "conflict" && err.details?.reason === "in_game",
      );
      await assert.rejects(
        deleteAccount({ userId: U.id, source: "user", confirm: username.toUpperCase(), now: new Date(), after: () => undefined }),
        (err: { code?: string; details?: { reason?: string } }) => err.code === "validation_failed" && err.details?.reason === "confirm_mismatch",
      );
      assert.equal(await count(Prisma.sql`SELECT count(*) AS n FROM users WHERE id = ${U.id}`), 1);
    } finally {
      await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id = ${g.id}`);
    }
  });

  it("deleteAccount: the transaction anonymises, deletes, records the outbox; nothing references U afterwards", async () => {
    const { deleteAccount, userRefHash, runWebPurgeStep } = await import("@/lib/services/account-deletion");
    const { trialLedgerEmailHash } = await import("@/lib/billing/trial-ledger");
    const deps = installTestDeps({});
    const tasks: (() => unknown)[] = [];
    restores.push(deps.restore);
    const result = await deleteAccount({ userId: U.id, source: "user", confirm: username, now: new Date(), requestId: "req-del", after: (t) => void tasks.push(t) });
    assert.ok(result);
    deletionId = result.deletionId;
    assert.match(result.emailMasked, /^.••••@test\.invalid$/);

    // U is gone; O's three games stay, U's side anonymised, every U FK on them null.
    assert.equal(await count(Prisma.sql`SELECT count(*) AS n FROM users WHERE id = ${U.id}`), 0);
    const shared = await db.$queryRaw<{ ref: string; whiteName: string; blackName: string; whitePlayerId: bigint | null; blackPlayerId: bigint | null; creatorId: bigint | null; opponentId: bigint | null; whiteRating: number | null; blackRating: number | null }[]>(
      Prisma.sql`SELECT "referenceId" AS ref, "whiteName", "blackName", "whitePlayerId", "blackPlayerId", "creatorId", "opponentId", "whiteRating", "blackRating"
        FROM games WHERE "referenceId" = ANY(${refs.shared})`,
    );
    assert.equal(shared.length, 3, "O keeps the three shared games");
    for (const g of shared) {
      const uWhite = g.whitePlayerId === null;
      assert.equal(uWhite ? g.whiteName : g.blackName, DELETED_PLAYER_NAME, g.ref);
      assert.equal(uWhite ? g.whiteRating : g.blackRating, null, g.ref);
      assert.equal(String(uWhite ? g.blackPlayerId : g.whitePlayerId), String(O.id), `${g.ref}: O's side intact`);
      assert.ok(g.creatorId === null || String(g.creatorId) === String(O.id));
      assert.ok(g.opponentId === null || String(g.opponentId) === String(O.id));
    }
    const oRows = await db.$queryRaw<{ opponentName: string; opponentUserId: bigint | null; opponentRating: number | null }[]>(
      Prisma.sql`SELECT gp."opponentName", gp."opponentUserId", gp."opponentRating" FROM game_players gp JOIN games g ON g.id = gp."gameId"
        WHERE g."referenceId" = ANY(${refs.shared}) AND gp."userId" = ${O.id}`,
    );
    assert.equal(oRows.length, 3);
    for (const r of oRows) {
      assert.equal(r.opponentName, DELETED_PLAYER_NAME);
      assert.equal(r.opponentUserId, null);
      assert.equal(r.opponentRating, null);
    }
    assert.deepEqual(
      {
        oPlayers: await count(Prisma.sql`SELECT count(*) AS n FROM game_players WHERE "userId" = ${O.id}`),
        oReviews: await count(Prisma.sql`SELECT count(*) AS n FROM player_reviews pr JOIN game_players gp ON gp."gameId" = pr."gameId" AND gp.color = pr.color WHERE gp."userId" = ${O.id}`),
        oMistakes: await count(Prisma.sql`SELECT count(*) AS n FROM mistakes WHERE "userId" = ${O.id}`),
        oCards: await count(Prisma.sql`SELECT count(*) AS n FROM training_cards WHERE "userId" = ${O.id}`),
      },
      before_,
      "O's players, reviews, mistakes and cards are intact",
    );

    // U's bot and imported games are gone, with their analyses.
    const gone = [...refs.bot, ...refs.imported];
    assert.equal(await count(Prisma.sql`SELECT count(*) AS n FROM games WHERE "referenceId" = ANY(${gone})`), 0);
    assert.equal(await count(Prisma.sql`SELECT count(*) AS n FROM game_analyses ga JOIN games g ON g.id = ga."gameId" WHERE g."referenceId" = ANY(${gone})`), 0);

    // Standings: the finished seat stays as "Deleted player", the lobby seat is gone.
    const seats = await db.$queryRaw<{ tournamentId: bigint; userId: bigint | null; displayName: string | null }[]>(
      Prisma.sql`SELECT "tournamentId", "userId", "displayName" FROM tournament_participants WHERE "tournamentId" IN (${ids.finished}, ${ids.lobby}) ORDER BY id`,
    );
    const finished = seats.filter((s) => String(s.tournamentId) === String(ids.finished));
    assert.equal(finished.length, 2);
    assert.ok(finished.some((s) => s.userId === null && s.displayName === DELETED_PLAYER_NAME), "the finished seat is anonymised");
    assert.equal(seats.filter((s) => String(s.tournamentId) === String(ids.lobby)).length, 0, "the lobby seat is gone");

    // The ledger: the same hash P4's trial checks compute.
    assert.equal(await count(Prisma.sql`SELECT count(*) AS n FROM trial_ledger WHERE "emailHash" = ${trialLedgerEmailHash(U.email, PEPPER)}`), 1);

    // Reports and consent.
    const reports = await db.$queryRaw<{ ref: string; reporterId: bigint | null; reportedUserId: bigint | null }[]>(
      Prisma.sql`SELECT "referenceId" AS ref, "reporterId", "reportedUserId" FROM reports WHERE "referenceId" IN (${ids.openReport}, ${ids.resolvedReport}, ${ids.madeReport})`,
    );
    const byRef = new Map(reports.map((r) => [r.ref, r]));
    assert.equal(byRef.has(ids.openReport), false, "the open report about U is deleted");
    assert.equal(byRef.get(ids.resolvedReport)?.reportedUserId, null, "the resolved report is unlinked");
    assert.equal(byRef.get(ids.madeReport)?.reporterId, null, "U's own report keeps no reporter");
    assert.equal((await db.$queryRaw<{ userId: bigint | null }[]>(Prisma.sql`SELECT "userId" FROM consent_records WHERE id = ${ids.consent}`))[0]?.userId, null);

    // The outbox row, its job, the audit row.
    const row = (
      await db.$queryRaw<{ userRefHash: string; emailHash: string; clerkUserId: string | null; billingSubscriptionId: string | null; emailEnc: Uint8Array | null; r2Prefixes: string[]; posthogDistinctId: string | null; source: string; steps: Record<string, { status: string }> }[]>(
        Prisma.sql`SELECT "userRefHash", "emailHash", "clerkUserId", "billingSubscriptionId", "emailEnc", "r2Prefixes", "posthogDistinctId", source, steps FROM account_deletions WHERE id = ${deletionId}`,
      )
    )[0]!;
    assert.equal(row.userRefHash, userRefHash(U.ref, PEPPER));
    assert.equal(row.emailHash, trialLedgerEmailHash(U.email, PEPPER));
    assert.equal(row.source, "user");
    assert.equal(row.posthogDistinctId, U.ref);
    assert.deepEqual(row.r2Prefixes, [`avatars/${U.ref}/`, `exports/${U.ref}/`]);
    assert.equal(row.billingSubscriptionId, `sub_del_${U.ref}`);
    assert.ok(row.clerkUserId);
    assert.equal(openSealed(row.emailEnc!, [{ kid: "t1", key: KEY }]), U.email, "the sealed address opens with ACCOUNT_DATA_KEYS");
    assert.deepEqual(
      Object.fromEntries(Object.entries(row.steps).map(([k, v]) => [k, v.status])),
      { billing_cancel: "pending", billing_customer_delete: "pending", clerk_delete: "pending", lichess_revoke: "skipped", r2_delete: "pending", posthog_delete: "pending", confirmation_email: "pending" },
    );
    assert.equal(await count(Prisma.sql`SELECT count(*) AS n FROM jobs WHERE kind = 'ACCOUNT_PURGE' AND "dedupeKey" = ${`purge:${deletionId}`} AND status = 'QUEUED'`), 1);
    const audits = await db.$queryRaw<{ actorUserId: bigint | null; meta: Record<string, unknown> }[]>(
      Prisma.sql`SELECT "actorUserId", meta FROM audit_logs WHERE action = 'account.deleted' AND "targetId" = ${userRefHash(U.ref, PEPPER)}`,
    );
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.actorUserId, null);
    assert.deepEqual(audits[0]!.meta, { source: "user", games: 10, hadSubscription: true });

    // No row anywhere references U (every FK column to users + the FK-less user columns).
    const fkColumns = await db.$queryRaw<{ tbl: string; col: string }[]>(Prisma.sql`SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass`);
    assert.ok(fkColumns.length >= 30, `found ${fkColumns.length} FK columns`);
    const leftovers: string[] = [];
    for (const { tbl, col } of [...fkColumns, ...FK_LESS_USER_COLUMNS.map(([tbl, col]) => ({ tbl, col }))]) {
      const n = await count(Prisma.sql`SELECT count(*) AS n FROM ${Prisma.raw(`"${tbl.replace(/"/g, "")}"`)} WHERE ${Prisma.raw(`"${col}"`)} = ${U.id}`);
      if (n > 0) leftovers.push(`${tbl}.${col}: ${n}`);
    }
    assert.deepEqual(leftovers, [], "no row references the deleted member");

    // after(): the player purge (synchronous part), then the inline web steps through the fakes and the worker kick.
    assert.ok(purged.includes(`page:player:${username.toLowerCase()}`), "the player page cache is purged");
    for (const t of tasks) await t();
    assert.deepEqual(cancelled, [`sub_del_${U.ref}`], "the subscription is cancelled through the provider seam");
    assert.equal(clerkDeleted.length, 1, "the Clerk delete goes through the seam (never a real Clerk call)");
    const after1 = (
      await db.$queryRaw<{ clerkUserId: string | null; billingSubscriptionId: string | null; steps: Record<string, { status: string; attempts: number }> }[]>(
        Prisma.sql`SELECT "clerkUserId", "billingSubscriptionId", steps FROM account_deletions WHERE id = ${deletionId}`,
      )
    )[0]!;
    assert.equal(after1.clerkUserId, null);
    assert.equal(after1.billingSubscriptionId, null);
    assert.equal(after1.steps.billing_cancel!.status, "done");
    assert.equal(after1.steps.billing_cancel!.attempts, 1);
    assert.equal(after1.steps.billing_customer_delete!.status, "done", "M5: the provider customer is deleted after the cancel");
    assert.equal(after1.steps.clerk_delete!.status, "done");
    assert.ok(kicks.some((k) => (k as { reason?: string; kinds?: string[] }).reason === "purge"), "the worker is kicked for the purge");
    const completed = events.filter((e) => e.event === "account_delete_completed");
    assert.equal(completed.length, 1, "account_delete_completed exactly once");
    assert.equal(completed[0]!.distinctId, U.ref);
    assert.deepEqual(
      { source: completed[0]!.props.source, hadSubscription: completed[0]!.props.hadSubscription, inTrial: completed[0]!.props.inTrial, games: completed[0]!.props.games },
      { source: "user", hadSubscription: true, inTrial: false, games: 10 },
    );

    // INT-P1 is idempotent: a second call answers the stored state without a call.
    assert.deepEqual(await runWebPurgeStep(deletionId, "billing_cancel", { now: new Date() }), { status: "done" });
    assert.equal(cancelled.length, 1);

    // Clerk's later user.deleted for the same member finds nothing to do.
    assert.equal(await deleteAccount({ userId: U.id, source: "clerk", now: new Date(), after: () => undefined }), null);
  });
});

/** The heavy-fixture gate (plan §12.3, §9.5): the transaction on a 2,000-game member, p95 ≤ 1.5 s over 5 runs. */
describe("P10 account deletion timing on the 2,000-game persona (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const created: bigint[] = [];

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    db = new PrismaClient({ datasourceUrl: url });
    const [profile, deletion] = await Promise.all([import("@/lib/services/profile"), import("@/lib/services/account-deletion")]);
    restores.push(profile.setPlayerPurger({ page: () => undefined, cdn: async () => undefined }));
    restores.push(deletion.setClerkUserDeleter(async () => undefined));
  });
  after(async () => {
    for (const r of restores.reverse()) r();
    if (db) {
      if (created.length) await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${created.map(String)}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE kind = 'ACCOUNT_PURGE' AND payload->>'deletionId' IN (SELECT id FROM account_deletions WHERE source = 'admin')`);
      await db.$executeRaw(Prisma.sql`DELETE FROM account_deletions WHERE source = 'admin'`);
      await db.$disconnect();
    }
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("deletes a member with 2,000 games in ≤ 1.5 s (p95 of 5 runs)", { timeout: 1_200_000 }, async () => {
    const { deleteAccount } = await import("@/lib/services/account-deletion");
    const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const email = `p10-del-perf-${run}-${i}@test.invalid`;
      const ref = `cdelperf${run}${i}`.padEnd(22, "0").slice(0, 25);
      const [u] = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`INSERT INTO users ("referenceId", code, "googleId", email, name, username, "usernameKey", "updatedAt")
        VALUES (${ref}, ${`dp${run}${i}`.slice(0, 20)}, ${`g-delperf-${run}-${i}`}, ${email}, 'Perf Member', ${`perf_${run}${i}`.slice(0, 20)}, ${`perf_${run}${i}`.slice(0, 20).toLowerCase()}, now())
        RETURNING id`);
      created.push(u!.id);
      await db.$executeRaw(Prisma.sql`INSERT INTO user_stats ("referenceId", "userId", "updatedAt") VALUES (${`s${ref}`.slice(0, 30)}, ${u!.id}, now())`);
      const seeded = await runPerfSeed(db, { apply: true, rows: 2000, email });
      assert.equal(seeded.written, 2000, "the perf persona has 2,000 games");
      const t0 = performance.now();
      const result = await deleteAccount({ userId: u!.id, source: "admin", now: new Date(), after: () => undefined });
      times.push(performance.now() - t0);
      assert.ok(result, `run ${i} deleted`);
      assert.equal(Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM games WHERE "creatorId" = ${u!.id} OR "whitePlayerId" = ${u!.id} OR "blackPlayerId" = ${u!.id}`))[0]!.n), 0);
    }
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
    console.log(`[p10-deletion-timing] runs ms: ${times.map((t) => t.toFixed(0)).join(", ")}; p95 ${p95.toFixed(0)} ms`);
    assert.ok(p95 <= 1500, `p95 ${p95.toFixed(0)} ms > 1500 ms`);
  });
});

/**
 * Security review H1 and M5: the billing steps of the purge. A subscription the current provider does not hold (no
 * provider customer on the row: a retired provider's) is recorded `retired_provider` and never sent to the current
 * provider; the provider customer is deleted (anonymised) after the cancel — a lifetime buyer's too — and never
 * before the cancel is settled.
 */
describe("P10 account deletion: the billing steps (security review H1, M5) (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const created: bigint[] = [];
  const calls: string[] = [];
  let failCancel = false;
  let exceptions: { err: unknown; context: unknown }[] = [];
  const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let seq = 0;

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    db = new PrismaClient({ datasourceUrl: url });
    const [profile, deletion, billing] = await Promise.all([
      import("@/lib/services/profile"),
      import("@/lib/services/account-deletion"),
      import("@/lib/billing/providers"),
    ]);
    restores.push(profile.setPlayerPurger({ page: () => undefined, cdn: async () => undefined }));
    restores.push(deletion.setClerkUserDeleter(async () => undefined));
    const provider = createMemoryProvider();
    provider.cancelNow = async (id) => {
      if (failCancel) throw new (await import("@/lib/billing/providers/types")).BillingProviderError("down", "unavailable");
      calls.push(`cancelNow ${id}`);
    };
    provider.deleteCustomer = async (id) => void calls.push(`deleteCustomer ${id}`);
    restores.push(billing.setBillingProviderForTests(provider));
    const deps = installTestDeps({});
    exceptions = deps.recorded.exceptions;
    restores.push(deps.restore);
  });
  after(async () => {
    for (const r of restores.reverse()) r();
    if (db) {
      if (created.length) await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${created.map(String)}::bigint[])`);
      await db.$disconnect();
    }
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  /** A bare member with the given billing columns; deleted through the product's deletion (source admin). */
  async function deleteMember(billing: { subscriptionId: string | null; customerId: string | null; provider?: string | null; planInterval?: string | null }) {
    seq++;
    const ref = `cdelbill${run}${seq}`.padEnd(22, "0").slice(0, 25);
    const [u] = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt",
        "subscriptionId", "subscriptionStatus", "billingCustomerId", "billingProvider", "planInterval", "currentPeriodEnd")
      VALUES (${ref}, ${`db${run}${seq}`.slice(0, 20)}, ${`g-delbill-${run}-${seq}`}, ${`p10-delbill-${run}-${seq}@test.invalid`}, 'Bill Member', now(),
        ${billing.subscriptionId}, 'active', ${billing.customerId}, ${billing.provider === undefined ? (billing.customerId ? BILLING_PROVIDER_INFO.id : null) : billing.provider},
        ${billing.planInterval ?? "month"}, ${billing.planInterval === "lifetime" ? null : new Date(Date.now() + 20 * 86_400_000)})
      RETURNING id`);
    created.push(u!.id);
    const { deleteAccount } = await import("@/lib/services/account-deletion");
    const tasks: (() => unknown)[] = [];
    const result = await deleteAccount({ userId: u!.id, source: "admin", now: new Date(), after: (t) => void tasks.push(t) });
    assert.ok(result);
    calls.length = 0;
    exceptions.length = 0;
    for (const t of tasks) await t();
    const row = (
      await db.$queryRaw<{ billingCustomerId: string | null; billingSubscriptionId: string | null; steps: Record<string, { status: string; attempts: number }>; completedAt: Date | null }[]>(
        Prisma.sql`SELECT "billingCustomerId", "billingSubscriptionId", steps, "completedAt" FROM account_deletions WHERE id = ${result.deletionId}`,
      )
    )[0]!;
    return { deletionId: result.deletionId, row };
  }

  it("M5: after the cancel, the provider customer is deleted as its own step (ids nulled, idempotent)", async () => {
    const { deletionId, row } = await deleteMember({ subscriptionId: `sub_b${run}`, customerId: `cus_b${run}` });
    assert.deepEqual(calls, [`cancelNow sub_b${run}`, `deleteCustomer cus_b${run}`], "cancel first, then the customer");
    assert.deepEqual([row.steps.billing_cancel?.status, row.steps.billing_customer_delete?.status], ["done", "done"]);
    assert.deepEqual([row.billingSubscriptionId, row.billingCustomerId], [null, null]);
    const { runWebPurgeStep } = await import("@/lib/services/account-deletion");
    calls.length = 0;
    assert.deepEqual(await runWebPurgeStep(deletionId, "billing_customer_delete", { now: new Date() }), { status: "done" });
    assert.deepEqual(calls, [], "a settled step makes no call");
  });

  it("M5: a lifetime buyer has nothing to cancel but the customer is still deleted (the email is freed)", async () => {
    const { row } = await deleteMember({ subscriptionId: `ord_l${run}`, customerId: `cus_l${run}`, planInterval: "lifetime" });
    assert.deepEqual(calls, [`deleteCustomer cus_l${run}`]);
    assert.deepEqual([row.steps.billing_cancel?.status, row.steps.billing_customer_delete?.status], ["skipped", "done"]);
  });

  it("M5: the customer is never deleted before the cancel is settled (the step fails and retries)", async () => {
    failCancel = true;
    try {
      const { deletionId, row } = await deleteMember({ subscriptionId: `sub_w${run}`, customerId: `cus_w${run}` });
      assert.deepEqual(calls, [], "no cancel landed, no customer delete");
      assert.deepEqual([row.steps.billing_cancel?.status, row.steps.billing_customer_delete?.status], ["pending", "pending"]);
      assert.equal(row.billingCustomerId, `cus_w${run}`);
      failCancel = false;
      const { runWebPurgeStep } = await import("@/lib/services/account-deletion");
      assert.deepEqual(await runWebPurgeStep(deletionId, "billing_cancel", { now: new Date() }), { status: "done" });
      assert.deepEqual(await runWebPurgeStep(deletionId, "billing_customer_delete", { now: new Date() }), { status: "done" });
      assert.deepEqual(calls, [`cancelNow sub_w${run}`, `deleteCustomer cus_w${run}`]);
    } finally {
      failCancel = false;
    }
  });

  it("H1: a subscription with no current-provider customer is recorded retired_provider, never sent to the provider, alerted with ids only", async () => {
    for (const billing of [
      { subscriptionId: `sub_r${run}`, customerId: null },
      // A customer of another provider (billingProvider names a different adapter): not ours to cancel or delete.
      { subscriptionId: `sub_o${run}`, customerId: `cus_o${run}`, provider: "previous" },
    ]) {
      const { deletionId, row } = await deleteMember(billing);
      assert.deepEqual(calls, [], `${billing.subscriptionId}: no provider call`);
      assert.equal(row.steps.billing_cancel?.status, "retired_provider", billing.subscriptionId);
      assert.equal(row.steps.billing_customer_delete?.status, "skipped", "no current-provider customer to delete");
      assert.equal(row.billingSubscriptionId, billing.subscriptionId, "the id stays for the owner");
      assert.equal(row.completedAt, null, "the deletion stays open");
      assert.equal(exceptions.length, 1, "one Sentry error");
      const ctx = exceptions[0]!.context as { tags?: Record<string, string>; extra?: Record<string, unknown> };
      assert.deepEqual(ctx.extra, { deletionId, subscriptionId: billing.subscriptionId });
      assert.ok(!JSON.stringify(exceptions[0]).includes("@test.invalid"), "no email");
      // Retried (the worker, the inline attempt again): settled, no call, no second alert.
      const { runWebPurgeStep } = await import("@/lib/services/account-deletion");
      assert.deepEqual(await runWebPurgeStep(deletionId, "billing_cancel", { now: new Date() }), { status: "retired_provider" });
      assert.deepEqual(calls, []);
      assert.equal(exceptions.length, 1);
    }
  });
});
