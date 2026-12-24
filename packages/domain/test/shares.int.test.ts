/**
 * The shared-position use cases against a real Postgres after `prisma migrate deploy` (phase-09 plan §7.1 SP-1…3,
 * §8.10, §9.2), as the web role (`replay_app`, TEST_APP_DATABASE_URL), so P3's grants on `shares` are exercised. The
 * source game is a real finished game of the perf-archive member (seed/perf-archive.ts: CC0 Lichess games analysed and
 * graded by the worker's code); the other members are fresh `users` rows. Statement counts come from the client's own
 * query log: create = the lock + ONE statement (cap + insert) in one transaction, the public read ONE statement, the
 * revoke ONE statement. Skipped unless TEST_DATABASE_URL is set; local Postgres only.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { createPositionShare, type SqlBatch } from "../src/shares/createPositionShare";
import { ShareError } from "../src/shares/errors";
import { getSharedStart, getSharePublic } from "../src/shares/getSharePublic";
import { revokeShare } from "../src/shares/revokeShare";
import { settledStatements } from "@repo/db/testing/query-log";

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;
const KT = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

// Needs the perf-archive seed (seed/perf-archive.ts --apply). ci.yml writes it after the whole-repo int run, because
// suites that count their own rows go red with it loaded first; that run sets INT_DEFER_SEEDED=1 and the step after the
// seed runs this file by name (ci.yml "Integration tests that need the perf-archive seed").
const DEFERRED = "INT_DEFER_SEEDED=1: runs after the perf-archive seed (ci.yml)";
describe("share use cases (Postgres, replay_app)", { skip: !TEST_URL ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let statements: string[] = [];
  let perf!: { id: bigint; ref: string; name: string };
  let game!: { id: bigint; ref: string; moves: string };
  let other!: { id: bigint; ref: string };
  const codes: string[] = [];

  const db = () => ({
    $queryRaw: <T>(sql: Prisma.Sql) => app.$queryRawUnsafe<T>(sql.text, ...sql.values),
    $executeRaw: (sql: Prisma.Sql) => app.$executeRawUnsafe(sql.text, ...sql.values),
  });
  const batch: SqlBatch = async (list) =>
    (await app.$transaction(list.map((s) => app.$queryRawUnsafe<unknown[]>(s.text, ...s.values)))) as unknown[][];
  const counted = async <T>(fn: () => Promise<T>): Promise<{ result: T; sql: string[] }> => {
    statements = [];
    const result = await fn();
    // Query events trail the call on a busy runner (CI run 51608212906): wait for them before reading the log.
    await settledStatements(() => statements, 1);
    return { result, sql: statements.filter((q) => !/^(BEGIN|COMMIT|ROLLBACK)$/i.test(q.trim())) };
  };

  before(async () => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    owner = new PrismaClient({ datasourceUrl: TEST_URL });
    app = new PrismaClient({ datasourceUrl: APP_URL, log: [{ emit: "event", level: "query" }] });
    (app as unknown as { $on(e: "query", cb: (q: { query: string }) => void): void }).$on("query", (q) => statements.push(q.query));
    const u = await owner.user.findUnique({ where: { email: "perf-archive@replaychess.local" }, select: { id: true, referenceId: true, name: true } });
    assert.ok(u, "the perf-archive seed is loaded");
    perf = { id: u.id, ref: u.referenceId, name: u.name ?? "perf_archive" };
    const g = await owner.$queryRaw<{ id: bigint; ref: string; moves: string }[]>`
      SELECT g.id, g."referenceId" AS ref, g.moves FROM games g
        JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${perf.id}
        JOIN player_reviews pr ON pr."gameId" = g.id
       WHERE g.status = 'COMPLETED' AND g."plyCount" >= 30 AND g."startPly" = 0 ORDER BY g.id DESC LIMIT 1`;
    assert.ok(g[0], "a reviewed game");
    game = g[0];
    const o = await owner.user.create({
      data: { googleId: `g_shint_${run}`, email: `shint-${run}@example.test`, name: `shint_${run}`.slice(0, 40), code: `SHI${run.slice(-6)}`.toUpperCase() },
      select: { id: true, referenceId: true },
    });
    other = { id: o.id, ref: o.referenceId };
  });

  after(async () => {
    await owner.share.deleteMany({ where: { code: { in: codes } } });
    await owner.user.deleteMany({ where: { id: other.id } });
    await owner.$disconnect();
    await app.$disconnect();
  });

  it("creates from a reviewed game: the lock + one statement; the public read is one statement and hides the game", async () => {
    const { result, sql } = await counted(() =>
      createPositionShare(
        { owner: { id: perf.id, displayName: perf.name }, source: { kind: "game", ref: game.ref, ply: 10 }, note: "Find what I missed" },
        { db: db(), transaction: batch },
      ),
    );
    codes.push(result.code);
    assert.equal(result.source, "game");
    assert.equal(result.hasNote, true);
    // 1 source-game read + the advisory lock + the cap/insert statement.
    assert.equal(sql.length, 3, sql.join("\n---\n"));
    assert.match(sql[1]!, /pg_advisory_xact_lock/);
    assert.match(sql[2]!, /WITH cap AS/);

    const read = await counted(() => getSharePublic(db(), result.code));
    assert.equal(read.sql.length, 1);
    assert.equal(read.result.state, "live");
    if (read.result.state !== "live") return;
    assert.equal(read.result.ownerRef, perf.ref);
    assert.equal(read.result.share.title, `From ${perf.name}'s game`);
    assert.equal(read.result.share.subtitle, "Move 6 · White to move");
    assert.ok(!JSON.stringify(read.result.share).includes(game.ref));
  });

  it("a game the viewer did not play is 403; a revoke by someone else is 403 and changes nothing", async () => {
    await assert.rejects(
      createPositionShare({ owner: { id: other.id, displayName: "x" }, source: { kind: "game", ref: game.ref, ply: 2 } }, { db: db(), transaction: batch }),
      (e: unknown) => e instanceof ShareError && e.code === "forbidden",
    );
    const mine = await createPositionShare({ owner: { id: other.id, displayName: "x" }, source: { kind: "fen", fen: KT } }, { db: db(), transaction: batch });
    codes.push(mine.code);
    await assert.rejects(revokeShare(db(), perf.id, mine.code), (e: unknown) => e instanceof ShareError && e.code === "forbidden");
    assert.equal((await getSharePublic(db(), mine.code)).state, "live");
  });

  it("revoke is one statement, idempotent, and the share leaves the public read and the play start", async () => {
    const s = await createPositionShare({ owner: { id: other.id, displayName: "x" }, source: { kind: "fen", fen: KT } }, { db: db(), transaction: batch });
    codes.push(s.code);
    assert.deepEqual(await getSharedStart(db(), s.code), { fen: KT, chessPositionId: null, title: null, subtitle: "White to move" });
    const first = await counted(() => revokeShare(db(), other.id, s.code));
    assert.equal(first.sql.length, 1);
    assert.deepEqual(first.result, { revokedNow: true });
    assert.deepEqual(await revokeShare(db(), other.id, s.code), { revokedNow: false });
    assert.deepEqual(await getSharePublic(db(), s.code), { state: "revoked" });
    assert.equal(await getSharedStart(db(), s.code), null);
    await assert.rejects(revokeShare(db(), other.id, "zzzzzzzz"), (e: unknown) => e instanceof ShareError && e.code === "not_found");
  });

  it("a colliding random code retries with a fresh one", async () => {
    const taken = codes[0]!;
    // Bytes that encode to an existing code, then fresh ones.
    const { SHARE_CODE_ALPHABET } = await import("@repo/contracts/http/share");
    let value = 0;
    for (const ch of taken) value = value * 32 + SHARE_CODE_ALPHABET.indexOf(ch);
    const takenBytes = new Uint8Array(5);
    for (let i = 4; i >= 0; i--) {
      takenBytes[i] = value % 256;
      value = Math.floor(value / 256);
    }
    let calls = 0;
    const random = (n: number) => (calls++ === 0 ? takenBytes : new Uint8Array(randomBytes(n)));
    const s = await createPositionShare({ owner: { id: other.id, displayName: "x" }, source: { kind: "fen", fen: KT } }, { db: db(), transaction: batch, random });
    codes.push(s.code);
    assert.notEqual(s.code, taken);
    assert.equal(calls, 2);
  });
});
