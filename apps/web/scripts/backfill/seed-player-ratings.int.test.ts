/**
 * The P9 rating seed backfill against a real Postgres (phase-09 plan 6.6, 13.2 WP-B acceptance). The linked accounts are
 * imported through the upstream mock (the stack's e2e/mocks/upstream-server.ts, run in-process on 127.0.0.1:4918):
 *   - Chess.com links through the real route `POST /api/accounts/chesscom` (lookup → the mock's profile and stats →
 *     link-service → P4's link transaction), some in the onboarding context (the band suggestion is written too);
 *   - Lichess links through link-service `linkLichess` (the writer the OAuth callback calls) with the account the mock
 *     serves, validated by the product's Lichess schema;
 *   - onboarding levels through the real route `PATCH /api/me/onboarding`;
 *   - and 1,100 members with nothing known (three keyset batches of 500).
 * The link / level `after()` tasks (the `seed_ratings` effect) are NOT run for most of them, so the backfill has the work
 * a pre-P9 database has; for two members they are run, proving that a new link / level writes the seed rows itself.
 *
 * Checks: the dry run writes nothing and its counts equal the apply's inserts per pool; each member's rows are the seed
 * rule over their stored inputs; a second apply writes nothing; one audit row per apply; existing rows are kept.
 * Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres; never Neon).
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { lichessSchemas } from "@repo/chess-import/lichess/types";
import { readSeedInputs } from "@repo/domain/ratings/seedPlayerRatings";
import { seedsFor } from "@repo/game-core/rating/seed";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { createUpstreamServer } from "../../e2e/mocks/upstream-server";
import { installTestDeps, noParams, request } from "../../test/helpers/route-harness";
import { runSeedRatingsBackfill } from "./seed-player-ratings";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const MOCK_PORT = Number(process.env.P9_BACKFILL_MOCK_PORT ?? 4918);
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const PLAIN = 1_100;
const NOW = new Date();
const ENV = {
  ROUTE_VALIDATE_RESPONSES: "1",
  SIGNED_COOKIE_SECRET: "c".repeat(64),
  CHESSCOM_API_BASE: `http://127.0.0.1:${MOCK_PORT}/chesscom`,
  LICHESS_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/lichess`,
  LICHESS_CLIENT_ID: "replay-chess-test",
  ANALYSIS_WORKER_URL: "http://worker.test",
  INTERNAL_API_SECRET: `webwk:${"w".repeat(64)}`,
};

type Member = { id: bigint; googleId: string; email: string };

describe("seed-player-ratings backfill (Postgres, links imported through the upstream mock)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let mock: Server;
  const restores: (() => void)[] = [];
  const members: Record<"cc" | "ccOnb" | "li" | "both" | "level" | "ccLevel" | "seededLink" | "seededLevel", Member[]> = {
    cc: [],
    ccOnb: [],
    li: [],
    both: [],
    level: [],
    ccLevel: [],
    seededLink: [],
    seededLevel: [],
  };
  let auditFrom = 0n;
  let LINK: RouteHandler;
  let ONB: RouteHandler;
  let linkLichess: typeof import("@/lib/accounts/link-service").linkLichess;

  async function user(tag: string): Promise<Member> {
    const n = randomBytes(4).toString("hex");
    const googleId = `user_p9bf_${RUN}_${tag}_${n}`;
    const email = `p9bf-${RUN}-${tag}-${n}@test.invalid`;
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${`c${RUN}${n}${tag}`.slice(0, 25).padEnd(25, "0")}, ${`${RUN}${n}`.slice(-12)}, ${googleId}, ${email},
              ${`bf ${tag}`}, (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, googleId, email };
  }

  /** The member's real viewer: the viewer statement, mapped (paywall off: a member). */
  async function viewerOf(m: Member): Promise<Viewer> {
    const { queryViewerRecord, toViewer } = await import("@/lib/auth/viewer");
    const record = await queryViewerRecord(db, m.googleId);
    assert.ok(record, "viewer row");
    return toViewer(record, { now: NOW, paywallEnabled: false, catalog: {} });
  }

  async function call(h: RouteHandler, m: Member, method: "POST" | "PATCH", path: string, body: unknown, headers: Record<string, string> = {}) {
    const t = installTestDeps({ userId: m.googleId, viewer: await viewerOf(m), env: ENV, clock: Date.now() });
    try {
      const res = await h(request(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), noParams());
      return { res, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  async function runAfter(tasks: (() => unknown)[]) {
    const t = installTestDeps({ env: ENV, clock: Date.now() });
    try {
      for (const task of tasks) await task();
    } finally {
      t.restore();
    }
  }

  async function linkChessCom(m: Member, handle: string, context: "settings" | "onboarding") {
    const out = await call(LINK, m, "POST", "/api/accounts/chesscom", { username: handle, context }, { "idempotency-key": randomUUID() });
    assert.equal(out.res.status, 201, await out.res.clone().text());
    return out.recorded;
  }

  async function linkLi(m: Member, handle: string) {
    const res = await fetch(`http://127.0.0.1:${MOCK_PORT}/lichess/api/user/${handle}`);
    const account = lichessSchemas("lenient").account.parse(await res.json());
    const out = await linkLichess({ viewer: await viewerOf(m), account, ratedCount: 340, countryCode: null, context: "settings", now: NOW });
    assert.equal(out.kind, "linked");
    return out;
  }

  async function pickLevel(m: Member, band: string, initialRating?: number) {
    const out = await call(ONB, m, "PATCH", "/api/me/onboarding", {
      step: "goals",
      ratingBand: band,
      ratingBandSource: initialRating ? "chesscom:rapid" : "self",
      ...(initialRating ? { initialRating } : {}),
    });
    assert.equal(out.res.status, 200, await out.res.clone().text());
    return out.recorded;
  }

  before(async () => {
    assert.ok(LOCAL.has(new URL(url!).hostname), "a local Postgres only");
    Object.assign(process.env, { DATABASE_URL: url, DIRECT_URL: url, ...ENV });
    db = new PrismaClient({ datasourceUrl: url });
    const { server } = createUpstreamServer({ web: "http://127.0.0.1:1" });
    mock = server;
    await new Promise<void>((resolve) => server.listen(MOCK_PORT, "127.0.0.1", resolve));

    const { setImportFlag } = await import("@/lib/accounts/flag");
    const { setRevalidateTag } = await import("@/lib/accounts/effects");
    const { setKickTransport } = await import("@/lib/services/analysis/kick");
    const { setAccountsEventSink } = await import("@/lib/accounts/telemetry");
    restores.push(
      setImportFlag(async () => true),
      setRevalidateTag(() => undefined),
      setKickTransport(async () => new Response(null, { status: 202 })),
      setAccountsEventSink(() => undefined),
    );
    ({ POST: LINK } = (await import("@/app/api/accounts/chesscom/route")) as unknown as { POST: RouteHandler });
    ({ PATCH: ONB } = (await import("@/app/api/me/onboarding/route")) as unknown as { PATCH: RouteHandler });
    ({ linkLichess } = await import("@/lib/accounts/link-service"));
    const a = await db.$queryRaw<{ max: bigint | null }[]>(Prisma.sql`SELECT max(id) AS max FROM audit_logs`);
    auditFrom = a[0]?.max ?? 0n;

    // Members with nothing known: one statement, as a signup that never linked or picked a level looks.
    await db.$executeRaw(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      SELECT left('c' || ${RUN} || lpad(i::text, 6, '0') || 'plain', 25), left(${RUN} || 'p' || i, 20),
             'user_p9bf_' || ${RUN} || '_plain_' || i, 'p9bf-' || ${RUN} || '-plain-' || i || '@test.invalid', 'bf plain',
             (now() AT TIME ZONE 'UTC')
        FROM generate_series(1, ${PLAIN}::int) AS i`);

    for (let i = 0; i < 12; i++) {
      const m = await user(`cc${i}`);
      await linkChessCom(m, `p9bf${RUN}cc${i}`, "settings");
      members.cc.push(m);
    }
    for (let i = 0; i < 6; i++) {
      const m = await user(`cco${i}`);
      await linkChessCom(m, `p9bf${RUN}cco${i}`, "onboarding");
      members.ccOnb.push(m);
    }
    for (let i = 0; i < 6; i++) {
      const m = await user(`li${i}`);
      await linkLi(m, `p9bf${RUN}li${i}`);
      members.li.push(m);
    }
    for (let i = 0; i < 4; i++) {
      const m = await user(`both${i}`);
      await linkLi(m, `p9bf${RUN}lb${i}`);
      await linkChessCom(m, `p9bf${RUN}cb${i}`, "settings");
      members.both.push(m);
    }
    const bands = ["new_to_chess", "under_800", "r800_1200", "r1200_1600", "r1600_2000", "r2000_plus"];
    for (let i = 0; i < 12; i++) {
      const m = await user(`lv${i}`);
      await pickLevel(m, bands[i % bands.length]!, i % 4 === 0 ? 900 + 50 * i : undefined);
      members.level.push(m);
    }
    for (let i = 0; i < 3; i++) {
      const m = await user(`ccl${i}`);
      await pickLevel(m, "r1200_1600");
      await linkChessCom(m, `p9bf${RUN}ccl${i}`, "settings");
      members.ccLevel.push(m);
    }
    // Two members whose link / level after() tasks run: the product seeds them itself (no backfill needed).
    const s1 = await user("slink");
    await runAfter((await linkChessCom(s1, `p9bf${RUN}slink`, "settings")).afterTasks);
    members.seededLink.push(s1);
    const s2 = await user("slevel");
    await runAfter((await pickLevel(s2, "r1600_2000")).afterTasks);
    members.seededLevel.push(s2);
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    await new Promise<void>((resolve) => (mock ? mock.close(() => resolve()) : resolve()));
    if (!db) return;
    const like = `p9bf-${RUN}-%`;
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "userId" IN (SELECT id FROM users WHERE email LIKE ${like})`);
    await db.$executeRaw(Prisma.sql`DELETE FROM idempotency_keys WHERE "userId" IN (SELECT id FROM users WHERE email LIKE ${like})`);
    await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "actorUserId" IN (SELECT id FROM users WHERE email LIKE ${like})`);
    await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE id > ${auditFrom} AND action = 'backfill.seed_player_ratings'`);
    await db.$executeRaw(Prisma.sql`DELETE FROM chess_com_profiles WHERE "userId" IN (SELECT id FROM users WHERE email LIKE ${like})`);
    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE email LIKE ${like}`);
    await db.$disconnect();
  });

  const all = () => Object.values(members).flat();
  // Every run and count is limited to this file's members (the 1,100 plain ones included): CI's `pnpm -r test:int` runs
  // other suites on the same database at the same time, and members they create in between would change the counts.
  let scope: bigint[] = [];
  const ourRatings = () =>
    db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM player_ratings WHERE "userId" = ANY(${scope.map(String)}::bigint[])`);
  let firstApply: Awaited<ReturnType<typeof runSeedRatingsBackfill>> | null = null;
  const rowsOf = (ids: bigint[]) =>
    db.$queryRaw<{ userId: bigint; pool: string; rating: number; rd: number; games: number; seededFrom: string | null; seedRating: number | null; seedRd: number | null }[]>(Prisma.sql`
      SELECT "userId", pool::text AS pool, rating, rd, games, "seededFrom", "seedRating", "seedRd"
        FROM player_ratings WHERE "userId" = ANY(${ids}::bigint[]) ORDER BY "userId", pool`);

  it("a link and a level pick seed the member themselves (the after() effect); the rest have no row yet", async () => {
    const link = members.seededLink[0]!.id;
    const level = members.seededLevel[0]!.id;
    const seeded = (await rowsOf([link, level])).map((r) => [r.userId === link ? "link" : "level", r.pool, r.seededFrom, r.games]);
    const order = (r: unknown[]) => `${r[0]}:${["BULLET", "BLITZ", "RAPID"].indexOf(r[1] as string)}`;
    seeded.sort((a, b) => order(a).localeCompare(order(b)));
    assert.deepEqual(seeded, [
      ["level", "BULLET", "self", 0],
      ["level", "BLITZ", "self", 0],
      ["level", "RAPID", "self", 0],
      ["link", "BULLET", "chesscom", 0],
      ["link", "BLITZ", "chesscom", 0],
      ["link", "RAPID", "chesscom", 0],
    ]);
    const others = all().filter((m) => !members.seededLink.includes(m) && !members.seededLevel.includes(m));
    assert.deepEqual(await rowsOf(others.map((m) => m.id)), [], "links and levels without their after() tasks wrote no rating row");
  });

  it("dry run: no write; its counts equal the apply's inserts per pool; each member gets the seed rule's rows", async () => {
    scope = (await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE email LIKE ${`p9bf-${RUN}-%`} ORDER BY id`)).map((r) => r.id);
    assert.equal(scope.length, PLAIN + all().length, "the scope is exactly this file's members");
    const before = await ourRatings();
    const dry = await runSeedRatingsBackfill(db, { apply: false, scope });
    const afterDry = await ourRatings();
    assert.equal(afterDry[0]!.n, before[0]!.n, "the dry run wrote nothing");
    assert.ok(dry.batches >= 3, `keyset batches of 500 (${dry.batches})`);
    assert.equal(dry.users, PLAIN + all().length);
    assert.ok(dry.unknown >= PLAIN, "members with nothing known get no row");

    const apply = await runSeedRatingsBackfill(db, { apply: true, scope });
    assert.deepEqual(apply.planned, dry.planned, "the apply planned what the dry run counted");
    assert.deepEqual(apply.inserted, dry.planned, "the inserts equal the dry run's counts, per pool");
    assert.deepEqual(apply.plannedBySource, dry.plannedBySource);
    assert.ok(apply.plannedBySource.chesscom > 0, "Chess.com links seed from Chess.com");
    assert.ok(apply.plannedBySource.lichess > 0, "Lichess-only links seed from Lichess");
    assert.ok(apply.plannedBySource.self >= 3 * members.level.length, "a level seeds every pool");
    assert.ok(apply.kept >= 6, "the self-seeded members' rows are kept");
    firstApply = apply;

    const afterApply = await ourRatings();
    const insertedTotal = apply.inserted.BULLET + apply.inserted.BLITZ + apply.inserted.RAPID;
    assert.equal(afterApply[0]!.n - before[0]!.n, insertedTotal);

    // Each of our members: exactly the seed rule over their stored inputs (anchors = values, games 0).
    for (const m of all()) {
      const inputs = await readSeedInputs(db, m.id);
      const expected = seedsFor(inputs!).map((s) => [s.pool, s.rating, s.rd, s.seededFrom, 0, s.rating, s.rd]);
      const got = (await rowsOf([m.id])).map((r) => [r.pool, r.rating, r.rd, r.seededFrom, r.games, r.seedRating, r.seedRd]);
      const order = ["BULLET", "BLITZ", "RAPID"];
      expected.sort((a, b) => order.indexOf(a[0] as string) - order.indexOf(b[0] as string));
      got.sort((a, b) => order.indexOf(a[0] as string) - order.indexOf(b[0] as string));
      assert.deepEqual(got, expected, `member ${m.email}`);
    }
    const v = Object.fromEntries(apply.verification.map((r) => [r.pool, r.n]));
    for (const pool of ["BULLET", "BLITZ", "RAPID"]) assert.ok((v[pool] ?? 0) >= apply.inserted[pool as "BLITZ"], `verification ${pool}`);

    const audits = await db.$queryRaw<{ meta: Record<string, number> }[]>(Prisma.sql`
      SELECT meta FROM audit_logs WHERE id > ${auditFrom} AND action = 'backfill.seed_player_ratings'`);
    assert.equal(audits.length, 1, "one audit row per apply");
    assert.equal(audits[0]!.meta.inserted, insertedTotal);
  });

  it("a second apply writes nothing (idempotent) and keeps every row", async () => {
    const again = await runSeedRatingsBackfill(db, { apply: true, scope });
    assert.deepEqual(again.planned, { BULLET: 0, BLITZ: 0, RAPID: 0 });
    assert.deepEqual(again.inserted, { BULLET: 0, BLITZ: 0, RAPID: 0 });
    const inserted = firstApply!.inserted.BULLET + firstApply!.inserted.BLITZ + firstApply!.inserted.RAPID;
    assert.equal(again.kept, firstApply!.kept + inserted, "every row written by the first apply is kept, nothing else changed");
  });
});
