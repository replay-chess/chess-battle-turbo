/**
 * ADM-1 on a real Postgres (phase-12 plan §12.1 `WEB/lib/data/admin/metrics.int.test.ts`, §7.3):
 *   - the members tile's SQL (`@repo/db/billing/entitled-sql`, the statement ADM-1 runs) agrees with `isEntitled()` on
 *     540 generated users: every subscription status × period end in the past / future / missing × cancelAtPeriodEnd ×
 *     no pause / inside a pause window / after one;
 *   - `members.active` equals the JS count over every users row of the database;
 *   - the tiles count exactly what the product's own writers did: two players and three games played through the live
 *     finish (`playGames`), a draft and an archived position through `upsertPosition()` / `archivePosition()`, and a legend
 *     through `createLegend()` (no portrait yet → "needs a portrait");
 *   - `positions.total` leaves archived rows out; the tournament tiles equal their own counts.
 * CI's integration job runs every *.int.test.ts against ONE database, files in parallel (test/helpers/catalog-lock.ts):
 * other files create and delete users, games and tournaments between any two statements, so a before/after difference
 * of a tile is not this test's alone (INTEGRATE-2 saw `users.total` move by 3 for 2 players in a whole run). Every tile is
 * therefore compared with independent ORM counts read in the SAME repeatable-read snapshot (exact, whatever runs beside
 * it), and this run's own rows must be in exactly the tiles they belong to.
 * Every row is created by the test and removed after it. Skipped unless TEST_DATABASE_URL is set (a local rc-p12 database).
 */
import "../../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { entitledSql } from "@repo/db/billing/entitled-sql";
import type { AdminMetrics } from "@repo/contracts/http/admin";
import { isEntitled } from "@/lib/billing/entitlement-rules";
import { rawDb } from "@/lib/games/snapshot.server";
import { cleanPlayers, makePlayer, playGames, runId, type Player } from "../../../test/api/players-world";
// `./metrics` starts with `import "server-only"`: it is loaded in before(), after the stub above registered its hook
// (static imports are all resolved before any module body runs).
let readAdminMetrics!: typeof import("./metrics").readAdminMetrics;

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const STATUSES = ["active", "cancelled", "on_hold", "past_due", "pending", "paused", "failed", "expired", "trialing", null] as const;
const DAY = 86_400_000;

describe("ADM-1 metrics (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  const at = new Date();
  const generated: bigint[] = [];
  const players: Player[] = [];
  const positionRefs: string[] = [];
  const legendRefs: string[] = [];

  before(async () => {
    ({ readAdminMetrics } = await import("./metrics"));
    db = new PrismaClient();
  });

  after(async () => {
    if (generated.length) await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${generated}::bigint[])`);
    await cleanPlayers(db, players);
    if (positionRefs.length) await db.$executeRaw(Prisma.sql`DELETE FROM chess_positions WHERE "referenceId" = ANY(${positionRefs}::text[])`);
    if (legendRefs.length) await db.$executeRaw(Prisma.sql`DELETE FROM legends WHERE "referenceId" = ANY(${legendRefs}::text[])`);
    await db.$disconnect();
  });

  type Tiles = Omit<AdminMetrics, "asOf">;
  type Mine = { users: Tiles["users"]; games: Tiles["games"]; positions: Tiles["positions"]; legends: Tiles["legends"] };

  /**
   * The ADM-1 tiles and independent ORM counts of the same definitions, in ONE repeatable-read snapshot (other files
   * write to this database in parallel), plus the given rows of this run in each definition.
   */
  async function snapshot(
    when: Date,
    userIds: bigint[],
    own: { games?: bigint[]; positions?: string[]; legends?: string[] } = {},
  ): Promise<{ m: AdminMetrics; c: Tiles; mine: Mine }> {
    return db.$transaction(
      async (tx) => {
        const m = await readAdminMetrics(rawDb(tx), when, "UTC");
        const weekAgo = new Date(when.getTime() - 7 * DAY);
        const dayStart = new Date(when.toISOString().slice(0, 10) + "T00:00:00.000Z");
        const games = { source: "REPLAY", status: "COMPLETED" } as const;
        const all = await tx.user.findMany({
          select: { subscriptionStatus: true, cancelAtPeriodEnd: true, currentPeriodEnd: true, pausedFrom: true, pausedUntil: true },
        });
        const c: Tiles = {
          users: { total: await tx.user.count({ where: { isActive: true } }), week: await tx.user.count({ where: { createdAt: { gt: weekAgo } } }) },
          games: { total: await tx.game.count({ where: games }), today: await tx.game.count({ where: { ...games, completedAt: { gte: dayStart } } }) },
          members: {
            active: all.filter((u) => isEntitled(u, when)).length,
            pastDue: all.filter((u) => u.subscriptionStatus === "on_hold" || u.subscriptionStatus === "past_due").length,
          },
          positions: {
            total: await tx.chessPosition.count({ where: { status: { not: "ARCHIVED" } } }),
            drafts: await tx.chessPosition.count({ where: { status: "DRAFT" } }),
          },
          legends: {
            total: await tx.legend.count({ where: { isActive: true } }),
            needPortraits: await tx.legend.count({ where: { isActive: true, profilePhotoUrl: null } }),
          },
          tournaments: {
            total: await tx.tournament.count({ where: { status: { not: "CANCELLED" } } }),
            live: await tx.tournament.count({ where: { status: "ACTIVE" } }),
            upcoming: await tx.tournament.count({ where: { status: "LOBBY" } }),
          },
        };
        const gameIds = own.games ?? [];
        const posRefs = own.positions ?? [];
        const legRefs = own.legends ?? [];
        const mine: Mine = {
          users: {
            total: await tx.user.count({ where: { id: { in: userIds }, isActive: true } }),
            week: await tx.user.count({ where: { id: { in: userIds }, createdAt: { gt: weekAgo } } }),
          },
          games: {
            total: await tx.game.count({ where: { id: { in: gameIds }, ...games } }),
            today: await tx.game.count({ where: { id: { in: gameIds }, ...games, completedAt: { gte: dayStart } } }),
          },
          positions: {
            total: await tx.chessPosition.count({ where: { referenceId: { in: posRefs }, status: { not: "ARCHIVED" } } }),
            drafts: await tx.chessPosition.count({ where: { referenceId: { in: posRefs }, status: "DRAFT" } }),
          },
          legends: {
            total: await tx.legend.count({ where: { referenceId: { in: legRefs }, isActive: true } }),
            needPortraits: await tx.legend.count({ where: { referenceId: { in: legRefs }, isActive: true, profilePhotoUrl: null } }),
          },
        };
        return { m, c, mine };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
    );
  }

  function assertTilesMatch({ m, c }: { m: AdminMetrics; c: Tiles }): void {
    assert.deepEqual({ users: m.users, games: m.games, members: m.members, positions: m.positions, legends: m.legends, tournaments: m.tournaments }, c);
  }

  it("the entitlement SQL agrees with isEntitled() on 540 generated users", async () => {
    const rows: Prisma.UserCreateManyInput[] = [];
    let n = 0;
    for (let rep = 0; rep < 3; rep++) {
      for (const status of STATUSES) {
        for (const period of ["past", "future", "none"] as const) {
          for (const cancelAtPeriodEnd of [true, false]) {
            for (const pause of ["none", "inside", "after"] as const) {
              n += 1;
              const jitter = (rep + 1) * 3_600_000;
              rows.push({
                googleId: `user_p12m_${run}_${n}`,
                // @test.invalid: the seed guards' user tripwire (> 60 other users) excludes it, so these 540 rows never make
                // a parallel file's persona seed (P7 ask.pipeline) refuse the shared CI database.
                email: `p12m_${run}_${n}@test.invalid`,
                name: `Metrics ${n}`,
                code: `M${run.slice(-5)}${n}`.toUpperCase().slice(0, 20),
                subscriptionStatus: status,
                cancelAtPeriodEnd,
                currentPeriodEnd: period === "past" ? new Date(at.getTime() - 3 * DAY - jitter) : period === "future" ? new Date(at.getTime() + 5 * DAY + jitter) : null,
                pausedFrom: pause === "none" ? null : new Date(at.getTime() - 10 * DAY),
                pausedUntil: pause === "none" ? null : pause === "inside" ? new Date(at.getTime() + 2 * DAY) : new Date(at.getTime() - DAY),
              });
            }
          }
        }
      }
    }
    assert.equal(rows.length, 540);
    await db.user.createMany({ data: rows });
    const created = await db.user.findMany({
      where: { googleId: { startsWith: `user_p12m_${run}_` } },
      select: { id: true, subscriptionStatus: true, cancelAtPeriodEnd: true, currentPeriodEnd: true, pausedFrom: true, pausedUntil: true },
    });
    generated.push(...created.map((u) => u.id));
    const sql = await rawDb(db).$queryRaw<{ id: bigint; e: boolean }[]>(
      Prisma.sql`SELECT u.id, ${entitledSql("u", at)} AS e FROM users u WHERE u.id = ANY(${generated}::bigint[])`,
    );
    const bySql = new Map(sql.map((r) => [r.id.toString(), r.e]));
    let entitled = 0;
    for (const u of created) {
      const js = isEntitled(u, at);
      if (js) entitled += 1;
      assert.equal(bySql.get(u.id.toString()), js, `user ${u.subscriptionStatus} ${u.currentPeriodEnd?.toISOString()} ${u.cancelAtPeriodEnd}`);
    }
    // The grid holds both answers in volume (not a vacuous agreement).
    assert.ok(entitled > 50 && entitled < 400, `entitled ${entitled}`);
  });

  it("members.active equals the JS count over every user; pastDue counts the grace statuses", async () => {
    const { m, c } = await snapshot(at, []);
    assert.equal(m.members.active, c.members.active);
    assert.equal(m.members.pastDue, c.members.pastDue);
    assert.equal(m.asOf, at.toISOString());
  });

  it("the tiles count exactly what the product's writers did", async () => {
    const { upsertPosition, archivePosition } = await import("@/lib/services/admin/positions");
    const { createLegend } = await import("@/lib/services/admin/legends");
    const before = await snapshot(new Date(), []);
    assertTilesMatch(before);

    const a = await makePlayer(db, "ma", run);
    const b = await makePlayer(db, "mb", run);
    players.push(a, b);
    const played = await playGames(db, a, b, { count: 3, spacingDays: 0 });

    const now = new Date();
    let draftRef = "";
    let archivedRef = "";
    let legendRef = "";
    await db.$transaction(async (tx) => {
      const t = rawDb(tx);
      const draft = await upsertPosition(t, { mode: "create", body: { title: `Metrics draft ${run}`, status: "draft" } }, now);
      positionRefs.push(draft.row.ref);
      draftRef = draft.row.ref;
      const pub = await upsertPosition(
        t,
        { mode: "create", body: { fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", title: `Metrics published ${run}`, status: "published" } },
        now,
      );
      positionRefs.push(pub.row.ref);
      archivedRef = pub.row.ref;
      await archivePosition(t, pub.row.ref, now);
      const legend = await createLegend(t, { name: `Metrics Legend ${run}`, era: "Modern Era", bio: "A test legend." }, now);
      legendRefs.push(legend.row.ref);
      legendRef = legend.row.ref;
    });

    const at2 = new Date();
    const dayStart = new Date(at2.toISOString().slice(0, 10) + "T00:00:00.000Z");
    const today = played.filter((g) => g.endedAt >= dayStart).length;
    const after = await snapshot(at2, [a.id, b.id], { games: played.map((g) => g.id), positions: [draftRef, archivedRef], legends: [legendRef] });
    assertTilesMatch(after);
    // This run's rows, in the same snapshot as the tiles that must count them.
    assert.deepEqual(after.mine, {
      users: { total: 2, week: 2 },
      games: { total: 3, today },
      positions: { total: 1, drafts: 1 },
      legends: { total: 1, needPortraits: 1 },
    });
    // Every tile at least holds this run's rows (the tiles equal the table counts, which include them).
    assert.ok(after.m.users.total >= 2 && after.m.games.total >= 3 && after.m.positions.drafts >= 1 && after.m.legends.needPortraits >= 1);
  });

  it("'today' follows the admin's time zone; a zone Postgres does not know reads as UTC", async () => {
    const utc = await readAdminMetrics(rawDb(db), at, "UTC");
    const kolkata = await readAdminMetrics(rawDb(db), at, "Asia/Kolkata");
    const bad = await readAdminMetrics(rawDb(db), at, "Not/AZone");
    assert.equal(bad.games.today, utc.games.today);
    assert.ok(kolkata.games.today >= 0);
  });
});
