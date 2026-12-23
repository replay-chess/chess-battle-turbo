// verify-counts on two real databases (phase-13 plan §8.5, §12.1 row verify-counts; P13-D2). Needs TEST_DATABASE_URL
// on a LOOPBACK Postgres whose role may create databases (CI's service container, the harness' rc-p13 container);
// skips without it, the repo convention. The test builds the SYNTHETIC old database (synthetic-old-db.ts: the 17
// baseline migrations + generated rows) in a scratch database, and makes each "new" copy from it with
// CREATE DATABASE … TEMPLATE, so both sides hold the same real rows; each case then changes the copy the way a broken
// restore would and checks that exactly the right check fails. Scratch databases are dropped at the end.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { assertDbTargetAllowed } from "./lib/guard";
import { openDb, rows, withDatabase } from "./lib/db-target";
import { buildOldDatabase } from "./synthetic-old-db";
import { verifyCounts, type VerifyOptions } from "./verify-counts";

const BASE = process.env.TEST_DATABASE_URL;
const skip = BASE ? false : "TEST_DATABASE_URL is not set";
if (BASE) assert.equal(assertDbTargetAllowed(BASE, { env: {}, argv: [] }).kind, "loopback", "integration tests run on a loopback database only");

const tag = `${process.pid}_${Date.now() % 100000}`;
const OLD = `p13_d2_vc_old_${tag}`;
const NEW = `p13_d2_vc_new_${tag}`;
const DRILL = `p13_d2_vc_drill_${tag}`;
const reportDir = mkdtempSync(path.join(tmpdir(), "rc-verify-counts-"));
let admin: ReturnType<typeof openDb>;

function url(db: string): string {
  return withDatabase(BASE!, db);
}

async function copyOf(template: string, name: string): Promise<void> {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.$executeRawUnsafe(`CREATE DATABASE ${name} TEMPLATE ${template}`);
}

async function onNew<T>(db: string, fn: (c: ReturnType<typeof openDb>) => Promise<T>): Promise<T> {
  const c = openDb({ url: url(db) });
  try {
    return await fn(c);
  } finally {
    await c.$disconnect();
  }
}

async function run(label: string, over: Partial<VerifyOptions> = {}) {
  return verifyCounts({
    mode: "launch",
    stage: "restored",
    label,
    reportDir,
    variant: "early",
    audit: false,
    env: { OLD_DIRECT_URL: url(OLD), PROD_DIRECT_URL: url(NEW), DRILL_DIRECT_URL: url(DRILL) },
    argv: [],
    log: () => undefined,
    ...over,
  });
}

describe("verify-counts (two real databases)", { skip, timeout: 240_000 }, () => {
  before(async () => {
    admin = openDb({ url: BASE! });
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${OLD} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${OLD}`);
    await buildOldDatabase({ seed: 13, anchor: new Date("2026-12-16T00:00:00Z"), env: { OLD_DIRECT_URL: url(OLD) }, log: () => undefined });
  });

  after(async () => {
    if (admin) {
      for (const d of [NEW, DRILL, OLD]) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`).catch(() => undefined);
      await admin.$disconnect();
    }
    rmSync(reportDir, { recursive: true, force: true });
  });

  it("identical databases pass every check (counts, identity and content digests, sequences, FKs, billing, the opening TSVs)", async () => {
    await copyOf(OLD, NEW);
    const { result } = await run("identical");
    assert.deepEqual(result.failures, []);
    assert.equal(result.ok, true);
    assert.equal(result.tables.users!.old, 104);
    assert.equal(result.tables.games!.new, 378);
    assert.equal(result.tables.openings!.contentOk, true);
    assert.equal(result.openingsTsv!.ok, true);
    assert.equal(result.orphansNoFk["games.chessPositionId"], 2, "the synthetic orphans are counted, not failed");
    assert.ok(!("matchmaking_queue" in result.tables) && !("_prisma_migrations" in result.tables));
  });

  it("one deleted row fails the count and the identity digest of that table only", async () => {
    await copyOf(OLD, NEW);
    await onNew(NEW, (c) => c.$executeRawUnsafe(`DELETE FROM games WHERE id = (SELECT max(id) FROM games WHERE status = 'COMPLETED')`));
    const { result } = await run("deleted-row");
    assert.deepEqual(result.failures.sort(), ["count:games", "identity_digest:games"]);
    assert.equal(result.tables.games!.new, 377);
  });

  it("a changed referenceId fails the identity digest while the counts still match", async () => {
    await copyOf(OLD, NEW);
    await onNew(NEW, (c) => c.$executeRawUnsafe(`UPDATE users SET "referenceId" = 'cchangedreferenceid000000' WHERE id = (SELECT min(id) FROM users WHERE role = 'USER')`));
    const { result } = await run("changed-ref");
    assert.deepEqual(result.failures, ["identity_digest:users"]);
    assert.equal(result.tables.users!.countOk, true);
  });

  it("a sequence behind max(id) fails (the first insert would collide)", async () => {
    await copyOf(OLD, NEW);
    await onNew(NEW, (c) => c.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('users', 'id'), 1, true)`));
    const { result } = await run("sequence-behind");
    assert.deepEqual(result.failures, ["sequence_behind:users_id_seq"]);
    assert.equal(result.sequencesOk, false);
  });

  it("an orphan FK row fails", async () => {
    await copyOf(OLD, NEW);
    await onNew(NEW, (c) =>
      c.$transaction([
        c.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        c.$executeRawUnsafe(`UPDATE tournament_participants SET "userId" = 99999999 WHERE id = (SELECT min(id) FROM tournament_participants)`),
      ]),
    );
    const { result } = await run("orphan");
    assert.deepEqual(result.failures, ["orphans:tournament_participants_userId_fkey"]);
    assert.equal(result.orphans.tournament_participants_userId_fkey, 1);
  });

  it("a billing field difference is listed (count and field) and fails at stage restored; the report holds no row value", async () => {
    await copyOf(OLD, NEW);
    await onNew(NEW, (c) => c.$executeRawUnsafe(`UPDATE users SET "subscriptionStatus" = 'expired' WHERE id = (SELECT min(id) FROM users WHERE "subscriptionStatus" = 'active')`));
    const listed: string[] = [];
    const { result, reportPath } = await run("billing-diff", { log: (s) => listed.push(s) });
    assert.deepEqual(result.failures, ["billing_fields"]);
    assert.deepEqual(result.billingDiffs, { count: 1, fields: { subscriptionStatus: 1 }, failing: true });
    assert.equal(listed.filter((l) => /billing difference: user c[0-9a-z]{24}/.test(l)).length, 1, "the console names the user's referenceId");
    const text = readFileSync(reportPath, "utf8");
    const values = await onNew(OLD, (c) => rows<{ e: string; r: string; g: string; n: string }>(c, `SELECT email AS e, "referenceId" AS r, "googleId" AS g, name AS n FROM users`));
    for (const v of values) for (const x of [v.e, v.r, v.g, v.n]) assert.ok(!text.includes(x), "no user value in the report");
    assert.ok(!/postgres(ql)?:\/\//.test(text) && !text.includes("@"), "no URL or address in the report");
  });

  it("stage upgraded compares the copied rows only and lists rows a backfill added", async () => {
    await copyOf(OLD, NEW);
    await onNew(NEW, (c) =>
      c.$executeRawUnsafe(
        `INSERT INTO legends ("referenceId", name, era, "shortDescription", "updatedAt") VALUES ('caddedlegend0000000000000', 'Added Legend', 'Modern', 'added', now())`,
      ),
    );
    const { result } = await run("upgraded-added", { stage: "upgraded" });
    assert.deepEqual(result.failures, []);
    assert.equal(result.tables.legends!.added, 1);
    assert.equal(result.tables.legends!.new, result.tables.legends!.old);
  });

  it("mode drill compares a restored copy with its source and fails on a missing catalogue row", async () => {
    await copyOf(OLD, NEW);
    await copyOf(NEW, DRILL);
    const okRun = await run("drill-ok", { mode: "drill", stage: null });
    assert.deepEqual(okRun.result.failures, []);
    assert.equal(okRun.result.tables.chess_positions!.digestOk, true);
    assert.equal(okRun.result.tables.chess_positions!.growing, undefined);
    assert.deepEqual(okRun.result.tables.user_stats!.growing, { basis: "rows-up-to-drill-max-id", sourceTotal: okRun.result.tables.user_stats!.old, allowed: Math.ceil(okRun.result.tables.user_stats!.old / 100), rule: "one-sided", sameRows: true });
    await onNew(DRILL, (c) => c.$executeRawUnsafe(`DELETE FROM chess_positions WHERE id = (SELECT max(id) FROM chess_positions)`));
    const bad = await run("drill-bad", { mode: "drill", stage: null });
    assert.deepEqual(bad.result.failures.sort(), ["count:chess_positions", "identity_digest:chess_positions"]);
  });

  it("mode drill: rows the live source gained after the dump and a few it lost (≤ 1 %) are not a failure", async () => {
    await copyOf(OLD, NEW);
    await copyOf(NEW, DRILL);
    const before = await onNew(NEW, async (c) => Number((await rows<{ n: number }>(c, `SELECT count(*)::int AS n FROM games`))[0]!.n));
    // After the "dump": 20 new games (copies of real rows under new ids and refs), and one old game removed.
    await onNew(NEW, async (c) => {
      await c.$executeRawUnsafe(`CREATE TEMP TABLE grow AS SELECT * FROM games ORDER BY id DESC LIMIT 20`);
      await c.$executeRawUnsafe(`UPDATE grow SET id = id + 1000000, "referenceId" = substr(md5("referenceId" || 'grow'), 1, 25)`);
      await c.$executeRawUnsafe(`INSERT INTO games SELECT * FROM grow`);
      await c.$executeRawUnsafe(`DELETE FROM games WHERE id = (SELECT min(id) FROM games)`);
    });
    const r = await run("drill-live-source", { mode: "drill", stage: null });
    assert.deepEqual(r.result.failures, []);
    const g = r.result.tables.games!;
    assert.equal(g.new, before);
    assert.equal(g.old, before - 1);
    assert.equal(g.countOk, true);
    assert.deepEqual(g.growing, { basis: "rows-up-to-drill-max-id", sourceTotal: before + 19, allowed: Math.ceil((before - 1) / 100), rule: "one-sided", sameRows: false });
  });

  it("mode drill: a growing table that lost more than 1 % of its rows fails on its count", async () => {
    await copyOf(OLD, NEW);
    await copyOf(NEW, DRILL);
    await onNew(DRILL, (c) => c.$executeRawUnsafe(`DELETE FROM user_stats WHERE id % 10 = 0`));
    const bad = await run("drill-growing-loss", { mode: "drill", stage: null });
    assert.deepEqual(bad.result.failures, ["count:user_stats"]);
    assert.equal(bad.result.tables.user_stats!.growing!.sameRows, false);
  });

  it("mode drill: the source pruned far more than 1 % after the dump; rolling and keyless tables are listed, never failed", async () => {
    await copyOf(OLD, NEW);
    // Tables of the new schema the old one lacks, shaped as production has them: a rolling one with a text key, and a
    // composite-key one with a creation time (rows from before the dump only).
    await onNew(NEW, async (c) => {
      await c.$executeRawUnsafe(`CREATE TABLE rate_limit_windows (key varchar(120) PRIMARY KEY, count int NOT NULL, "resetAt" timestamp(3) NOT NULL)`);
      await c.$executeRawUnsafe(`INSERT INTO rate_limit_windows SELECT 'k' || g, 1, now() FROM generate_series(1, 1000) g`);
      await c.$executeRawUnsafe(`CREATE TABLE player_reviews ("gameId" bigint, color char(1), "createdAt" timestamp(3) NOT NULL, PRIMARY KEY ("gameId", color))`);
      await c.$executeRawUnsafe(`INSERT INTO player_reviews SELECT g.id, 'w', now() - interval '2 days' FROM games g`);
    });
    await copyOf(NEW, DRILL);
    const dumpedAt = new Date(Date.now() - 60_000).toISOString();
    const counts = await onNew(DRILL, async (c) => {
      const out: Record<string, number> = {};
      for (const t of await rows<{ t: string }>(c, `SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`)) {
        out[t.t] = Number((await rows<{ n: number }>(c, `SELECT count(*)::int AS n FROM "${t.t}"`))[0]!.n);
      }
      return out;
    });
    const statsBefore = counts.user_stats!;
    // After the dump: 20 % of user_stats pruned, 300 windows swept and 250 opened, 10 reviews written after the dump
    // and 30 old ones deleted.
    await onNew(NEW, async (c) => {
      await c.$executeRawUnsafe(`DELETE FROM user_stats WHERE id % 5 = 0`);
      await c.$executeRawUnsafe(`DELETE FROM rate_limit_windows WHERE key IN (SELECT key FROM rate_limit_windows ORDER BY key LIMIT 300)`);
      await c.$executeRawUnsafe(`INSERT INTO rate_limit_windows SELECT 'n' || g, 1, now() FROM generate_series(1, 250) g`);
      await c.$executeRawUnsafe(`DELETE FROM player_reviews WHERE "gameId" IN (SELECT "gameId" FROM player_reviews ORDER BY "gameId" LIMIT 30)`);
      await c.$executeRawUnsafe(`INSERT INTO player_reviews SELECT g.id, 'b', now() FROM games g ORDER BY g.id LIMIT 10`);
    });
    const r = await run("drill-churn", { mode: "drill", stage: null, dumpCounts: counts, dumpedAt });
    assert.deepEqual(r.result.failures, []);
    assert.equal(r.result.dumpedAt, dumpedAt);
    const us = r.result.tables.user_stats!;
    assert.equal(us.new, statsBefore);
    assert.equal(us.dumpRows, statsBefore);
    assert.ok(statsBefore - us.old > us.growing!.allowed, "far more than 1 % pruned on the source");
    assert.equal(us.growing!.rule, "one-sided");
    assert.deepEqual([r.result.tables.rate_limit_windows!.growing!.rule, r.result.tables.rate_limit_windows!.new], ["listed", 1000]);
    const pr = r.result.tables.player_reviews!;
    assert.deepEqual([pr.growing!.basis, pr.growing!.rule], ["created-before-dump", "one-sided"]);
    assert.equal(pr.old, counts.player_reviews! - 30, "the source side counts only rows created before the dump");

    // The same churn without the dump's counts and time: the keyless rolling table is still only listed, the
    // composite-key table falls back to the two-sided ±1 % and fails (its 30 deletions are 8 % of the rows).
    const noDump = await run("drill-churn-nodump", { mode: "drill", stage: null });
    assert.deepEqual(noDump.result.failures, ["count:player_reviews"]);

    // Integrity: a drill table that does not hold exactly the dump's rows fails, whatever the source says.
    const wrong = await run("drill-dump-rows", { mode: "drill", stage: null, dumpCounts: { ...counts, games: counts.games! + 1 }, dumpedAt });
    assert.deepEqual(wrong.result.failures, ["dump_rows:games"]);
    // A table in the dump that the drill copy lacks entirely fails too.
    const lost = await run("drill-dump-lost", { mode: "drill", stage: null, dumpCounts: { ...counts, ghost_table: 5 }, dumpedAt });
    assert.deepEqual(lost.result.failures, ["dump_rows:ghost_table"]);
  });

  it("refuses two URLs naming the same database", async () => {
    await assert.rejects(
      verifyCounts({ mode: "launch", stage: "restored", label: "same", reportDir, audit: false, env: { OLD_DIRECT_URL: url(OLD), PROD_DIRECT_URL: url(OLD) }, argv: [], log: () => undefined }),
      /name the same database/,
    );
  });
});
