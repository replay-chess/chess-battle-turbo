/**
 * Shared rules of the Phase 8 content backfills (phase-08 plan 6.4; data-model 11.6): catalog-keys.ts (B3),
 * explanations-to-r2.ts (B4), legend-practice-seed.ts (B11), legend-portraits.ts (B12); the lesson build (J7,
 * scripts/lessons/build.ts) and the opening notes (scripts/openings/enrich.ts) use the same guard and audit row.
 *
 *   - a dry run by default (counts, nothing written); `--apply` writes; keyset batches of 500 (./p04-common.ts
 *     `eachBatch`), each script idempotent through its predicate, so a second `--apply` changes 0 rows;
 *   - the database URL comes from the shell only (DIRECT_URL, else DATABASE_URL). No env file is read: apps/web/.env.local
 *     can point at the old production database (interface-check §0.4);
 *   - the host must be in BACKFILL_ALLOWED_HOSTS (comma-separated exact host names). Unset, it defaults to the
 *     loopback hosts, so stage A can only ever reach a local Docker Postgres; stage B sets it for the Neon dev branch;
 *   - one audit_logs row per applied run: category SYSTEM, action `backfill.<name>`, meta = counts only;
 *   - after `--apply`, when `--revalidate-url=<origin or URL>` is given, ONE `POST /api/internal/revalidate` (INT-R,
 *     `x-internal-token` = INTERNAL_API_SECRET from the shell) per 20 tags. Never prints the URL's secrets or the token.
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { SeedGuardError, hostOf } from "@repo/db/seed-guards";
import { audit, type AuditMetaValue } from "../../lib/audit";
import { INTERNAL_TOKEN_HEADER } from "../../lib/auth/internal";
import type { BackfillDb } from "./p04-common";

export { BATCH_SIZE, eachBatch, isEntryPoint, reportFailure, type BackfillDb } from "./p04-common";
export { SeedGuardError } from "@repo/db/seed-guards";

export type P8BackfillName =
  | "catalog_keys"
  | "explanations_to_r2"
  | "legend_practice_seed"
  | "legend_portraits"
  | "lessons_build"
  | "openings_enrich";

/** The stage-A default of BACKFILL_ALLOWED_HOSTS: loopback only. */
export const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "localhost", "::1", "[::1]"];
export const REVALIDATE_PATH = "/api/internal/revalidate";
export const REVALIDATE_MAX_TAGS = 20;

/** BACKFILL_ALLOWED_HOSTS → exact, lower-cased host names; unset or blank → the loopback hosts. */
export function p8AllowedHosts(raw: string | undefined): string[] {
  const listed = (raw ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
  return listed.length > 0 ? listed : [...LOOPBACK_HOSTS];
}

/** The database URL from the shell (DIRECT_URL, else DATABASE_URL); never an env file. */
export function p8DatabaseUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const url = env.DIRECT_URL?.trim() || env.DATABASE_URL?.trim();
  if (!url) throw new SeedGuardError("DATABASE_URL (or DIRECT_URL) is not set in the shell; no env file is read");
  return url;
}

/** Throws unless the URL's host is allowed. Returns the host (the only part of the URL that is ever printed). */
export function assertP8Host(url: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const host = hostOf(url);
  if (!p8AllowedHosts(env.BACKFILL_ALLOWED_HOSTS).includes(host)) {
    throw new SeedGuardError(`refusing: database host ${host} is not in BACKFILL_ALLOWED_HOSTS (default: loopback only)`);
  }
  return host;
}

export interface P8Cli {
  apply: boolean;
  /** `--key=value` options (without the dashes). */
  options: ReadonlyMap<string, string>;
  /** Boolean flags (with the dashes). */
  flags: ReadonlySet<string>;
}

/**
 * `--apply` / `--dry-run` (default) plus the script's own flags (`--engine`) and `--key=value` options
 * (`--revalidate-url=…`, `--store=dir:…`). Unknown arguments throw.
 */
export function parseP8Args(argv: readonly string[], spec: { flags?: readonly string[]; options?: readonly string[] } = {}): P8Cli {
  const flagNames = new Set(["--apply", "--dry-run", ...(spec.flags ?? [])]);
  const optionNames = new Set(["revalidate-url", ...(spec.options ?? [])]);
  const flags = new Set<string>();
  const options = new Map<string, string>();
  for (const a of argv) {
    if (a === "--") continue;
    const m = /^--([a-z-]+)=(.*)$/.exec(a);
    if (m && optionNames.has(m[1]!)) {
      options.set(m[1]!, m[2]!);
      continue;
    }
    if (!flagNames.has(a)) {
      throw new SeedGuardError(`unknown argument ${a} (known: ${[...flagNames, ...[...optionNames].map((o) => `--${o}=…`)].join(", ")})`);
    }
    flags.add(a);
  }
  if (flags.has("--apply") && flags.has("--dry-run")) throw new SeedGuardError("pass either --apply or --dry-run, not both");
  return { apply: flags.has("--apply"), options, flags };
}

/** One audit_logs row for an applied run (meta: counts only). */
export async function recordP8Backfill(db: BackfillDb, name: P8BackfillName, meta: Record<string, AuditMetaValue>): Promise<void> {
  await audit(db, { category: "SYSTEM", action: `backfill.${name}`, actorKind: "SYSTEM", targetType: "backfill", targetId: name, meta });
}

/** Guards, then a Prisma client on the target (the caller disconnects). */
export async function openP8Db(log: (line: string) => void, env: Readonly<Record<string, string | undefined>> = process.env): Promise<{ db: PrismaClient; host: string }> {
  const url = p8DatabaseUrl(env);
  const host = assertP8Host(url, env);
  const { createPrismaClient } = await import("@repo/db");
  const db = createPrismaClient({ datasourceUrl: url });
  log(`target   ${host}`);
  return { db, host };
}

/**
 * The INT-R URL from `--revalidate-url` (an origin or a full URL). The request carries `INTERNAL_API_SECRET` (the
 * internal token INT-R compares, R-08), so it only goes over TLS: `https:` anywhere, plain `http:` only to a loopback
 * host (the local stack). Anything else throws, and the token never leaves the machine in clear text.
 */
export function revalidateEndpoint(raw: string): URL {
  const u = new URL(raw);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK_HOSTS.includes(u.hostname))) {
    throw new Error("revalidate URL must be https (plain http only to localhost)");
  }
  if (u.username || u.password) throw new Error("revalidate URL must not carry credentials");
  if (u.pathname === "/" || u.pathname === "") u.pathname = REVALIDATE_PATH;
  return u;
}

/**
 * POSTs the tags to INT-R in chunks of 20 (`{v: 1, tags}`). Returns one line per request; never throws (a content run
 * that wrote its rows must not fail because the web app is down: the tags can be revalidated by hand).
 */
export async function revalidateTags(
  rawUrl: string | undefined,
  tags: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const unique = [...new Set(tags)];
  if (!rawUrl) return ["no revalidate: --revalidate-url not given"];
  if (unique.length === 0) return ["no revalidate: no tags touched"];
  const token = env.INTERNAL_API_SECRET;
  if (!token) return ["no revalidate: INTERNAL_API_SECRET is not set in the shell"];
  let url: URL;
  try {
    url = revalidateEndpoint(rawUrl);
  } catch (err) {
    return [`no revalidate: --revalidate-url ${err instanceof TypeError ? "does not parse" : (err as Error).message.replace(/^revalidate URL /, "")}`];
  }
  const out: string[] = [];
  for (let i = 0; i < unique.length; i += REVALIDATE_MAX_TAGS) {
    const chunk = unique.slice(i, i + REVALIDATE_MAX_TAGS);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", [INTERNAL_TOKEN_HEADER]: token },
        body: JSON.stringify({ v: 1, tags: chunk }),
        signal: AbortSignal.timeout(10_000),
      });
      out.push(`revalidate → ${url.host}: HTTP ${res.status} (${chunk.length} tag(s))`);
    } catch (err) {
      out.push(`revalidate → ${url.host} failed (${(err as Error).name})`);
    }
  }
  return out;
}

/** Rows changed by an executeRaw, as a number. */
export const n = (v: number | bigint) => Number(v);

/** `count(*)` of a query, as a number. */
export async function countOf(db: BackfillDb, sql: Prisma.Sql): Promise<number> {
  const rows = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*)::bigint AS n FROM (${sql}) q`);
  return Number(rows[0]?.n ?? 0n);
}
