/**
 * GET /api/health?deep=1 reports the applied schema head (phase-13 plan §7.1 R1, §12.2; interface check R4) on a real
 * Postgres, as `replay_app` (TEST_APP_DATABASE_URL), through route() with the test deps:
 *
 *   migrated database   `schema.head` = the newest folder of packages/db/prisma/migrations, `schema.applied` = the
 *                       finished, not rolled back rows of `_prisma_migrations` (read here as the owner); one statement
 *                       (liveness and head in one round trip); the plain call runs none
 *   scratch database    a fresh database with Prisma's `_prisma_migrations` and the real m13b migration file:
 *                       granted → the head skips unfinished and rolled-back rows; EXECUTE revoked → `schema` omitted,
 *                       200; after DROP FUNCTION → `schema` omitted, 200, the warning logged once per process
 *   database down       503 `unavailable` with `details.db.ok = false`
 *
 * The route module binds its Prisma client to DATABASE_URL once, so each scratch state runs in a child process (this
 * file again, with HEALTH_SCHEMA_CHILD=1) pointed at the scratch database. Skipped unless TEST_DATABASE_URL and
 * TEST_APP_DATABASE_URL are set. Loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { RouteHandler } from "@/lib/api/route";

const HERE = fileURLToPath(import.meta.url);
const MIGRATIONS = join(dirname(HERE), "../../../../packages/db/prisma/migrations");
const M13B = join(MIGRATIONS, "20261216100100_m13b_schema_head_fn/migration.sql");

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL;

type Call = { status: number; body: Record<string, unknown>; statements: number; warnings: string[] };

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** The statements of a migration file: `--` comment lines dropped, split on `;` outside dollar quotes. */
function statementsOf(sql: string): string[] {
  const text = sql
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const tag = /^\$[A-Za-z_]*\$/.exec(text.slice(i))?.[0];
    if (tag && (quote === null || quote === tag)) {
      quote = quote === null ? tag : null;
      current += tag;
      i += tag.length - 1;
      continue;
    }
    if (text[i] === ";" && quote === null) {
      if (current.trim()) out.push(current.trim());
      current = "";
      continue;
    }
    current += text[i];
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Two deep calls and a plain one through route() on the current DATABASE_URL (child and parent alike). */
async function calls(): Promise<Call[]> {
  const harness = await import("../helpers/route-harness");
  const { routeStatements } = await import("../helpers/query-counter");
  const { GET } = (await import("@/app/api/health/route")) as unknown as { GET: RouteHandler };
  const out: Call[] = [];
  for (const path of ["/api/health?deep=1", "/api/health?deep=1", "/api/health"]) {
    const t = harness.installTestDeps();
    try {
      const res = await GET(harness.request(path), harness.noParams());
      out.push({
        status: res.status,
        body: await harness.jsonOf(res),
        statements: routeStatements(t.recorded),
        warnings: t.recorded.logs.filter((l) => l.level === "warn").map((l) => l.message),
      });
    } finally {
      t.restore();
    }
  }
  return out;
}

// eslint-disable-next-line turbo/no-undeclared-env-vars -- set only by this file for its own child process, never a build input
if (process.env.HEALTH_SCHEMA_CHILD === "1") {
  // Child: DATABASE_URL is the scratch (or dead) database; prints the calls as one JSON line.
  const result = await calls();
  const { prisma } = await import("@/lib/prisma");
  await prisma.$disconnect();
  process.stdout.write(`HEALTH_SCHEMA_RESULT ${JSON.stringify(result)}\n`);
} else {
  describe("GET /api/health?deep=1 schema head (Postgres, replay_app)", { skip: TEST_URL && APP_URL ? false : "TEST_DATABASE_URL / TEST_APP_DATABASE_URL not set" }, () => {
    let owner!: import("@repo/db").PrismaClient;
    let scratchOwner: import("@repo/db").PrismaClient | null = null;
    const scratch = `health_schema_${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
    const saved = { ...process.env };

    /** Runs this file as a child against `url` and returns its calls. */
    function child(url: string): Call[] {
      const run = spawnSync(process.execPath, ["--import", "tsx", HERE], {
        cwd: join(dirname(HERE), "../.."),
        env: { ...process.env, HEALTH_SCHEMA_CHILD: "1", DATABASE_URL: url, NODE_ENV: "test", NEXT_PUBLIC_APP_ENV: "test" },
        encoding: "utf8",
        timeout: 90_000,
      });
      const line = run.stdout.split("\n").find((l) => l.startsWith("HEALTH_SCHEMA_RESULT "));
      assert.ok(line, `child printed no result (status ${run.status}): ${run.stderr.slice(-2000)}`);
      return JSON.parse(line.slice("HEALTH_SCHEMA_RESULT ".length)) as Call[];
    }

    before(async () => {
      assertLocal(TEST_URL!);
      assertLocal(APP_URL!);
      process.env.DATABASE_URL = APP_URL;
      process.env.NEXT_PUBLIC_APP_ENV = "test";
      const db = await import("@repo/db");
      owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    });

    after(async () => {
      await scratchOwner?.$disconnect();
      await owner.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`).catch(() => undefined);
      await owner.$disconnect();
      const { prisma } = await import("@/lib/prisma");
      await prisma.$disconnect();
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    });

    it("migrated database: head = the newest migration folder, applied = the finished rows, one statement", async () => {
      const folders = readdirSync(MIGRATIONS, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
      const newest = folders.at(-1)!;
      // M13b or a later branch's folder (the billing migrations of 2026-12-23 came after it).
      assert.ok(newest >= "20261216100100_m13b_schema_head_fn", "the newest folder is M13b or later");
      const counted = await owner.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
      const n = counted[0]!.n;
      assert.equal(n, folders.length, "every folder is applied once on this database");

      const [deep, deepAgain, plain] = await calls();
      assert.equal(deep!.status, 200);
      const data = (deep!.body.data ?? deep!.body) as Record<string, unknown>;
      assert.deepEqual(data.schema, { head: newest, applied: n });
      assert.equal((data.db as { ok: boolean }).ok, true);
      assert.equal(deep!.statements, 1, "liveness and the head in one round trip");
      assert.deepEqual(deep!.warnings, []);
      assert.equal(deepAgain!.status, 200);
      assert.equal(plain!.status, 200);
      assert.equal(plain!.statements, 0, "the plain call touches no database");
      const plainData = (plain!.body.data ?? plain!.body) as Record<string, unknown>;
      assert.equal("schema" in plainData, false);
      assert.equal("db" in plainData, false);
    });

    it("replay_app may run schema_head() and still has no privilege on _prisma_migrations", async () => {
      const [row] = await owner.$queryRaw<{ fn: boolean; definer: boolean; tbl: boolean; pub: boolean }[]>`
        SELECT has_function_privilege('replay_app', 'public.schema_head()', 'EXECUTE') AS fn,
               (SELECT prosecdef FROM pg_proc WHERE oid = 'public.schema_head()'::regprocedure) AS definer,
               has_table_privilege('replay_app', 'public._prisma_migrations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                 OR has_any_column_privilege('replay_app', 'public._prisma_migrations', 'SELECT') AS tbl,
               EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                        WHERE p.oid = 'public.schema_head()'::regprocedure AND a.grantee = 0) AS pub`;
      assert.deepEqual(row, { fn: true, definer: true, tbl: false, pub: false });
    });

    describe("scratch database", () => {
      let scratchApp!: string;

      before(async () => {
        await owner.$executeRawUnsafe(`CREATE DATABASE "${scratch}"`);
        const db = await import("@repo/db");
        scratchOwner = new db.PrismaClient({ datasourceUrl: withDatabase(TEST_URL!, scratch) });
        scratchApp = withDatabase(APP_URL!, scratch);
        // Prisma's own bookkeeping table, as `prisma migrate deploy` creates it.
        await scratchOwner.$executeRawUnsafe(`CREATE TABLE "_prisma_migrations" (
          id VARCHAR(36) PRIMARY KEY NOT NULL, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ,
          migration_name VARCHAR(255) NOT NULL, logs TEXT, rolled_back_at TIMESTAMPTZ,
          started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0)`);
        await scratchOwner.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, rolled_back_at, applied_steps_count) VALUES
          ('a1', 'c', now(), '20261111000000_m3_analysis_review', NULL, 1),
          ('a2', 'c', now(), '20261216100000_m13a_jobkind_backup', NULL, 1),
          ('a3', 'c', now(), '20261216100100_m13b_schema_head_fn', NULL, 1),
          ('a4', 'c', NULL,  '20261299000000_unfinished', NULL, 0),
          ('a5', 'c', now(), '20261299000100_rolled_back', now(), 0)`);
        // The real migration file, statement by statement.
        for (const statement of statementsOf(readFileSync(M13B, "utf8"))) await scratchOwner.$executeRawUnsafe(statement);
      });

      it("the m13b file creates a SECURITY DEFINER function that nobody but its owner may run", async () => {
        const [row] = await scratchOwner!.$queryRaw<{ definer: boolean; app: boolean }[]>`
          SELECT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.schema_head()'::regprocedure) AS definer,
                 has_function_privilege('replay_app', 'public.schema_head()', 'EXECUTE') AS app`;
        assert.deepEqual(row, { definer: true, app: false });
      });

      it("granted: the head skips unfinished and rolled-back rows", async () => {
        await scratchOwner!.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION public.schema_head() TO replay_app`);
        const [deep] = child(scratchApp);
        assert.equal(deep!.status, 200);
        const data = (deep!.body.data ?? deep!.body) as Record<string, unknown>;
        assert.deepEqual(data.schema, { head: "20261216100100_m13b_schema_head_fn", applied: 3 });
        assert.deepEqual(deep!.warnings, []);
      });

      it("EXECUTE revoked: 200 with db, schema omitted, logged once", async () => {
        await scratchOwner!.$executeRawUnsafe(`REVOKE EXECUTE ON FUNCTION public.schema_head() FROM replay_app`);
        const [deep, deepAgain] = child(scratchApp);
        for (const c of [deep!, deepAgain!]) {
          assert.equal(c.status, 200);
          const data = (c.body.data ?? c.body) as Record<string, unknown>;
          assert.equal((data.db as { ok: boolean }).ok, true);
          assert.equal("schema" in data, false);
        }
        assert.deepEqual(deep!.warnings, ["health.schema_head_unavailable"]);
        assert.deepEqual(deepAgain!.warnings, [], "logged once per process");
      });

      it("after DROP FUNCTION: 200 with db, schema omitted, logged once", async () => {
        await scratchOwner!.$executeRawUnsafe(`DROP FUNCTION public.schema_head()`);
        const [deep, deepAgain, plain] = child(scratchApp);
        for (const c of [deep!, deepAgain!]) {
          assert.equal(c.status, 200);
          const data = (c.body.data ?? c.body) as Record<string, unknown>;
          assert.equal((data.db as { ok: boolean }).ok, true);
          assert.equal("schema" in data, false);
        }
        assert.deepEqual(deep!.warnings, ["health.schema_head_unavailable"]);
        assert.deepEqual(deepAgain!.warnings, []);
        assert.equal(plain!.status, 200);
        assert.equal(plain!.statements, 0);
      });
    });

    it("database down: 503 unavailable with db.ok = false", () => {
      const dead = new URL(APP_URL!);
      dead.port = "1";
      const [deep, , plain] = child(dead.toString());
      assert.equal(deep!.status, 503);
      const error = deep!.body.error as { code: string; details?: { db?: { ok: boolean } } };
      assert.equal(error.code, "unavailable");
      assert.equal(error.details?.db?.ok, false);
      assert.equal(plain!.status, 200, "the plain call needs no database");
    });
  });
}
