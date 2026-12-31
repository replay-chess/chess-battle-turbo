/**
 * The preferences use cases against a real Postgres after `prisma migrate deploy` (phase-09 plan §6.2 UserSettings,
 * §7.1 ME-3a/b, §7.5 "Prefs PATCH"). Members: the perf-archive member written by `seed/perf-archive.ts` (400 graded CC0
 * games; db-setup.sh loads it) and fresh `users` rows. The use cases run as the web role (replay_app,
 * TEST_APP_DATABASE_URL), so `scripts/roles/replay_app.p9.sql` is exercised; the owner connection only sets up rows a
 * later phase would write (another section, derived columns). Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient, createPrismaClient } from "@repo/db";
import { PERF_USER } from "@repo/db/seed/perf-archive";
import { PreferencesV1 } from "@repo/contracts/http/preferences";
import { getPreferences, getPrefsVersion } from "../src/prefs/getPreferences";
import { patchPreferences } from "../src/prefs/patchPreferences";
import { settledStatements } from "@repo/db/testing/query-log";

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;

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
describe("prefs use cases (Postgres)", { skip: !TEST_URL ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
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

  async function member(label: string): Promise<bigint> {
    n++;
    const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${`c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(21, "0")}, ${`p9pf-${run}-${n}`}, ${`g-p9pf-${run}-${n}`},
              ${`p9pf-${label}-${run}-${n}@test.invalid`}, ${`${label}_${n}`.slice(0, 40)}, (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return rows[0]!.id;
  }

  async function stored(userId: bigint) {
    const rows = await owner.$queryRaw<{ prefs: Record<string, unknown>; version: number; reminder: number | null; quietStart: number | null; optIns: string[] }[]>(Prisma.sql`
      SELECT prefs, "prefsVersion" AS version, "reminderUtcMinute" AS reminder, "quietStartUtcMinute" AS "quietStart", "emailOptIns" AS "optIns"
        FROM user_settings WHERE "userId" = ${userId}`);
    return rows[0];
  }

  it("the perf-archive member without a row: defaults, version 0, one statement; the probe says 0", async () => {
    const perf = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE email = ${PERF_USER.email}`);
    assert.ok(perf[0], "db-setup loads the perf-archive member");
    await owner.$executeRaw(Prisma.sql`DELETE FROM user_settings WHERE "userId" = ${perf[0]!.id}`);
    statements = [];
    const d = await getPreferences(app, perf[0]!.id);
    // Query events trail the call on a busy runner (CI run 51608212906): wait for them (@repo/db/testing/query-log).
    assert.equal((await settledStatements(() => statements, 1)).length, 1);
    assert.deepEqual(d.prefs.play, {});
    assert.equal(d.version, 0);
    assert.equal(d.updatedAt, null);
    assert.equal(await getPrefsVersion(app, perf[0]!.id), 0);

    statements = [];
    const first = await patchPreferences(app, perf[0]!.id, { play: { botStrength: 1600, tc: "5+3", lastTab: "bot" } });
    assert.equal((await settledStatements(() => statements, 1)).length, 1, "the upsert is one statement");
    assert.equal(first.changed, true);
    assert.equal(first.data.version, 1);
    assert.deepEqual(first.data.prefs.play, { botStrength: 1600, tc: "5+3", lastTab: "bot" });
    assert.ok(first.data.updatedAt && Math.abs(Date.parse(first.data.updatedAt) - Date.now()) < 60_000, "updatedAt is UTC now");
    assert.deepEqual((await stored(perf[0]!.id))!.prefs, { v: 1, play: { botStrength: 1600, tc: "5+3", lastTab: "bot" } });
  });

  it("deep merge per leaf, version + 1 each write, null resets a leaf, an empty patch writes nothing", async () => {
    const u = await member("merge");
    await patchPreferences(app, u, { play: { botStrength: 800, tc: "3+2" } });
    const second = await patchPreferences(app, u, { play: { botStrength: 1200, colorBot: "black" } });
    assert.equal(second.data.version, 2);
    assert.deepEqual(second.data.prefs.play, { botStrength: 1200, tc: "3+2", colorBot: "black" });
    const third = await patchPreferences(app, u, { play: { tc: null } });
    assert.equal(third.data.version, 3);
    assert.deepEqual(third.data.prefs.play, { botStrength: 1200, colorBot: "black" });
    statements = [];
    const empty = await patchPreferences(app, u, { play: {} });
    assert.equal((await settledStatements(() => statements, 1)).length, 1);
    assert.match(statements[0]!, /^SELECT/, "an empty patch is a read");
    assert.equal(empty.changed, false);
    assert.equal(empty.data.version, 3);
    assert.equal(await getPrefsVersion(app, u), 3);
  });

  it("concurrent writes from two devices on different leaves both land; the version counts every write", async () => {
    const u = await member("race");
    await patchPreferences(app, u, { play: { lastTab: "online" } });
    const writes = [
      { play: { botStrength: 1600 as const } },
      { play: { tc: "10+0" as const } },
      { play: { colorBot: "white" as const } },
      { play: { friendRated: false } },
      { play: { onlinePosition: "start" as const } },
      { play: { colorOnline: "black" as const } },
      { play: { friendStart: "legend" as const } },
      { play: { lastTab: "friend" as const } },
    ];
    const results = await Promise.all(writes.map((w) => patchPreferences(app, u, w)));
    assert.deepEqual(results.map((r) => r.data.version).sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9]);
    const d = await getPreferences(app, u);
    assert.equal(d.version, 9);
    assert.deepEqual(d.prefs.play, {
      lastTab: "friend",
      botStrength: 1600,
      tc: "10+0",
      colorBot: "white",
      friendRated: false,
      onlinePosition: "start",
      colorOnline: "black",
      friendStart: "legend",
    });
  });

  it("another phase's sections, unknown keys and the derived columns survive a P9 write", async () => {
    const u = await member("keep");
    await owner.$executeRaw(Prisma.sql`
      INSERT INTO user_settings ("userId", prefs, "prefsVersion", "reminderUtcMinute", "quietStartUtcMinute", "emailOptIns", "updatedAt")
      VALUES (${u}, ${JSON.stringify({ v: 1, board: { theme: "walnut" }, training: { weakness: { months: 6 } }, play: { tc: "3+0", fromTheFuture: "x" } })}::jsonb,
              4, 810, 1110, ARRAY['WEEKLY_PROGRESS'], (now() AT TIME ZONE 'UTC'))`);
    const out = await patchPreferences(app, u, { play: { botStrength: 2000 } });
    assert.equal(out.data.version, 5);
    assert.deepEqual(out.data.prefs.play, { tc: "3+0", botStrength: 2000 });
    // P10 (phase-10 §7.2) typed the board section: the stored leaf is kept, every other board leaf reads its default.
    assert.deepEqual(out.data.prefs.board, { ...PreferencesV1.parse({}).board, theme: "walnut" });
    const row = (await stored(u))!;
    assert.deepEqual(row.prefs, { v: 1, board: { theme: "walnut" }, training: { weakness: { months: 6 } }, play: { tc: "3+0", fromTheFuture: "x", botStrength: 2000 } });
    assert.equal(row.reminder, 810);
    assert.equal(row.quietStart, 1110);
    assert.deepEqual(row.optIns, ["WEEKLY_PROGRESS"]);
  });

  it("a stored leaf this release does not accept reads as its default; a write repairs nothing it was not asked to", async () => {
    const u = await member("odd");
    await owner.$executeRaw(Prisma.sql`
      INSERT INTO user_settings ("userId", prefs, "prefsVersion", "updatedAt")
      VALUES (${u}, ${JSON.stringify({ play: { botStrength: 1000, colorBot: "random" } })}::jsonb, 2, (now() AT TIME ZONE 'UTC'))`);
    const d = await getPreferences(app, u);
    assert.deepEqual(d.prefs.play, { colorBot: "random" });
    assert.equal(d.prefs.v, 1);
    const out = await patchPreferences(app, u, { play: { botStrength: 400 } });
    assert.deepEqual(out.data.prefs.play, { botStrength: 400, colorBot: "random" });
    assert.equal((await stored(u))!.prefs.v, 1, "v added to a document without one");
  });
});
