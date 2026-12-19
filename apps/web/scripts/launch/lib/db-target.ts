/**
 * Launch database targets (phase-13 plan §6.4, §8.5, §11.4; P13-D2). Every launch data tool (synthetic-old-db,
 * verify-counts, backfill-all, system-users, reconcile-billing, posthog-alias, audit-note, pg-tools) opens its
 * databases through this module, so the host rules live in one place:
 *
 *   - the URL comes from a NAMED environment variable (OLD_DIRECT_URL, PROD_DIRECT_URL, DRILL_DIRECT_URL,
 *     TRANSIT_DIRECT_URL); it is never printed, logged or written to a report (describeDbTarget gives "host:port/db");
 *   - `assertDbTargetAllowed` (lib/guard.ts, P13-D1) runs before any connection: loopback, or a host listed exactly in
 *     LAUNCH_ALLOWED_HOSTS / BACKFILL_ALLOWED_HOSTS, and a `*.neon.tech` host also needs `--i-am-in-the-window`;
 *   - `loopbackOnly` targets (the synthetic old database, the local transit copy) refuse every non-loopback host even
 *     when it is listed: synthetic rows must never reach a real database.
 *
 * Queries are raw SQL through a Prisma client (`$queryRawUnsafe` / `$executeRawUnsafe`): the old database has the
 * 17-migration schema, not the client's, and raw statements work on any schema. Parameters are always bound, never
 * spliced; identifiers go through `ident()`.
 */
import { PrismaClient } from "@repo/db";
import { assertDbTargetAllowed, assertDistinctDatabases, describeDbTarget, LaunchGuardError, type AllowList, type GuardResult } from "./guard";

export type DbRole = "old" | "new" | "drill" | "transit";

/** The environment variable that holds each role's direct (non-pooled) URL. */
export const DB_URL_ENV: Readonly<Record<DbRole, string>> = {
  old: "OLD_DIRECT_URL",
  new: "PROD_DIRECT_URL",
  drill: "DRILL_DIRECT_URL",
  transit: "TRANSIT_DIRECT_URL",
};

export interface DbTarget {
  role: DbRole;
  /** The env name the URL came from (for messages). */
  envName: string;
  /** The URL itself: pass it to a client or child process, never print it. */
  url: string;
  guard: GuardResult;
  /** "host:port/db" (no credentials). */
  label: string;
}

export interface ResolveOptions {
  env?: Record<string, string | undefined>;
  argv?: readonly string[];
  /** Reads this env name instead of the role's default (e.g. `--old-env OTHER_URL`). */
  envName?: string;
  /** Refuse any non-loopback host, even a listed one (synthetic data, local transit). */
  loopbackOnly?: boolean;
  /** Which allow-lists may admit a non-loopback host (default both; the backfills: BACKFILL_ALLOWED_HOSTS only). */
  lists?: readonly AllowList[];
}

/** Resolves and guards one target. Throws LaunchGuardError (host and reason only) when it is missing or refused. */
export function resolveTarget(role: DbRole, opts: ResolveOptions = {}): DbTarget {
  const env = opts.env ?? process.env;
  const envName = opts.envName ?? DB_URL_ENV[role];
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(envName)) throw new LaunchGuardError(`refusing: ${JSON.stringify(envName)} is not an env name`);
  const url = env[envName]?.trim();
  if (!url) throw new LaunchGuardError(`refusing: ${envName} is not set (the ${role} database URL)`);
  const guard = assertDbTargetAllowed(url, { env, argv: opts.argv ?? process.argv, label: envName, lists: opts.lists });
  if (opts.loopbackOnly && guard.kind !== "loopback") {
    throw new LaunchGuardError(`refusing: ${envName} host ${guard.host} is not loopback (this tool writes synthetic or transit data, loopback only)`);
  }
  return { role, envName, url, guard, label: describeDbTarget(url, envName) };
}

/** Two targets of one comparison or copy must be different databases. */
export function assertDistinct(a: DbTarget, b: DbTarget): void {
  assertDistinctDatabases(a.url, b.url, [a.envName, b.envName]);
}

/** A Prisma client on the target (the caller disconnects). One connection is enough for every launch tool. */
export function openDb(target: Pick<DbTarget, "url">): PrismaClient {
  const u = new URL(target.url);
  if (!u.searchParams.has("connection_limit")) u.searchParams.set("connection_limit", "2");
  return new PrismaClient({ datasourceUrl: u.toString() });
}

/** The same server, another database (scratch databases of the tests and the local rehearsal). */
export function withDatabase(url: string, db: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(db)) throw new LaunchGuardError(`refusing: bad database name ${JSON.stringify(db)}`);
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** The database name of a URL. */
export function databaseOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || "postgres";
}

/** A double-quoted SQL identifier. */
export function ident(name: string): string {
  if (name.length === 0 || name.length > 63 || name.includes("\0")) throw new RangeError(`bad identifier ${JSON.stringify(name)}`);
  return `"${name.replace(/"/g, '""')}"`;
}

/** Replaces anything that looks like a Postgres URL (error messages of child processes). */
export function redactUrls(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "<database url>");
}

type RawDb = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

/** Rows of one parameterised statement. */
export async function rows<T>(db: RawDb, sql: string, ...params: unknown[]): Promise<T[]> {
  return db.$queryRawUnsafe<T[]>(sql, ...params);
}

/** One integer (`SELECT … AS n`). */
export async function scalarInt(db: RawDb, sql: string, ...params: unknown[]): Promise<number> {
  const r = await db.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...params);
  const v = r[0] ? Object.values(r[0])[0] : null;
  return v === null || v === undefined ? 0 : Number(v);
}

/** Public base tables of a database (no views, no partitions' children), sorted. */
export async function publicTables(db: RawDb): Promise<string[]> {
  const r = await rows<{ t: string }>(
    db,
    `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1`,
  );
  return r.map((x) => x.t);
}

/** Columns of one public table in ordinal order. */
export async function tableColumns(db: RawDb, table: string): Promise<{ name: string; type: string }[]> {
  return rows<{ name: string; type: string }>(
    db,
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    table,
  );
}

/** Applied migration names (finished, not rolled back), or null without a `_prisma_migrations` table. */
export async function appliedMigrations(db: RawDb): Promise<string[] | null> {
  const has = await scalarInt(db, `SELECT count(*)::int FROM pg_class WHERE relname = '_prisma_migrations' AND relkind = 'r'`);
  if (has === 0) return null;
  const r = await rows<{ m: string }>(
    db,
    `SELECT migration_name AS m FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
  );
  return r.map((x) => x.m);
}
