/**
 * Old vs new verification of the launch data copy (phase-13 plan §6.4 "Verify", §8.3 steps 6 and 10, §8.5; P13-D2).
 *
 *   pnpm --filter web exec tsx scripts/launch/verify-counts.ts --stage restored [--label restored-<ts>]
 *   pnpm --filter web exec tsx scripts/launch/verify-counts.ts --stage upgraded [--label upgraded-<ts>] [--no-audit]
 *   pnpm --filter web exec tsx scripts/launch/verify-counts.ts --mode drill --label restore-drill-<date>
 *        [--source-env PROD_DIRECT_URL] [--drill-env DRILL_DIRECT_URL]
 *   options: --old-env NAME (default OLD_DIRECT_URL), --new-env NAME (default PROD_DIRECT_URL), --report-dir <dir>
 *            (default launch/reports), --variant full|early|launch-a (default launch/variant.json), --json,
 *            --source-label / --target-label (names written to the report, e.g. the project id and branch name)
 *
 * The OLD database is only read (one connection, `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`, checked).
 * The new one is read, and on a passing `upgraded` run gets one `audit_logs` row `launch.data_migrated` (counts only;
 * `--no-audit` skips it). Both hosts go through the launch guard (lib/db-target.ts) and must be different databases.
 *
 * Checks (plan §8.5) for every old table except `_prisma_migrations` and `matchmaking_queue`:
 *   1 counts            old = new (`upgraded`: the rows with id ≤ the old max id; rows a backfill added are listed)
 *   2 identity digest   md5(string_agg("referenceId" (else the key), ',' ORDER BY key)) equal
 *   3 content digest    catalogue tables (openings, legends, chess_positions), the columns both schemas have; and the
 *                       openings equal the TSVs in apps/web/public/openings (eco, name, pgn)  [`restored` only]
 *   4 sequences         every sequence's last_value ≥ max of its column (new)
 *   5 foreign keys      zero orphans for every FK of the new schema; `games."chessPositionId"` orphans counted (no FK)
 *   6 billing fields    (subscriptionStatus, currentPeriodEnd, cancelAtPeriodEnd, plan) equal for every user with a
 *                       subscriptionId [`restored`; at `upgraded` listed only: reconcile changes them on purpose]. The
 *                       old site's provider customer column is not compared: it maps to nothing (the billing provider
 *                       changed and has no customers to migrate; the new schema keeps it as a retired, unread column)
 *   7 `upgraded` extras the backfills of the selected variant hold: game_players = completed games × member sides with
 *                       a known colour; CHESSCOM links + invalid handles = chess_com_profiles; every non-system user
 *                       has a username; no tournament without a slug (full)
 * `--mode drill` compares a restored backup with its source: every table of the source, sequences and FK orphans on the
 * drill copy (plan §7.6 restore drill). Two questions, kept apart (verify-1 correctness F1):
 *   a. Integrity: did the restore bring back every row of the dump? With `--dump-counts <file>` (restore-drill.sh writes
 *      it from `pg_restore --data-only` of the same archive) every table's drill count must EQUAL the dump's row count
 *      (`dump_rows:<table>`). This is exact and independent of what the live source did since the dump.
 *   b. Completeness against the live source, which keeps running (and pruning) after the nightly dump:
 *      - catalogue tables (openings, legends, chess_positions) match exactly (count + identity digest);
 *      - every other table is compared ONE-SIDED on the rows that already existed at the dump: the drill may hold rows
 *        the source deleted since (jobs' 14-day prune at the BACKUP minute, notifications, shares, snapshots …) but may
 *        not miss more than ±1 % (rounded up) of them. "Existed at the dump" is, in order: a single integer `id` ≤ the
 *        drill copy's max id; a creation timestamp (createdAt / receivedAt / changedAt) ≤ `--dumped-at`; a day column
 *        (day / weekStart) more than 7 days before the dump's date;
 *      - ROLLING_TABLES (rate-limit windows and buckets, idempotency keys, webhook receipts, per-day counters) are swept
 *        or refilled continuously by design: counted and listed, never a failure;
 *      - a table with none of these keys is compared two-sided within ±1 % without `--dump-counts`, and only listed
 *        with it (its integrity is then proven by (a)).
 *      The identity digest of a growing table is recorded (`sameRows`) but does not fail the drill.
 *
 * Report `launch/reports/<label>.json`: counts, booleans, table and check names, timings; never a row value (the
 * console lists the referenceIds of billing differences, the report only their count). Exit 0 pass, 1 fail, 2 usage.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAudit } from "@repo/db/audit";
import { CHESSCOM_USERNAME_RE } from "@repo/contracts/http/p04-plain";
import { LaunchGuardError } from "./lib/guard";
import { loadVariant, REPO_ROOT, type VariantId, VARIANT_IDS } from "./lib/variant";
import { assertDistinct, ident, openDb, publicTables, redactUrls, resolveTarget, rows, scalarInt, tableColumns, type DbTarget } from "./lib/db-target";
import { DEFAULT_REPORT_DIR, fmtMs, isoNow, writeReport } from "./lib/report";

type Db = ReturnType<typeof openDb>;

export const SKIPPED_TABLES = ["_prisma_migrations", "matchmaking_queue"] as const;
export const CATALOGUE_TABLES = ["openings", "legends", "chess_positions"] as const;
/** `--mode drill`: allowed relative count difference of a growing (non-catalogue) table (plan §7.6: ±1 %). */
export const DRILL_GROWING_TOLERANCE = 0.01;
/**
 * `--mode drill`: tables swept, pruned or refilled continuously by design (web cron 04:00: rate limits, webhook receipts;
 * request-scoped idempotency keys; per-day spend and budget counters). Their count against a live source hours after
 * the dump says nothing about the backup: listed, never a failure.
 */
export const ROLLING_TABLES = [
  "rate_limit_windows",
  "rate_limit_buckets",
  "idempotency_keys",
  "webhook_events",
  "coach_spend_days",
  "coach_usage_days",
  "coach_review_text_days",
  "email_budget_days",
] as const;
/** Creation-time columns, in order of preference, for the "existed at the dump" basis. */
const CREATED_COLUMNS = ["createdAt", "receivedAt", "changedAt"] as const;
/** Day columns: rows of days more than DAY_MARGIN days before the dump's date existed at the dump. */
const DAY_COLUMNS = ["day", "weekStart"] as const;
const DAY_MARGIN = 7;
export const BILLING_FIELDS = ["subscriptionStatus", "currentPeriodEnd", "cancelAtPeriodEnd", "plan"] as const;
const OPENING_FILES = ["a.tsv", "b.tsv", "c.tsv", "d.tsv", "e.tsv"];

export type Stage = "restored" | "upgraded";
export type Mode = "launch" | "drill";

export interface TableResult {
  old: number;
  new: number;
  /** `upgraded`: rows beyond the old max id (backfill inserts). */
  added?: number;
  countOk: boolean;
  digestOk: boolean | null;
  contentOk?: boolean;
  /** `--mode drill`, non-catalogue table: how `old` (the source) was counted and the difference allowed. */
  growing?: {
    basis: DrillBasis["kind"];
    /** The source's whole count (rows inserted after the dump included). */
    sourceTotal: number;
    allowed: number;
    /** one-sided: only rows the drill misses count; two-sided: any difference; listed: never a failure. */
    rule: "one-sided" | "two-sided" | "listed";
    /** The identity digests are equal (informational for a growing table). */
    sameRows: boolean | null;
  };
  /** `--mode drill --dump-counts`: the archive's row count of this table (must equal `new`). */
  dumpRows?: number | null;
}

/** How the source side of a drill comparison is counted (see the header, b). */
export type DrillBasis =
  | { kind: "rows-up-to-drill-max-id" }
  | { kind: "created-before-dump"; column: string; withTimeZone: boolean }
  | { kind: "days-before-dump"; column: string }
  | { kind: "rolling" }
  | { kind: "all-rows" };

/** The drill basis of one non-catalogue table from its key and columns (pure; `dumpedAt` = null when unknown). */
export function drillBasis(
  table: string,
  pk: readonly string[],
  columns: readonly { name: string; type: string }[],
  dumpedAt: string | null,
): DrillBasis {
  if ((ROLLING_TABLES as readonly string[]).includes(table)) return { kind: "rolling" };
  const type = (c: string) => columns.find((x) => x.name === c)?.type ?? "";
  if (pk.length === 1 && pk[0] === "id" && INTEGER_TYPES.has(type("id"))) return { kind: "rows-up-to-drill-max-id" };
  if (dumpedAt) {
    for (const c of CREATED_COLUMNS) {
      const t = type(c);
      if (t.startsWith("timestamp")) return { kind: "created-before-dump", column: c, withTimeZone: t.includes("with time zone") };
    }
    for (const c of DAY_COLUMNS) if (type(c) === "date") return { kind: "days-before-dump", column: c };
  }
  return { kind: "all-rows" };
}

/** The WHERE clause of the source side for a time basis (literals from a validated ISO instant only). */
export function basisWhere(basis: DrillBasis, dumpedAt: string | null): string {
  if (!dumpedAt) return "";
  const at = new Date(dumpedAt);
  if (Number.isNaN(at.getTime())) throw new LaunchGuardError("--dumped-at must be an ISO instant");
  if (basis.kind === "created-before-dump") {
    const lit = basis.withTimeZone ? `'${at.toISOString()}'::timestamptz` : `'${at.toISOString().replace("T", " ").replace("Z", "")}'::timestamp`;
    return ` WHERE ${ident(basis.column)} <= ${lit}`;
  }
  if (basis.kind === "days-before-dump") {
    const day = new Date(at.getTime() - DAY_MARGIN * 86_400_000).toISOString().slice(0, 10);
    return ` WHERE ${ident(basis.column)} < '${day}'::date`;
  }
  return "";
}

const INTEGER_TYPES = new Set(["integer", "bigint", "smallint"]);

/** Rows a growing table may differ by in a drill: ±1 % of the source side, rounded up (0 for an empty table). */
export function drillAllowance(sourceRows: number, tolerance: number = DRILL_GROWING_TOLERANCE): number {
  return Math.ceil(Math.max(0, sourceRows) * tolerance);
}


export interface VerifyResult {
  label: string;
  at: string;
  stage: Stage | null;
  mode: Mode;
  variant: VariantId | null;
  /** `--mode drill`: the archive's time (null when unknown or not a drill). */
  dumpedAt: string | null;
  sourceProject: string;
  targetBranch: string;
  tables: Record<string, TableResult>;
  sequencesOk: boolean;
  sequencesBehind: string[];
  orphans: Record<string, number>;
  orphansNoFk: Record<string, number>;
  billingDiffs: { count: number; fields: Record<string, number>; failing: boolean };
  openingsTsv: { expected: number; missing: number; extra: number; ok: boolean } | null;
  extras: Record<string, { ok: boolean; expected: number; actual: number }>;
  failures: string[];
  ok: boolean;
  durationMs: number;
}

// ── keys and digests ─────────────────────────────────────────────────────────────────────────────────────────────

/** Primary-key columns of a table (ordinal order), or [] without one. */
export async function primaryKey(db: Db, table: string): Promise<string[]> {
  const r = await rows<{ a: string }>(
    db,
    `SELECT a.attname AS a FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE n.nspname = 'public' AND c.relname = $1 AND i.indisprimary ORDER BY k.ord`,
    table,
  );
  return r.map((x) => x.a);
}

/** SQL fragments for one table's identity: the digest key, the order and an optional "copied rows" filter. */
export function identitySql(table: string, cols: readonly string[], pk: readonly string[], maxOldId: number | null): { count: string; digest: string | null } {
  const where = maxOldId !== null && pk.length === 1 && pk[0] === "id" ? ` WHERE "id" <= ${Math.trunc(maxOldId)}` : "";
  if (pk.length === 0) return { count: `SELECT count(*)::int AS n FROM ${ident(table)}${where}`, digest: null };
  const order = pk.map((c) => `t.${ident(c)}`).join(", ");
  const key = cols.includes("referenceId") ? `t."referenceId"::text` : pk.length === 1 ? `t.${ident(pk[0]!)}::text` : `row(${pk.map((c) => `t.${ident(c)}`).join(", ")})::text`;
  return {
    count: `SELECT count(*)::int AS n FROM ${ident(table)} t${where}`,
    digest: `SELECT coalesce(md5(string_agg(${key}, ',' ORDER BY ${order})), 'empty') AS d FROM ${ident(table)} t${where.replace('"id"', 't."id"')}`,
  };
}

/** Content digest over the given columns (both schemas have them), in key order. */
export function contentSql(table: string, cols: readonly string[], pk: readonly string[]): string {
  const row = `row(${cols.map((c) => `t.${ident(c)}`).join(", ")})::text`;
  return `SELECT coalesce(md5(string_agg(md5(${row}), ',' ORDER BY ${pk.map((c) => `t.${ident(c)}`).join(", ")})), 'empty') AS d FROM ${ident(table)} t`;
}

async function one(db: Db, sql: string): Promise<string> {
  const r = await rows<Record<string, unknown>>(db, sql);
  return String(Object.values(r[0] ?? {})[0] ?? "");
}

// ── sequences, foreign keys ──────────────────────────────────────────────────────────────────────────────────────

/** Sequences owned by a column whose last value is below the column's max (the first insert would collide). */
export async function sequencesBehind(db: Db): Promise<string[]> {
  const owned = await rows<{ seq: string; tbl: string; col: string; last: string | null }>(
    db,
    `SELECT s.relname AS seq, t.relname AS tbl, a.attname AS col, ps.last_value::text AS last
       FROM pg_class s JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
       JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
       JOIN pg_namespace n ON n.oid = s.relnamespace
       JOIN pg_sequences ps ON ps.schemaname = n.nspname AND ps.sequencename = s.relname
      WHERE s.relkind = 'S' AND n.nspname = 'public' ORDER BY 1`,
  );
  const behind: string[] = [];
  for (const o of owned) {
    const max = await one(db, `SELECT coalesce(max(${ident(o.col)})::text, '0') FROM ${ident(o.tbl)}`);
    const last = o.last === null ? 0n : BigInt(o.last);
    if (BigInt(max) > last) behind.push(o.seq);
  }
  return behind;
}

/** Orphans per FK constraint of the schema (child rows whose non-null key has no parent row). */
export async function foreignKeyOrphans(db: Db): Promise<Record<string, number>> {
  const fks = await rows<{ name: string; child: string; parent: string; ccols: string[]; pcols: string[] }>(
    db,
    `SELECT c.conname AS name, ch.relname AS child, pa.relname AS parent,
            array(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o) AS ccols,
            array(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o) AS pcols
       FROM pg_constraint c JOIN pg_class ch ON ch.oid = c.conrelid JOIN pg_class pa ON pa.oid = c.confrelid
       JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE c.contype = 'f' AND n.nspname = 'public' ORDER BY 1`,
  );
  const out: Record<string, number> = {};
  for (const fk of fks) {
    const on = fk.ccols.map((c, i) => `p.${ident(fk.pcols[i]!)} = c.${ident(c)}`).join(" AND ");
    const notNull = fk.ccols.map((c) => `c.${ident(c)} IS NOT NULL`).join(" AND ");
    out[fk.name] = await scalarInt(db, `SELECT count(*)::int FROM ${ident(fk.child)} c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${ident(fk.parent)} p WHERE ${on})`);
  }
  return out;
}

/** Plan §8.5 (5): games."chessPositionId" had no FK before M2 (DM B0); counted, not failing. */
export async function chessPositionOrphans(db: Db): Promise<number> {
  const has = await scalarInt(db, `SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'games' AND column_name = 'chessPositionId'`);
  if (!has) return 0;
  const hasFk = await scalarInt(
    db,
    `SELECT count(*)::int FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
      WHERE c.contype = 'f' AND t.relname = 'games' AND a.attname = 'chessPositionId'`,
  );
  if (hasFk) return 0; // covered by foreignKeyOrphans
  return scalarInt(db, `SELECT count(*)::int FROM games g WHERE g."chessPositionId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chess_positions p WHERE p.id = g."chessPositionId")`);
}

// ── billing, openings TSV, upgraded extras ───────────────────────────────────────────────────────────────────────

type BillingRow = { id: string; ref: string } & Record<(typeof BILLING_FIELDS)[number], string | null>;

async function billingRows(db: Db): Promise<Map<string, BillingRow>> {
  const sel = BILLING_FIELDS.map((f) => `${ident(f)}::text AS ${ident(f)}`).join(", ");
  const r = await rows<BillingRow>(db, `SELECT id::text AS id, "referenceId" AS ref, ${sel} FROM users WHERE "subscriptionId" IS NOT NULL ORDER BY id`);
  return new Map(r.map((x) => [x.id, x]));
}

/** Pure: per-field differences of the billing tuple (old users with a subscription; a missing new row counts as all fields). */
export function billingDiff(oldRows: Map<string, BillingRow>, newRows: Map<string, BillingRow>): { refs: string[]; fields: Record<string, number> } {
  const fields: Record<string, number> = {};
  const refs: string[] = [];
  for (const [id, o] of oldRows) {
    const n = newRows.get(id);
    let differs = false;
    for (const f of BILLING_FIELDS) {
      if (!n || n[f] !== o[f]) {
        fields[f] = (fields[f] ?? 0) + 1;
        differs = true;
      }
    }
    if (differs) refs.push(o.ref);
  }
  return { refs, fields };
}

/** The opening catalogue of the TSVs as `eco\tname\tpgn` keys. */
export function tsvOpeningKeys(dir: string = path.join(REPO_ROOT, "apps/web/public/openings")): Set<string> {
  const keys = new Set<string>();
  for (const f of OPENING_FILES) {
    const lines = readFileSync(path.join(dir, f), "utf8").trim().split("\n");
    for (let i = 1; i < lines.length; i++) {
      const p = lines[i]!.trim().split("\t");
      if (p.length >= 3) keys.add(`${p[0]!.trim()}\t${p[1]!.trim()}\t${p[2]!.trim()}`);
    }
  }
  return keys;
}

async function openingsAgainstTsv(db: Db): Promise<NonNullable<VerifyResult["openingsTsv"]>> {
  const tsv = tsvOpeningKeys();
  const r = await rows<{ k: string }>(db, `SELECT eco || E'\\t' || name || E'\\t' || pgn AS k FROM openings`);
  const inDb = new Set(r.map((x) => x.k));
  let missing = 0;
  for (const k of tsv) if (!inDb.has(k)) missing++;
  let extra = 0;
  for (const k of inDb) if (!tsv.has(k)) extra++;
  return { expected: tsv.size, missing, extra, ok: missing === 0 && extra === 0 && r.length === tsv.size };
}

async function hasColumn(db: Db, table: string, column: string): Promise<boolean> {
  return (await scalarInt(db, `SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, table, column)) > 0;
}

/** Plan §8.5 (7), per the selected variant's backfills. */
export async function upgradedExtras(db: Db, backfills: readonly string[]): Promise<VerifyResult["extras"]> {
  const out: VerifyResult["extras"] = {};
  if (backfills.includes("play-columns") && (await hasColumn(db, "games", "mode"))) {
    const [c] = await rows<{ expected: number; actual: number; nulls: number }>(
      db,
      `SELECT (SELECT (count("whitePlayerId") + count("blackPlayerId"))::int FROM games
                WHERE status = 'COMPLETED' AND mode IS NOT NULL AND NOT (COALESCE(meta, '{}'::jsonb) ? 'colorUnknown')) AS expected,
              (SELECT count(*)::int FROM game_players p JOIN games g ON g.id = p."gameId" WHERE g.status = 'COMPLETED') AS actual,
              (SELECT count(*)::int FROM games WHERE mode IS NULL) AS nulls`,
    );
    out.game_players_per_member_side = { ok: c!.expected === c!.actual, expected: c!.expected, actual: c!.actual };
    out.games_mode_null = { ok: c!.nulls === 0, expected: 0, actual: c!.nulls };
  }
  if (backfills.includes("linked-accounts") && (await hasColumn(db, "linked_accounts", "provider"))) {
    const profiles = await rows<{ h: string; linked: boolean }>(
      db,
      `SELECT p."chessComHandle" AS h, EXISTS (SELECT 1 FROM linked_accounts la WHERE la."userId" = p."userId" AND la.provider = 'CHESSCOM') AS linked FROM chess_com_profiles p`,
    );
    const invalid = profiles.filter((p) => !CHESSCOM_USERNAME_RE.test(p.h.trim())).length;
    const links = await scalarInt(db, `SELECT count(*)::int FROM linked_accounts WHERE provider = 'CHESSCOM'`);
    const unlinkedValid = profiles.filter((p) => !p.linked && CHESSCOM_USERNAME_RE.test(p.h.trim())).length;
    out.chesscom_links_plus_invalid_eq_profiles = { ok: links + invalid === profiles.length && unlinkedValid === 0, expected: profiles.length, actual: links + invalid };
  }
  if (backfills.includes("account-backfills") && (await hasColumn(db, "users", "usernameKey"))) {
    const missing = await scalarInt(db, `SELECT count(*)::int FROM users WHERE "usernameKey" IS NULL AND "googleId" NOT LIKE 'system:%'`);
    out.non_system_users_have_username = { ok: missing === 0, expected: 0, actual: missing };
  }
  if (backfills.includes("tournaments") && (await hasColumn(db, "tournaments", "slug"))) {
    const n = await scalarInt(db, `SELECT count(*)::int FROM tournaments WHERE slug IS NULL`);
    out.tournaments_without_slug = { ok: n === 0, expected: 0, actual: n };
  }
  return out;
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Read-only session on a single connection; refuses to continue unless Postgres confirms it. */
async function openReadOnly(target: DbTarget): Promise<Db> {
  const u = new URL(target.url);
  u.searchParams.set("connection_limit", "1");
  const db = openDb({ url: u.toString() });
  await db.$executeRawUnsafe(`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`);
  const ro = await one(db, `SHOW default_transaction_read_only`);
  if (ro !== "on") {
    await db.$disconnect();
    throw new LaunchGuardError("refusing: the old database session is not read-only");
  }
  return db;
}

export interface VerifyOptions {
  mode: Mode;
  stage: Stage | null;
  label: string;
  oldEnv?: string;
  newEnv?: string;
  variant?: VariantId;
  reportDir?: string;
  audit?: boolean;
  sourceLabel?: string;
  targetLabel?: string;
  /** `--mode drill`: the archive's row count per table (`--dump-counts <file>`, JSON `{ table: rows }`). */
  dumpCounts?: Record<string, number> | null;
  /** `--mode drill`: when the archive was taken (`--dumped-at <ISO>`; restore-drill.sh reads it from the TOC). */
  dumpedAt?: string | null;
  env?: Record<string, string | undefined>;
  argv?: readonly string[];
  log?: (s: string) => void;
}

export async function verifyCounts(opts: VerifyOptions): Promise<{ result: VerifyResult; reportPath: string }> {
  const t0 = Date.now();
  const log = opts.log ?? ((s: string) => console.log(s));
  const drill = opts.mode === "drill";
  const dumpCounts = drill ? (opts.dumpCounts ?? null) : null;
  const dumpedAt = drill ? (opts.dumpedAt ?? null) : null;
  if (dumpedAt) basisWhere({ kind: "created-before-dump", column: "x", withTimeZone: true }, dumpedAt); // validates
  const oldT = resolveTarget(drill ? "new" : "old", { env: opts.env, argv: opts.argv, envName: opts.oldEnv });
  const newT = resolveTarget(drill ? "drill" : "new", { env: opts.env, argv: opts.argv, envName: opts.newEnv });
  assertDistinct(oldT, newT);
  const variant = drill ? null : await loadVariant(opts.variant ? { variant: opts.variant } : {});
  log(`${drill ? "source" : "old"}      ${oldT.label} (${oldT.guard.kind}, read-only)`);
  log(`${drill ? "drill " : "new"}       ${newT.label} (${newT.guard.kind})`);
  if (variant) log(`variant  ${variant.id}  stage ${opts.stage}`);
  const oldDb = await openReadOnly(oldT);
  const newDb = drill ? await openReadOnly(newT) : openDb(newT);
  const failures: string[] = [];
  const tables: Record<string, TableResult> = {};
  try {
    const oldTables = (await publicTables(oldDb)).filter((t) => !(SKIPPED_TABLES as readonly string[]).includes(t));
    const newTables = new Set(await publicTables(newDb));
    for (const t of oldTables) {
      if (!newTables.has(t)) {
        failures.push(`table_missing:${t}`);
        tables[t] = { old: await scalarInt(oldDb, `SELECT count(*)::int FROM ${ident(t)}`), new: 0, countOk: false, digestOk: false };
        continue;
      }
      const oldColTypes = await tableColumns(oldDb, t);
      const oldCols = oldColTypes.map((c) => c.name);
      const newCols = new Set((await tableColumns(newDb, t)).map((c) => c.name));
      const pk = await primaryKey(oldDb, t);
      const dumpRows = drill && dumpCounts ? (dumpCounts[t] ?? null) : undefined;
      if (drill && !(CATALOGUE_TABLES as readonly string[]).includes(t)) {
        let basis = drillBasis(t, pk, oldColTypes, dumpedAt);
        // An empty drill table has no max id: compare with all of the source's rows (a restore that lost a whole table
        // must not pass as "nothing up to id 0").
        const maxText = basis.kind === "rows-up-to-drill-max-id" ? await one(newDb, `SELECT max(id)::text FROM ${ident(t)}`) : "";
        const drillMax = maxText !== "" ? Number(maxText) : null;
        if (basis.kind === "rows-up-to-drill-max-id" && drillMax === null) basis = { kind: "all-rows" };
        const srcQ = identitySql(t, oldCols, pk, drillMax);
        const drillQ = identitySql(t, oldCols.filter((c) => newCols.has(c)), pk, null);
        const where = basisWhere(basis, dumpedAt);
        const srcN = await scalarInt(oldDb, where ? `SELECT count(*)::int AS n FROM ${ident(t)}${where}` : srcQ.count);
        const drillN = await scalarInt(newDb, drillQ.count);
        const allowed = drillAllowance(srcN);
        const sameRows = srcQ.digest && drillQ.digest ? (await one(oldDb, srcQ.digest)) === (await one(newDb, drillQ.digest)) : null;
        const sourceTotal = basis.kind === "all-rows" || basis.kind === "rolling" ? srcN : await scalarInt(oldDb, `SELECT count(*)::int FROM ${ident(t)}`);
        // The drill may hold rows the source deleted since the dump; only rows it misses count (one-sided).
        const rule: NonNullable<TableResult["growing"]>["rule"] =
          basis.kind === "rolling" || (basis.kind === "all-rows" && dumpCounts) ? "listed" : basis.kind === "all-rows" ? "two-sided" : "one-sided";
        const countOk = rule === "listed" ? true : rule === "two-sided" ? Math.abs(srcN - drillN) <= allowed : srcN - drillN <= allowed;
        const res: TableResult = { old: srcN, new: drillN, countOk, digestOk: null, growing: { basis: basis.kind, sourceTotal, allowed, rule, sameRows } };
        if (dumpRows !== undefined) res.dumpRows = dumpRows;
        if (!res.countOk) failures.push(`count:${t}`);
        if (dumpRows !== undefined && dumpRows !== drillN) failures.push(`dump_rows:${t}`);
        tables[t] = res;
        continue;
      }
      const upgraded = opts.stage === "upgraded";
      const maxOld = upgraded && pk.length === 1 && pk[0] === "id" ? Number(await one(oldDb, `SELECT coalesce(max(id), 0)::text FROM ${ident(t)}`)) : null;
      const oldQ = identitySql(t, oldCols, pk, null);
      const newQ = identitySql(t, oldCols.filter((c) => newCols.has(c)), pk, maxOld);
      const oldN = await scalarInt(oldDb, oldQ.count);
      const newN = await scalarInt(newDb, newQ.count);
      const res: TableResult = { old: oldN, new: newN, countOk: oldN === newN, digestOk: null };
      if (maxOld !== null) res.added = (await scalarInt(newDb, `SELECT count(*)::int FROM ${ident(t)}`)) - newN;
      if (oldQ.digest && newQ.digest) res.digestOk = (await one(oldDb, oldQ.digest)) === (await one(newDb, newQ.digest));
      if (!drill && opts.stage === "restored" && (CATALOGUE_TABLES as readonly string[]).includes(t) && pk.length > 0) {
        const both = oldCols.filter((c) => newCols.has(c));
        res.contentOk = (await one(oldDb, contentSql(t, both, pk))) === (await one(newDb, contentSql(t, both, pk)));
        if (!res.contentOk) failures.push(`content_digest:${t}`);
      }
      if (dumpRows !== undefined) {
        res.dumpRows = dumpRows;
        if (dumpRows !== newN) failures.push(`dump_rows:${t}`);
      }
      if (!res.countOk) failures.push(`count:${t}`);
      if (res.digestOk === false) failures.push(`identity_digest:${t}`);
      tables[t] = res;
    }
    // A table the archive holds that the source no longer has (or that the loop skipped) still has to be restored whole.
    if (drill && dumpCounts) {
      for (const [t, n] of Object.entries(dumpCounts)) {
        if (t in tables || (SKIPPED_TABLES as readonly string[]).includes(t)) continue;
        const restored = newTables.has(t) ? await scalarInt(newDb, `SELECT count(*)::int FROM ${ident(t)}`) : 0;
        if (restored !== n) failures.push(`dump_rows:${t}`);
      }
    }

    const behind = await sequencesBehind(newDb);
    for (const s of behind) failures.push(`sequence_behind:${s}`);
    const orphans = await foreignKeyOrphans(newDb);
    for (const [k, v] of Object.entries(orphans)) if (v > 0) failures.push(`orphans:${k}`);
    const orphansNoFk: Record<string, number> = drill ? {} : { "games.chessPositionId": await chessPositionOrphans(newDb) };

    let billing: VerifyResult["billingDiffs"] = { count: 0, fields: {}, failing: false };
    if (!drill && (await hasColumn(oldDb, "users", "subscriptionId"))) {
      const d = billingDiff(await billingRows(oldDb), await billingRows(newDb));
      billing = { count: d.refs.length, fields: d.fields, failing: opts.stage === "restored" && d.refs.length > 0 };
      if (billing.failing) failures.push("billing_fields");
      for (const ref of d.refs) log(`  billing difference: user ${ref}`);
    }

    let openingsTsv: VerifyResult["openingsTsv"] = null;
    if (!drill && opts.stage === "restored" && newTables.has("openings")) {
      openingsTsv = await openingsAgainstTsv(newDb);
      if (!openingsTsv.ok) failures.push("openings_tsv");
    }

    const extras = !drill && opts.stage === "upgraded" && variant ? await upgradedExtras(newDb, variant.backfills) : {};
    for (const [k, v] of Object.entries(extras)) if (!v.ok) failures.push(`upgraded:${k}`);

    const result: VerifyResult = {
      label: opts.label,
      at: isoNow(),
      stage: opts.stage,
      mode: opts.mode,
      variant: variant?.id ?? null,
      dumpedAt,
      sourceProject: opts.sourceLabel ?? oldT.label,
      targetBranch: opts.targetLabel ?? newT.label,
      tables,
      sequencesOk: behind.length === 0,
      sequencesBehind: behind,
      orphans,
      orphansNoFk,
      billingDiffs: billing,
      openingsTsv,
      extras,
      failures,
      ok: failures.length === 0,
      durationMs: Date.now() - t0,
    };
    const reportPath = writeReport(opts.label, result as unknown as Record<string, unknown>, opts.reportDir ?? DEFAULT_REPORT_DIR);

    if (result.ok && !drill && opts.stage === "upgraded" && opts.audit !== false) {
      const c = (t: string) => tables[t]?.new ?? 0;
      await writeAudit(newDb, {
        category: "SYSTEM",
        action: "launch.data_migrated",
        actorKind: "SYSTEM",
        targetType: "launch",
        targetId: opts.label.slice(0, 64),
        meta: { users: c("users"), games: c("games"), openings: c("openings"), legends: c("legends"), tournaments: c("tournaments"), tables: Object.keys(tables).length, variant: variant?.id ?? null },
      }, { strict: true });
      log("audit    launch.data_migrated written");
    }

    for (const [t, r] of Object.entries(tables)) {
      const mark = r.countOk && r.digestOk !== false && r.contentOk !== false && (r.dumpRows === undefined || r.dumpRows === r.new) ? "ok " : "ERR";
      const growing = r.growing
        ? `  growing ${r.growing.rule === "listed" ? "listed" : `${r.growing.rule} ±${r.growing.allowed}`} (${r.growing.basis}; source now ${r.growing.sourceTotal}; rows ${r.growing.sameRows === null ? "n/a" : r.growing.sameRows ? "same" : "changed"})`
        : "";
      const dumpNote = r.dumpRows === undefined ? "" : `  dump ${r.dumpRows ?? "absent"}${r.dumpRows === r.new ? "" : " DIFF"}`;
      log(`  ${mark} ${t.padEnd(26)} ${drill ? "source" : "old"} ${String(r.old).padStart(6)}  ${drill ? "drill" : "new"} ${String(r.new).padStart(6)}${r.added ? `  +${r.added} added` : ""}  digest ${r.digestOk === null ? "n/a" : r.digestOk ? "ok" : "DIFF"}${r.contentOk === undefined ? "" : `  content ${r.contentOk ? "ok" : "DIFF"}`}${growing}${dumpNote}`);
    }
    log(`  sequences ${behind.length === 0 ? "ok" : `BEHIND ${behind.join(", ")}`}; FK orphans ${Object.values(orphans).reduce((a, b) => a + b, 0)}; games.chessPositionId orphans (no FK) ${orphansNoFk["games.chessPositionId"] ?? 0}`);
    if (openingsTsv) log(`  openings vs TSV: ${openingsTsv.ok ? "ok" : "DIFF"} (${openingsTsv.expected} expected, ${openingsTsv.missing} missing, ${openingsTsv.extra} extra)`);
    if (!drill) log(`  billing differences ${billing.count}${billing.count && !billing.failing ? " (listed only at this stage)" : ""}`);
    for (const [k, v] of Object.entries(extras)) log(`  ${v.ok ? "ok " : "ERR"} ${k}: expected ${v.expected}, actual ${v.actual}`);
    log(`${result.ok ? "PASS" : "FAIL"}  ${failures.length} failure(s)${failures.length ? `: ${failures.join(", ")}` : ""}  (${fmtMs(result.durationMs)}; report ${path.relative(REPO_ROOT, reportPath)})`);
    return { result, reportPath };
  } finally {
    await oldDb.$disconnect();
    await newDb.$disconnect();
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function parseArgs(argv: readonly string[]): VerifyOptions & { json: boolean } {
  const o: VerifyOptions & { json: boolean } = { mode: "launch", stage: null, label: "", json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new LaunchGuardError(`${a} needs a value`);
      return v;
    };
    if (a === "--stage") {
      const s = val();
      if (s !== "restored" && s !== "upgraded") throw new LaunchGuardError("--stage must be restored or upgraded");
      o.stage = s;
    } else if (a === "--mode") {
      const m = val();
      if (m !== "drill" && m !== "launch") throw new LaunchGuardError("--mode must be drill or launch");
      o.mode = m;
    } else if (a === "--label") o.label = val();
    else if (a === "--old-env" || a === "--source-env") o.oldEnv = val();
    else if (a === "--new-env" || a === "--drill-env") o.newEnv = val();
    else if (a === "--report-dir") o.reportDir = path.resolve(val());
    else if (a === "--variant") {
      const v = val();
      if (!(VARIANT_IDS as readonly string[]).includes(v)) throw new LaunchGuardError(`--variant must be one of ${VARIANT_IDS.join(", ")}`);
      o.variant = v as VariantId;
    } else if (a === "--no-audit") o.audit = false;
    else if (a === "--json") o.json = true;
    else if (a === "--source-label") o.sourceLabel = val();
    else if (a === "--target-label") o.targetLabel = val();
    else if (a === "--dump-counts") {
      const file = val();
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        throw new LaunchGuardError("--dump-counts must name a readable JSON file");
      }
      if (!parsed || typeof parsed !== "object" || Object.values(parsed).some((n) => !Number.isInteger(n) || (n as number) < 0)) {
        throw new LaunchGuardError("--dump-counts must hold { table: rows } with whole row counts");
      }
      o.dumpCounts = parsed as Record<string, number>;
    } else if (a === "--dumped-at") {
      const v = val();
      if (Number.isNaN(Date.parse(v)) || !/^\d{4}-\d{2}-\d{2}T/.test(v)) throw new LaunchGuardError("--dumped-at must be an ISO instant");
      o.dumpedAt = new Date(v).toISOString();
    }
    else if (a === "--i-am-in-the-window") continue;
    else throw new LaunchGuardError(`unknown argument ${a}`);
  }
  if (o.mode === "launch" && !o.stage) throw new LaunchGuardError("--stage restored|upgraded is required (or --mode drill)");
  if (o.mode === "drill") o.stage = null;
  if (!o.label) o.label = `${o.mode === "drill" ? "restore-drill" : o.stage}-${isoNow().replace(/[:]/g, "").replace(/Z$/, "z").toLowerCase()}`;
  return o;
}

async function main(argv: readonly string[]): Promise<number> {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`verify-counts: ${(e as Error).message}`);
    return 2;
  }
  const { result } = await verifyCounts({ ...opts, log: opts.json ? () => undefined : (s) => console.log(s) });
  if (opts.json) console.log(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`verify-counts failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError ? 2 : 1);
    },
  );
}
