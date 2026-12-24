/**
 * Local launch rehearsal driver (phase-13 plan §8.9 R#0, §8.3 window steps 2-12 and 16-19, §8.10 rollback ladder R0 and
 * R4, §7.6 restore drill, §12.4; P13-K). Stage A only: every database is a LOOPBACK database (the throwaway Docker
 * Postgres), the old database holds SYNTHETIC rows (`synthetic-old-db.ts`), and the outside parties are local fakes
 * (the upstream mock for the payment provider and Chess.com, the PostHog sink, the S3 fake for R2). It never runs
 * against Neon, production or any live system: a non-loopback URL is refused before anything starts.
 *
 * It drives the REAL launch tools as child processes, with the exact commands of the runbook, and times every step:
 *
 *   tsx scripts/launch/rehearse-local.ts run --label rehearsal-local-1 --work <dir outside the repo> \
 *        --upstream http://127.0.0.1:6910 --posthog http://127.0.0.1:6911 [--age-identity <file>] \
 *        [--worker-start <exe> --worker-stop <exe> [--worker-start-stockfish <exe> --stockfish-games 5]] \
 *        [--socket-ready http://127.0.0.1:5902/ready] [--web-base http://127.0.0.1:5900 [--web-start <exe>]] [--report-dir launch/reports]
 *   tsx scripts/launch/rehearse-local.ts restore-drill  --label restore-drill-local  --work <dir> --identity <age key file> \
 *        --backup-mirror <dir> --worker-start <exe> [--report-dir launch/reports]
 *   tsx scripts/launch/rehearse-local.ts rollback-drill --label rollback-drill-local --work <dir> \
 *        --worker-start <exe> --worker-stop <exe> [--report-dir launch/reports]
 *   tsx scripts/launch/rehearse-local.ts steps [run|restore-drill|rollback-drill]     (prints the step table)
 *
 * Databases (all loopback, distinct, never `replay`/`postgres`/a template): OLD_DIRECT_URL (synthetic old production),
 * PROD_DIRECT_URL (the new production target), TRANSIT_DIRECT_URL (§8.4 transit copy), DRILL_DIRECT_URL (scratch for the
 * drift check and the restore drill). `run` DROPS and recreates all four (and the two snapshot databases) first.
 * Neon snapshots are stood in by `CREATE DATABASE <new>_prelaunch_empty TEMPLATE <new>` (window step 3) and
 * `<new>_postlaunch_ready` (step 11); restoring one is `DROP DATABASE <new>` + `CREATE DATABASE <new> TEMPLATE <snapshot>`.
 *
 * Confirmations: every prompt of the window (restore, C3, migrate, each backfill, the snapshot restores) is answered by a
 * SCRIPTED `yes` (`--yes`, `--yes-to all`, or the literal answer fed to the real prompt) and that is only possible
 * because every target is loopback; the tools themselves refuse `--yes` on any other host.
 *
 * Hooks stand in for `deploy-oci.yml` (window step 12): `--worker-start` / `--worker-stop` are executables (no shell,
 * no arguments) that start or stop the local analysis worker against PROD_DIRECT_URL's database; the worker must answer
 * `ANALYSIS_WORKER_URL/ready`. `--worker-start-stockfish` starts it with the real engine for ONE pass over
 * `--stockfish-games` legacy games (plan §12.4).
 *
 * Reports (`<report-dir>/<label>.json`) hold counts, booleans, step ids and timings only, never a row value (the
 * `lib/report.ts` rule). They say `rehearsal: "R0-local"` and `data: "synthetic"`, so a synthetic rehearsal never stands
 * in for the owner's rehearsal 0 on the real old dump (preflight P2 accepts only `rehearsal: "R0"`). The tools' own
 * reports (verify-counts, backfill-all, restore-drill) and every dump stay in `--work`, outside the repository.
 *
 * Exit 0 every step passed · 1 a step failed (the rest is reported `not-reached`) · 2 usage or a refused target.
 */
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { LAUNCH_QUEUE_SQL, LAUNCH_HEALTH_MIN_PRIORITY, probeReady } from "../../lib/launch/p12/admin-health";
import { LaunchGuardError, hostOfUrl, isLoopbackHost } from "./lib/guard";
import { databaseOf, ident, openDb, publicTables, redactUrls, rows, scalarInt, withDatabase } from "./lib/db-target";
import { assertOutsideRepo, pgTools, sha256File } from "./lib/pg-tools";
import { reconcileGate } from "./lib/reconcile-gate";
import { askYes, assertNoRowValues, isoNow, safeText } from "./lib/report";
import { REPO_ROOT, migrationFolders } from "./lib/variant";

type Env = Record<string, string | undefined>;

// ── The step tables ─────────────────────────────────────────────────────────────────────────────────────────────

export const MODES = ["run", "restore-drill", "rollback-drill"] as const;
export type Mode = (typeof MODES)[number];

/** Which database a step may write (the guard and the test check this column). */
export type Writes = "none" | "server" | "old" | "new" | "transit" | "drill" | "worker";

export interface StepMeta {
  id: string;
  /** Plan part: before the window, a window step, after opening, or a drill. */
  part: "prep" | "window" | "after-open" | "drill";
  /** The §8.3 window step it rehearses (null: preparation or drill only). */
  window: number | null;
  title: string;
  writes: Writes;
  /** Asks the window's confirmation (answered by a scripted `yes`, loopback only). */
  confirm?: boolean;
  /** Runs only when its precondition holds (otherwise reported `skipped` with the reason). */
  when?: "drift" | "archive" | "stockfish" | "web";
  /** The step's expected exit code when it is a child command (default 0). */
  expectRc?: 0 | 1;
}

export const RUN_STEPS: readonly StepMeta[] = [
  { id: "reset", part: "prep", window: null, title: "recreate the empty old, new, transit and drill databases; drop old snapshots", writes: "server" },
  { id: "old-build", part: "prep", window: null, title: "synthetic old production at migration 17 (synthetic-old-db.ts --apply)", writes: "old" },
  { id: "old-fingerprint", part: "prep", window: null, title: "per-table count and content digest of the old database", writes: "none" },
  { id: "old-probe", part: "prep", window: null, title: "old-db-probe.sql, read-only (apply-roles.ts --read)", writes: "none" },
  { id: "drift-old", part: "prep", window: null, title: "drift of the old schema against the 17 migrations (pg-tools drift)", writes: "drill" },
  { id: "target-at-17", part: "prep", window: null, title: "new production at the 17 baseline migrations (pg-tools migrate --upto baseline)", writes: "new" },
  { id: "roles-t3d", part: "prep", window: null, title: "T-3 d roles and default privileges (apply-roles.ts --stage t-3d)", writes: "new" },
  { id: "w2-dump-full", part: "window", window: 2, title: "final full dump of the old database (archive) + pg_restore --list", writes: "none" },
  { id: "w2-archive", part: "window", window: 2, title: "age-encrypt the archive and decrypt it again (sha256 equal)", writes: "none", when: "archive" },
  { id: "w2-transit-restore", part: "window", window: 2, title: "transit: full restore of the archive (§8.4)", writes: "transit", confirm: true, when: "drift" },
  { id: "w2-transit-fixups", part: "window", window: 2, title: "transit: launch/sql/transit-fixups.sql", writes: "transit", confirm: true, when: "drift" },
  { id: "w2-transit-drift", part: "window", window: 2, title: "transit: no drift left against the 17 migrations", writes: "drill", when: "drift" },
  { id: "w2-dump-data", part: "window", window: 2, title: "data-only dump (from transit when the old schema drifted)", writes: "none" },
  { id: "w3-target-check", part: "window", window: 3, title: "target-check.sql: 17 migrations, zero rows", writes: "none" },
  { id: "w3-snapshot-prelaunch", part: "window", window: 3, title: "snapshot prelaunch-empty (CREATE DATABASE … TEMPLATE)", writes: "server" },
  { id: "w4-restore", part: "window", window: 4, title: "data-only restore into new production", writes: "new", confirm: true },
  { id: "w5-verify-restored", part: "window", window: 5, title: "verify-counts.ts --stage restored", writes: "none" },
  { id: "w6-confirm-c3", part: "window", window: 6, title: "owner confirms the contract pair C3/C3v", writes: "none", confirm: true },
  { id: "w7-migrate", part: "window", window: 7, title: "prisma migrate deploy (all) + migration status and schema_head()", writes: "new", confirm: true },
  { id: "w8-roles", part: "window", window: 8, title: "roles and grants after migrate (apply-roles.ts --stage post-migrate)", writes: "new" },
  { id: "w8-check-grants", part: "window", window: 8, title: "check-grants.ts: 0 missing, 0 extra", writes: "none" },
  { id: "w9-backfills", part: "window", window: 9, title: "backfill-all.ts --apply --phase window (steps 1-15)", writes: "new", confirm: true },
  { id: "w10-verify-upgraded", part: "window", window: 10, title: "verify-counts.ts --stage upgraded (+ audit launch.data_migrated)", writes: "new" },
  { id: "w10-old-untouched", part: "window", window: 10, title: "the old database is unchanged since the dump (digests equal)", writes: "none" },
  { id: "w11-snapshot-postlaunch", part: "window", window: 11, title: "snapshot postlaunch-ready (CREATE DATABASE … TEMPLATE)", writes: "server" },
  { id: "w12-deploy-worker", part: "window", window: 12, title: "deploy: start the worker on new production; /ready", writes: "worker" },
  { id: "w12-seed-recurring", part: "window", window: 12, title: "seed-recurring.ts --apply + kick; one future HOUSEKEEPING and BACKUP row", writes: "new" },
  { id: "w16-reconcile", part: "window", window: 16, title: "reconcile-billing re-run: 0 differences, 0 failed reads", writes: "new", confirm: true },
  { id: "a16-19-backfills", part: "after-open", window: 16, title: "backfill-all.ts --apply --phase after-open (steps 16-19)", writes: "new", confirm: true },
  { id: "a17-real-engine", part: "after-open", window: 17, title: "ONE real-Stockfish pass over a handful of legacy games", writes: "worker", when: "stockfish" },
  { id: "a17-drain", part: "after-open", window: 17, title: "the worker drains every due job; queue_stale silent", writes: "worker" },
  { id: "a19-warm-parity", part: "after-open", window: 19, title: "catalogue purge (D-K3), warm-cache.ts and url-parity.ts check on the local web", writes: "none", when: "web" },
];

export const RESTORE_DRILL_STEPS: readonly StepMeta[] = [
  { id: "rd-worker", part: "drill", window: null, title: "the worker (with the backup env) answers /ready", writes: "worker" },
  { id: "rd-backup", part: "drill", window: null, title: "manual BACKUP (seed-recurring.ts --apply --backup-now) DONE", writes: "new" },
  { id: "rd-object", part: "drill", window: null, title: "the backup object: audit meta and its mirrored copy", writes: "none" },
  { id: "rd-drill", part: "drill", window: null, title: "restore-drill.sh --apply → verify-counts --mode drill", writes: "drill", confirm: true },
];

export const ROLLBACK_DRILL_STEPS: readonly StepMeta[] = [
  { id: "r4-worker-stop", part: "drill", window: null, title: "R4: stop the worker", writes: "worker" },
  { id: "r4-corrupt", part: "drill", window: null, title: "R4: simulated data corruption on new production", writes: "new" },
  { id: "r4-detect", part: "drill", window: null, title: "R4: verify-counts --stage upgraded detects it", writes: "none", expectRc: 1 },
  { id: "r4-restore", part: "drill", window: null, title: "R4: restore new production from postlaunch-ready", writes: "server", confirm: true },
  { id: "r4-verify", part: "drill", window: null, title: "R4: verify-counts --stage upgraded passes again", writes: "none" },
  { id: "r4-check-grants", part: "drill", window: null, title: "R4: grants intact after the restore", writes: "none" },
  { id: "r4-redeploy", part: "drill", window: null, title: "R4: worker back; seed-recurring re-seeds the recurring rows", writes: "new" },
  { id: "r0-abort", part: "drill", window: null, title: "R0: abort (stop the worker; nothing public)", writes: "worker" },
  { id: "r0-old-untouched", part: "drill", window: null, title: "R0: the old database is unchanged (digests equal)", writes: "none" },
  { id: "r0-restore", part: "drill", window: null, title: "R0: empty new production from prelaunch-empty", writes: "server", confirm: true },
  { id: "r0-target-check", part: "drill", window: null, title: "R0: target-check.sql green (ready for the next attempt)", writes: "none" },
  { id: "r0-retry", part: "drill", window: null, title: "R0: the next attempt restores and verifies again (steps 4-5)", writes: "new", confirm: true },
];

export function stepsFor(mode: Mode): readonly StepMeta[] {
  return mode === "run" ? RUN_STEPS : mode === "restore-drill" ? RESTORE_DRILL_STEPS : ROLLBACK_DRILL_STEPS;
}

/**
 * Budgets (plan §8.9 / §8.10 / §7.6) the local runs are held to. Local runs are far smaller than production, so the
 * plan's own budgets are the ceiling, not a target: R#2 steps 2-11 ≤ 30 min, D-neon (restore a snapshot) ≤ 10 min,
 * R0 ≤ 2 min, R4 ≤ 60 min, a backup ≤ 10 min (§7.6), the drill's restore + verify ≤ 10 min (D-neon).
 */
export const BUDGETS_MS = {
  window2to11: 30 * 60_000,
  snapshotRestore: 10 * 60_000,
  r0: 2 * 60_000,
  r4: 60 * 60_000,
  backup: 10 * 60_000,
  drill: 10 * 60_000,
} as const;

// ── Commands (pure: the test checks them) ───────────────────────────────────────────────────────────────────────

export interface Command {
  /** `web` = apps/web, `root` = the repository root. */
  cwd: "web" | "root";
  argv: string[];
}

export interface CommandContext {
  work: string;
  label: string;
  drift: boolean;
  upstream: string;
  posthog: string;
  lessonsReviewedBy: string;
}

const tsx = (script: string, ...args: string[]): string[] => ["pnpm", "exec", "tsx", script, ...args];
export const DUMP_FILES = { full: "old-full.dump", data: "data.dump", archive: "old-full.dump.age", fixture: "provider-fixture.json", probe: "old-db-probe.txt" } as const;

/** The child command of a step (null: the step is done by the driver itself). */
export function stepCommand(id: string, c: CommandContext): Command | null {
  const w = (f: string) => path.join(c.work, f);
  const reports = path.join(c.work, "reports");
  const fakes = ["--upstream", c.upstream, "--provider-fixture", w(DUMP_FILES.fixture), "--posthog", c.posthog, "--r2-dir", w("r2"), "--lessons-reviewed-by", c.lessonsReviewedBy];
  switch (id) {
    case "old-build":
      return { cwd: "web", argv: tsx("scripts/launch/synthetic-old-db.ts", "--apply", "--provider-fixture", w(DUMP_FILES.fixture)) };
    case "old-probe":
      return { cwd: "root", argv: tsx("scripts/db/apply-roles.ts", "--url-env", "OLD_DIRECT_URL", "--read", "launch/sql/old-db-probe.sql", "--out", w(DUMP_FILES.probe)) };
    case "drift-old":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "drift", "--from", "old", "--scratch", "drill") };
    case "target-at-17":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "migrate", "--to", "new", "--upto", "baseline", "--apply", "--yes") };
    case "roles-t3d":
      return { cwd: "root", argv: tsx("scripts/db/apply-roles.ts", "--url-env", "PROD_DIRECT_URL", "--stage", "t-3d", "--apply") };
    case "w2-dump-full":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "dump-full", "--from", "old", "--out", w(DUMP_FILES.full)) };
    case "w2-transit-restore":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "restore-full", "--to", "transit", "--in", w(DUMP_FILES.full), "--apply", "--yes") };
    case "w2-transit-fixups":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "run-sql", "--to", "transit", "--file", "launch/sql/transit-fixups.sql", "--apply", "--yes") };
    case "w2-transit-drift":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "drift", "--from", "transit", "--scratch", "drill") };
    case "w2-dump-data":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "dump-data", "--from", c.drift ? "transit" : "old", "--out", w(DUMP_FILES.data)) };
    case "w3-target-check":
    case "r0-target-check":
      return { cwd: "root", argv: tsx("scripts/db/apply-roles.ts", "--url-env", "PROD_DIRECT_URL", "--read", "launch/sql/target-check.sql") };
    case "w4-restore":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "restore-data", "--to", "new", "--in", w(DUMP_FILES.data), "--apply", "--yes") };
    case "w5-verify-restored":
      return { cwd: "web", argv: tsx("scripts/launch/verify-counts.ts", "--stage", "restored", "--label", `${c.label}-restored`, "--report-dir", reports) };
    case "w7-migrate":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "migrate", "--to", "new", "--upto", "all", "--apply", "--yes") };
    case "w8-roles":
      return { cwd: "root", argv: tsx("scripts/db/apply-roles.ts", "--url-env", "PROD_DIRECT_URL", "--stage", "post-migrate", "--apply") };
    case "w8-check-grants":
    case "r4-check-grants":
      return { cwd: "root", argv: tsx("scripts/db/check-grants.ts", "--url-env", "PROD_DIRECT_URL") };
    case "w9-backfills":
      return { cwd: "web", argv: tsx("scripts/launch/backfill-all.ts", "--apply", "--yes-to", "all", "--phase", "window", ...fakes, "--label", `${c.label}-backfill-window`, "--report-dir", reports) };
    case "w10-verify-upgraded":
      return { cwd: "web", argv: tsx("scripts/launch/verify-counts.ts", "--stage", "upgraded", "--label", `${c.label}-upgraded`, "--report-dir", reports) };
    case "w12-seed-recurring":
    case "r4-redeploy":
      return { cwd: "web", argv: tsx("scripts/launch/seed-recurring.ts", "--apply", "--url-env", "PROD_DIRECT_URL") };
    case "w16-reconcile":
      return { cwd: "web", argv: tsx("scripts/launch/backfill-all.ts", "--apply", "--yes-to", "all", "--only", "reconcile-billing", ...fakes, "--label", `${c.label}-reconcile-rerun`, "--report-dir", reports) };
    case "a16-19-backfills":
      return { cwd: "web", argv: tsx("scripts/launch/backfill-all.ts", "--apply", "--yes-to", "all", "--phase", "after-open", ...fakes, "--label", `${c.label}-backfill-after-open`, "--report-dir", reports) };
    case "rd-backup":
      return { cwd: "web", argv: tsx("scripts/launch/seed-recurring.ts", "--apply", "--backup-now", "--url-env", "PROD_DIRECT_URL") };
    case "r4-detect":
    case "r4-verify":
      return { cwd: "web", argv: tsx("scripts/launch/verify-counts.ts", "--stage", "upgraded", "--no-audit", "--label", `${c.label}-${id}`, "--report-dir", reports) };
    case "r0-retry":
      return { cwd: "web", argv: tsx("scripts/launch/lib/pg-tools.ts", "restore-data", "--to", "new", "--in", w(DUMP_FILES.data), "--apply", "--yes") };
    default:
      return null;
  }
}

// ── Targets and guards ──────────────────────────────────────────────────────────────────────────────────────────

export const TARGET_ENVS = { old: "OLD_DIRECT_URL", new: "PROD_DIRECT_URL", transit: "TRANSIT_DIRECT_URL", drill: "DRILL_DIRECT_URL" } as const;
export type TargetRole = keyof typeof TARGET_ENVS;
/** Databases the driver never drops, recreates or snapshots, whatever the env says. */
export const PROTECTED_DATABASES = new Set(["postgres", "template0", "template1", "replay", "p13reg", "p13shadow", "p13verify", "neondb"]);

export interface Targets {
  urls: Record<TargetRole, string>;
  dbs: Record<TargetRole, string>;
  /** host:port (all four share it: the snapshots are TEMPLATE copies on one server). */
  server: string;
  /** The maintenance connection (database `postgres` on the same server) for CREATE / DROP DATABASE. */
  adminUrl: string;
}

/** The four rehearsal databases: loopback only, one server, four distinct unprotected names. Throws LaunchGuardError. */
export function resolveTargets(env: Env): Targets {
  const urls = {} as Record<TargetRole, string>;
  const dbs = {} as Record<TargetRole, string>;
  const servers = new Set<string>();
  for (const [role, name] of Object.entries(TARGET_ENVS) as [TargetRole, string][]) {
    const url = env[name]?.trim();
    if (!url) throw new LaunchGuardError(`refusing: ${name} is not set`);
    const host = hostOfUrl(url, new Set(["postgres:", "postgresql:"]), name);
    if (!isLoopbackHost(host)) throw new LaunchGuardError(`refusing: ${name} host ${host} is not loopback (the rehearsal runs on a local Docker Postgres only)`);
    const u = new URL(url);
    if (u.searchParams.has("host")) throw new LaunchGuardError(`refusing: ${name} carries a host parameter`);
    const db = databaseOf(url);
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(db)) throw new LaunchGuardError(`refusing: ${name} names an unusual database`);
    if (PROTECTED_DATABASES.has(db)) throw new LaunchGuardError(`refusing: ${name} names the protected database ${db}`);
    servers.add(`${host}:${u.port || "5432"}`);
    urls[role] = url;
    dbs[role] = db;
  }
  if (servers.size !== 1) throw new LaunchGuardError("refusing: the four rehearsal databases must live on one server (TEMPLATE snapshots)");
  if (new Set(Object.values(dbs)).size !== 4) throw new LaunchGuardError("refusing: the four rehearsal databases must be distinct");
  const server = [...servers][0] ?? "";
  return { urls, dbs, server, adminUrl: withDatabase(urls.new, "postgres") };
}

export function snapshotName(db: string, which: "prelaunch" | "postlaunch"): string {
  const name = `${db}_${which === "prelaunch" ? "prelaunch_empty" : "postlaunch_ready"}`;
  if (name.length > 63) throw new LaunchGuardError(`refusing: snapshot name for ${db} is too long`);
  return name;
}

// ── Args ────────────────────────────────────────────────────────────────────────────────────────────────────────

export class RehearsalUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RehearsalUsageError";
  }
}

export interface RehearsalOptions {
  mode: Mode;
  label: string;
  work: string;
  reportDir: string;
  upstream: string;
  posthog: string;
  lessonsReviewedBy: string;
  ageIdentity: string | null;
  identity: string | null;
  backupMirror: string | null;
  workerStart: string | null;
  workerStop: string | null;
  workerStartStockfish: string | null;
  stockfishGames: number;
  webBase: string | null;
  parityLimit: number;
  /** The socket server's /ready (window step 12 checks it next to the worker's when given). */
  socketReady: string | null;
  /** Starts the local web on `--web-base` against new production (the stand-in for the domain move, step 14). */
  webStart: string | null;
}

const LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}$/;

export function parseArgs(argv: readonly string[]): RehearsalOptions {
  const [mode, ...rest] = argv;
  if (!MODES.includes(mode as Mode)) throw new RehearsalUsageError(`first argument must be one of ${MODES.join(", ")} (or "steps")`);
  const o: RehearsalOptions = {
    mode: mode as Mode,
    label: "",
    work: "",
    reportDir: path.join(REPO_ROOT, "launch/reports"),
    upstream: "",
    posthog: "",
    lessonsReviewedBy: "launch-rehearsal",
    ageIdentity: null,
    identity: null,
    backupMirror: null,
    workerStart: null,
    workerStop: null,
    workerStartStockfish: null,
    stockfishGames: 0,
    webBase: null,
    parityLimit: 0,
    socketReady: null,
    webStart: null,
  };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i] ?? "";
    const val = () => {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--")) throw new RehearsalUsageError(`${k} needs a value`);
      return v;
    };
    switch (k) {
      case "--label": o.label = val(); break;
      case "--work": o.work = path.resolve(val()); break;
      case "--report-dir": o.reportDir = path.resolve(val()); break;
      case "--upstream": o.upstream = val(); break;
      case "--posthog": o.posthog = val(); break;
      case "--lessons-reviewed-by": o.lessonsReviewedBy = val(); break;
      case "--age-identity": o.ageIdentity = path.resolve(val()); break;
      case "--identity": o.identity = path.resolve(val()); break;
      case "--backup-mirror": o.backupMirror = path.resolve(val()); break;
      case "--worker-start": o.workerStart = path.resolve(val()); break;
      case "--worker-stop": o.workerStop = path.resolve(val()); break;
      case "--worker-start-stockfish": o.workerStartStockfish = path.resolve(val()); break;
      case "--stockfish-games": o.stockfishGames = Number(val()); break;
      case "--web-base": o.webBase = val(); break;
      case "--parity-limit": o.parityLimit = Number(val()); break;
      case "--socket-ready": o.socketReady = val(); break;
      case "--web-start": o.webStart = path.resolve(val()); break;
      default: throw new RehearsalUsageError(`unknown option ${k}`);
    }
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,60}$/.test(o.label)) throw new RehearsalUsageError("--label is required (lower-case letters, digits, . _ -)");
  if (!o.work) throw new RehearsalUsageError("--work <dir outside the repository> is required");
  assertOutsideRepo(o.work);
  for (const [k, v] of [["--upstream", o.upstream], ["--posthog", o.posthog], ["--web-base", o.webBase ?? ""]] as const) {
    if (v && !LOOPBACK_ORIGIN.test(v)) throw new RehearsalUsageError(`${k} must be a loopback http origin`);
  }
  if (o.socketReady && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}\/ready$/.test(o.socketReady)) throw new RehearsalUsageError("--socket-ready must be a loopback http …/ready URL");
  if (o.mode === "run" && (!o.upstream || !o.posthog)) throw new RehearsalUsageError("run needs --upstream and --posthog (the local fakes)");
  if (!Number.isInteger(o.stockfishGames) || o.stockfishGames < 0 || o.stockfishGames > 20) throw new RehearsalUsageError("--stockfish-games must be 0-20");
  if (o.stockfishGames > 0 && (!o.workerStartStockfish || !o.workerStart || !o.workerStop)) throw new RehearsalUsageError("--stockfish-games needs --worker-start-stockfish, --worker-start and --worker-stop");
  if (!Number.isInteger(o.parityLimit) || o.parityLimit < 0) throw new RehearsalUsageError("--parity-limit must be 0 (every URL) or a positive integer");
  if (o.mode === "restore-drill" && (!o.identity || !o.backupMirror || !o.workerStart)) throw new RehearsalUsageError("restore-drill needs --identity, --backup-mirror and --worker-start");
  if (o.mode === "rollback-drill" && (!o.workerStart || !o.workerStop)) throw new RehearsalUsageError("rollback-drill needs --worker-start and --worker-stop");
  if (o.webStart && !o.webBase) throw new RehearsalUsageError("--web-start needs --web-base");
  for (const f of [o.ageIdentity, o.identity, o.workerStart, o.workerStop, o.workerStartStockfish, o.webStart]) {
    if (f && !existsSync(f)) throw new RehearsalUsageError(`${path.basename(f)} does not exist`);
  }
  return o;
}

// ── Results and the report ──────────────────────────────────────────────────────────────────────────────────────

export type StepStatus = "ok" | "failed" | "skipped" | "not-reached";

export interface StepResult {
  id: string;
  window: number | null;
  status: StepStatus;
  ok: boolean;
  startedAt: string | null;
  durationMs: number;
  rc: number | null;
  detail: string | null;
  counts?: Record<string, number>;
}

export interface Outcome {
  ok: boolean;
  rc?: number;
  detail?: string;
  counts?: Record<string, number>;
}

/** Report keys whose values this driver sets from constants (not covered by lib/report's allow-list). */
const CONSTANT_KEYS = { rehearsal: /^R0-local$|^drill-local$/, data: /^synthetic$/ } as const;

/** Writes the report after the row-value check (counts, booleans, ids, timings only). Returns the path. */
export function writeRehearsalReport(dir: string, label: string, report: Record<string, unknown>): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/.test(label)) throw new RehearsalUsageError(`bad report label ${label}`);
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(report)) {
    const rule = CONSTANT_KEYS[k as keyof typeof CONSTANT_KEYS];
    if (rule) {
      if (typeof v !== "string" || !rule.test(v)) throw new RehearsalUsageError(`report key ${k} has an unexpected value`);
    } else rest[k] = v;
  }
  assertNoRowValues(rest);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}

/** Sum of the window steps' durations and the wall clock from the first window step's start to the last one's end. */
export function windowTiming(results: readonly StepResult[], from = 2, to = 11): { stepsMs: number; wallMs: number } {
  const inWindow = results.filter((r) => r.window !== null && r.window >= from && r.window <= to && r.startedAt);
  const stepsMs = inWindow.reduce((s, r) => s + r.durationMs, 0);
  if (inWindow.length === 0) return { stepsMs: 0, wallMs: 0 };
  const first = Date.parse(inWindow[0]?.startedAt ?? "");
  const lastR = inWindow[inWindow.length - 1];
  const last = Date.parse(lastR?.startedAt ?? "") + (lastR?.durationMs ?? 0);
  return { stepsMs, wallMs: Math.max(0, last - first) };
}

// ── Execution helpers ───────────────────────────────────────────────────────────────────────────────────────────

const WEB_DIR = path.join(REPO_ROOT, "apps/web");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface RunContext {
  opts: RehearsalOptions;
  targets: Targets;
  env: Env;
  log: (s: string) => void;
  logFile: string;
  drift: boolean;
  /** Totals the steps collect for the report (counts only). */
  facts: Record<string, unknown>;
}

interface ChildRun {
  rc: number;
  ms: number;
  tail: string;
}

/** Runs one command (no shell), its output appended to the run's log file with URLs redacted. */
function runChild(argv: readonly string[], cwd: string, ctx: RunContext, extraEnv: Env = {}, timeoutMs = 30 * 60_000): Promise<ChildRun> {
  const [cmd, ...args] = argv;
  if (!cmd) throw new RehearsalUsageError("empty command");
  const t0 = Date.now();
  appendFileSync(ctx.logFile, `\n$ ${redactUrls(argv.map((a) => (a.startsWith(ctx.opts.work) ? `<work>${a.slice(ctx.opts.work.length)}` : a)).join(" "))}\n`);
  return new Promise((resolve) => {
    let tail = "";
    const child = spawn(cmd, args, { cwd, env: { ...ctx.env, ...extraEnv } as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    const onData = (b: Buffer) => {
      const s = redactUrls(b.toString("utf8"));
      appendFileSync(ctx.logFile, s);
      tail = (tail + s).slice(-4000);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ rc: 127, ms: Date.now() - t0, tail: `${tail}\n${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ rc: code ?? 1, ms: Date.now() - t0, tail });
    });
  });
}

function lastLine(text: string, re?: RegExp): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const pick = re ? [...lines].reverse().find((l) => re.test(l)) : lines[lines.length - 1];
  return safeText(pick ?? "");
}

async function command(id: string, ctx: RunContext, expectRc = 0): Promise<Outcome> {
  const c = stepCommand(id, commandContext(ctx));
  if (!c) throw new Error(`step ${id} has no command`);
  const r = await runChild(c.argv, c.cwd === "web" ? WEB_DIR : REPO_ROOT, ctx);
  return { ok: r.rc === expectRc, rc: r.rc, detail: lastLine(r.tail) };
}

function commandContext(ctx: RunContext): CommandContext {
  return { work: ctx.opts.work, label: ctx.opts.label, drift: ctx.drift, upstream: ctx.opts.upstream, posthog: ctx.opts.posthog, lessonsReviewedBy: ctx.opts.lessonsReviewedBy };
}

async function withDb<T>(url: string, fn: (db: ReturnType<typeof openDb>) => Promise<T>): Promise<T> {
  const db = openDb({ url });
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/** The four databases recreated empty and the two snapshot databases dropped (loopback only; never a protected name). */
async function resetDatabases(ctx: RunContext): Promise<Outcome> {
  const { dbs } = ctx.targets;
  const names = [...Object.values(dbs), snapshotName(dbs.new, "prelaunch"), snapshotName(dbs.new, "postlaunch")];
  await withDb(ctx.targets.adminUrl, async (db) => {
    for (const n of names) {
      if (PROTECTED_DATABASES.has(n)) throw new LaunchGuardError(`refusing to drop ${n}`);
      await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${ident(n)} WITH (FORCE)`);
    }
    for (const n of Object.values(dbs)) await db.$executeRawUnsafe(`CREATE DATABASE ${ident(n)}`);
  });
  return { ok: true, detail: `${Object.keys(dbs).length} databases recreated, snapshots dropped` };
}

/** `CREATE DATABASE <snapshot> TEMPLATE <new>` (no session may hold the source open). */
async function takeSnapshot(ctx: RunContext, which: "prelaunch" | "postlaunch"): Promise<Outcome> {
  const src = ctx.targets.dbs.new;
  const snap = snapshotName(src, which);
  const ms = await withDb(ctx.targets.adminUrl, async (db) => {
    await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${ident(snap)} WITH (FORCE)`);
    await db.$executeRawUnsafe(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, src);
    const t0 = Date.now();
    await db.$executeRawUnsafe(`CREATE DATABASE ${ident(snap)} TEMPLATE ${ident(src)}`);
    return Date.now() - t0;
  });
  return { ok: true, detail: `snapshot ${which} taken in ${ms} ms`, counts: { copyMs: ms } };
}

/** The window's confirmation prompt, answered by a scripted literal `yes` (loopback targets only). */
async function scriptedYes(ctx: RunContext, question: string): Promise<boolean> {
  if (!isLoopbackHost(ctx.targets.server.replace(/:\d+$/, ""))) throw new LaunchGuardError("refusing: a scripted yes is for loopback rehearsals only");
  const output = new Writable({ write(_chunk, _enc, cb) { cb(); } });
  const yes = await askYes(question, { input: Readable.from(["yes\n"]), output });
  appendFileSync(ctx.logFile, `\n[confirm] ${question}yes (scripted, loopback)\n`);
  return yes;
}

/** `DROP DATABASE <new>` + `CREATE DATABASE <new> TEMPLATE <snapshot>` after the confirmation line. */
async function restoreSnapshot(ctx: RunContext, which: "prelaunch" | "postlaunch"): Promise<Outcome> {
  const { dbs, server } = ctx.targets;
  const snap = snapshotName(dbs.new, which);
  const line = `I am restoring ${server}/${dbs.new} from its snapshot ${which === "prelaunch" ? "prelaunch-empty" : "postlaunch-ready"}; every change since that snapshot is lost. apply? (yes) `;
  if (!(await scriptedYes(ctx, line))) return { ok: false, detail: "declined" };
  const ms = await withDb(ctx.targets.adminUrl, async (db) => {
    const exists = await scalarInt(db, `SELECT count(*)::int FROM pg_database WHERE datname = $1`, snap);
    if (exists !== 1) throw new Error(`snapshot ${which} does not exist (run the rehearsal first)`);
    const t0 = Date.now();
    await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${ident(dbs.new)} WITH (FORCE)`);
    await db.$executeRawUnsafe(`CREATE DATABASE ${ident(dbs.new)} TEMPLATE ${ident(snap)}`);
    return Date.now() - t0;
  });
  return { ok: ms <= BUDGETS_MS.snapshotRestore, detail: `restored from ${which} in ${ms} ms`, counts: { restoreMs: ms, budgetMs: BUDGETS_MS.snapshotRestore } };
}

/** Per-table row count and an order-independent content digest of every row (kept in the work dir, never reported). */
async function fingerprint(url: string): Promise<Record<string, { n: number; d: string }>> {
  return withDb(url, async (db) => {
    const out: Record<string, { n: number; d: string }> = {};
    for (const t of await publicTables(db)) {
      const r = await rows<{ n: number; d: string | null }>(db, `SELECT count(*)::int AS n, md5(string_agg(md5(x::text), ',' ORDER BY md5(x::text))) AS d FROM ${ident(t)} x`);
      out[t] = { n: r[0]?.n ?? 0, d: r[0]?.d ?? "" };
    }
    return out;
  });
}

const FINGERPRINT_FILE = "old-fingerprint.json";

async function compareFingerprint(ctx: RunContext): Promise<Outcome> {
  const file = path.join(ctx.opts.work, FINGERPRINT_FILE);
  if (!existsSync(file)) return { ok: false, detail: "no fingerprint of the old database in the work dir (run `run` first)" };
  const before = JSON.parse(readFileSync(file, "utf8")) as Record<string, { n: number; d: string }>;
  const now = await fingerprint(ctx.targets.urls.old);
  const changed = Object.keys({ ...before, ...now }).filter((t) => before[t]?.n !== now[t]?.n || before[t]?.d !== now[t]?.d);
  return { ok: changed.length === 0, detail: changed.length ? `changed tables: ${changed.join(" ")}` : `${Object.keys(now).length} tables unchanged`, counts: { tables: Object.keys(now).length, changed: changed.length } };
}

/** Exactly the migration folders of the tree applied, none rolled back, and schema_head() names the last one. */
async function migrationStatus(ctx: RunContext): Promise<Outcome> {
  const folders = migrationFolders(path.join(REPO_ROOT, "packages/db/prisma/migrations"));
  return withDb(ctx.targets.urls.new, async (db) => {
    const r = await rows<{ name: string; ok: boolean }>(db, `SELECT migration_name AS name, (finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok FROM _prisma_migrations`);
    const applied = new Set(r.filter((x) => x.ok).map((x) => x.name));
    const missing = folders.filter((f) => !applied.has(f));
    const extra = r.filter((x) => !folders.includes(x.name) || !x.ok).length;
    const head = await rows<{ head: string; applied: number }>(db, `SELECT head, applied FROM schema_head()`);
    const headOk = head[0]?.head === folders[folders.length - 1] && Number(head[0]?.applied) === folders.length;
    return {
      ok: missing.length === 0 && extra === 0 && headOk,
      detail: `applied ${applied.size}/${folders.length}, missing ${missing.length}, extra or unfinished ${extra}, schema_head ${headOk ? "= last folder" : "WRONG"}`,
      counts: { migrations: folders.length, applied: applied.size, missing: missing.length, extra },
    };
  });
}

function c3Folders(): string[] {
  return migrationFolders(path.join(REPO_ROOT, "packages/db/prisma/migrations")).filter((f) => /_c\d+v?_/.test(f));
}

/** Counts of the tables a launch cares about (numbers only). */
const COUNT_TABLES = ["users", "games", "openings", "legends", "tournaments", "tournament_participants", "chess_positions", "chess_com_profiles", "user_stats", "matchmaking_queue"];
const NEW_ONLY_TABLES = ["game_players", "linked_accounts", "trial_ledger", "player_ratings", "import_runs", "game_analyses", "audit_logs", "jobs", "lessons"];

async function tableCounts(url: string, tables: readonly string[]): Promise<Record<string, number>> {
  return withDb(url, async (db) => {
    const present = new Set(await publicTables(db));
    const out: Record<string, number> = {};
    for (const t of tables) if (present.has(t)) out[t] = await scalarInt(db, `SELECT count(*)::int FROM ${ident(t)}`);
    return out;
  });
}

/** Polls a `/ready` URL until it answers `ready: true` (the window's deploy check for the worker and the socket). */
async function serviceReady(url: string, what: string, timeoutMs = 120_000): Promise<Outcome> {
  const t0 = Date.now();
  let last = "";
  while (Date.now() - t0 < timeoutMs) {
    const h = await probeReady(url, { fetch: (u, i) => fetch(u, i), timeoutMs: 4_000, now: () => new Date() });
    if (h.status === "ready") return { ok: true, detail: `${what} ready after ${Date.now() - t0} ms`, counts: { readyMs: Date.now() - t0 } };
    last = h.status;
    await sleep(2_000);
  }
  return { ok: false, detail: `${what} not ready after ${timeoutMs} ms (${last})` };
}

async function workerReady(ctx: RunContext, timeoutMs = 120_000): Promise<Outcome> {
  const base = ctx.env.ANALYSIS_WORKER_URL?.replace(/\/+$/, "") ?? "";
  if (!LOOPBACK_ORIGIN.test(base)) return { ok: false, detail: "ANALYSIS_WORKER_URL must be a loopback http origin" };
  return serviceReady(`${base}/ready`, "worker", timeoutMs);
}

async function hook(ctx: RunContext, exe: string | null, what: string): Promise<Outcome> {
  if (!exe) return { ok: false, detail: `no ${what} hook given` };
  const r = await runChild([exe], WEB_DIR, ctx, {}, 5 * 60_000);
  return { ok: r.rc === 0, rc: r.rc, detail: `${what} hook rc ${r.rc}` };
}

/** One future QUEUED HOUSEKEEPING row and one future QUEUED BACKUP row (plan §8.3 step 12 success check). */
async function recurringRows(ctx: RunContext): Promise<Outcome> {
  return withDb(ctx.targets.urls.new, async (db) => {
    const r = await rows<{ kind: string; n: number }>(
      db,
      `SELECT kind::text AS kind, count(*)::int AS n FROM jobs WHERE status = 'QUEUED' AND kind IN ('BACKUP', 'HOUSEKEEPING')
         AND "runAt" > (now() AT TIME ZONE 'UTC') AND ("dedupeKey" IS NULL OR "dedupeKey" NOT LIKE 'backup:manual:%') GROUP BY 1`,
    );
    const n = (k: string) => r.find((x) => x.kind === k)?.n ?? 0;
    return { ok: n("HOUSEKEEPING") === 1 && n("BACKUP") === 1, detail: `future QUEUED rows: HOUSEKEEPING ${n("HOUSEKEEPING")}, BACKUP ${n("BACKUP")}`, counts: { housekeeping: n("HOUSEKEEPING"), backup: n("BACKUP") } };
  });
}

interface JobRow {
  kind: string;
  status: string;
  n: number;
}

async function jobSummary(url: string): Promise<{ byKind: Record<string, Record<string, number>>; due: number; retrying: number; retryingSoon: number; reaped: number }> {
  return withDb(url, async (db) => {
    const r = await rows<JobRow>(db, `SELECT kind::text AS kind, status::text AS status, count(*)::int AS n FROM jobs GROUP BY 1, 2 ORDER BY 1, 2`);
    const byKind: Record<string, Record<string, number>> = {};
    for (const x of r) (byKind[x.kind] ??= {})[x.status] = x.n;
    const due = await scalarInt(db, `SELECT count(*)::int FROM jobs WHERE status IN ('QUEUED', 'RUNNING') AND "runAt" <= (now() AT TIME ZONE 'UTC')`);
    const retrying = await scalarInt(db, `SELECT count(*)::int FROM jobs WHERE status = 'QUEUED' AND attempts > 0`);
    // A retry due within 15 minutes is part of the drain (e.g. a job reaped when a worker was swapped mid-run).
    const retryingSoon = await scalarInt(db, `SELECT count(*)::int FROM jobs WHERE status = 'QUEUED' AND attempts > 0 AND "runAt" <= (now() AT TIME ZONE 'UTC') + interval '15 minutes'`);
    const reaped = await scalarInt(db, `SELECT count(*)::int FROM jobs WHERE "lastError" LIKE 'worker_stalled%'`);
    return { byKind, due, retrying, retryingSoon, reaped };
  });
}

/**
 * COMPLETED analyses written by a non-fake engine and how many of them satisfy plan §12.4 (every ply graded and labelled,
 * accuracy 0-100, no failure). An analysis still in progress when the real-engine worker stops is not counted: its job
 * is released and finished by the next worker.
 */
async function realEngineAnalyses(url: string): Promise<{ n: number; good: number }> {
  return withDb(url, async (db) => {
    const r = await rows<{ n: number; good: number }>(
      db,
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE "failedAtPly" IS NULL AND "gradedPlies" = "totalPlies"
                                 AND cardinality(judgements) >= "totalPlies" AND cardinality(evals) >= "totalPlies"
                                 AND ("accuracyWhite" IS NULL OR "accuracyWhite" BETWEEN 0 AND 100)
                                 AND ("accuracyBlack" IS NULL OR "accuracyBlack" BETWEEN 0 AND 100)
                                 AND ("accuracyWhite" IS NOT NULL OR "accuracyBlack" IS NOT NULL))::int AS good
         FROM game_analyses WHERE engine NOT LIKE 'fake%' AND "completedAt" IS NOT NULL`,
    );
    return { n: r[0]?.n ?? 0, good: r[0]?.good ?? 0 };
  });
}

async function realEnginePass(ctx: RunContext): Promise<Outcome> {
  const want = ctx.opts.stockfishGames;
  const before = await realEngineAnalyses(ctx.targets.urls.new);
  const stop1 = await hook(ctx, ctx.opts.workerStop, "worker-stop");
  if (!stop1.ok) return stop1;
  const start = await hook(ctx, ctx.opts.workerStartStockfish, "worker-start-stockfish");
  if (!start.ok) return start;
  const ready = await workerReady(ctx);
  if (!ready.ok) return ready;
  const t0 = Date.now();
  let got = before;
  while (Date.now() - t0 < 30 * 60_000) {
    got = await realEngineAnalyses(ctx.targets.urls.new);
    if (got.n - before.n >= want) break;
    await sleep(5_000);
  }
  const passMs = Date.now() - t0;
  const stop2 = await hook(ctx, ctx.opts.workerStop, "worker-stop");
  const back = await hook(ctx, ctx.opts.workerStart, "worker-start");
  const ready2 = back.ok ? await workerReady(ctx) : back;
  const after = await realEngineAnalyses(ctx.targets.urls.new);
  const analysed = after.n - before.n;
  const ok = analysed >= want && after.good === after.n && stop2.ok && ready2.ok;
  return {
    ok,
    detail: `${analysed} games analysed by the real engine in ${passMs} ms; ${after.good}/${after.n} meet plan 12.4; fake worker back ${ready2.ok}`,
    counts: { games: analysed, meetRules: after.good, total: after.n, passMs },
  };
}

async function drain(ctx: RunContext, timeoutMs = 30 * 60_000): Promise<Outcome> {
  const t0 = Date.now();
  let s = await jobSummary(ctx.targets.urls.new);
  let quiet = 0;
  while (Date.now() - t0 < timeoutMs) {
    s = await jobSummary(ctx.targets.urls.new);
    quiet = s.due === 0 && s.retryingSoon === 0 ? quiet + 1 : 0;
    if (quiet >= 2) break;
    await sleep(3_000);
  }
  const queue = await withDb(ctx.targets.urls.new, (db) => rows<{ queued: number; oldestSec: number }>(db, LAUNCH_QUEUE_SQL, LAUNCH_HEALTH_MIN_PRIORITY));
  const failed = Object.entries(s.byKind).reduce((n, [, st]) => n + (st.FAILED ?? 0), 0);
  const analyseFailed = s.byKind.ANALYZE_GAME?.FAILED ?? 0;
  const oldestSec = Math.round(Number(queue[0]?.oldestSec ?? 0));
  const ok = s.due === 0 && s.retrying === 0 && analyseFailed === 0 && oldestSec <= 600;
  ctx.facts.jobsAfterDrain = s.byKind;
  return {
    ok,
    detail: `drained in ${Date.now() - t0} ms; due ${s.due}, retrying ${s.retrying}, failed ${failed} (analysis ${analyseFailed}), reaped by a worker swap ${s.reaped}, queue_stale oldest ${oldestSec} s`,
    counts: { drainMs: Date.now() - t0, due: s.due, retrying: s.retrying, failed, analyseFailed, reapedBySwap: s.reaped, oldestSec },
  };
}

async function webHealthy(base: string, timeoutMs = 180_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(10_000) });
      if (r.status === 200) return true;
    } catch {
      // not up yet
    }
    await sleep(2_000);
  }
  return false;
}

/** `POST /api/internal/revalidate {v:1, tags:["catalog-version"]}` (INT-R, `x-internal-token`; loopback web only). */
export async function purgeCatalogue(base: string, env: Env, fetchImpl: typeof fetch = fetch): Promise<{ status: number; tags: number }> {
  if (!LOOPBACK_ORIGIN.test(base)) throw new LaunchGuardError("refusing: the catalogue purge targets the local web only");
  const token = env.INTERNAL_API_SECRET;
  if (!token) return { status: 0, tags: 0 };
  const r = await fetchImpl(`${base}/api/internal/revalidate`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-token": token },
    body: JSON.stringify({ v: 1, tags: ["catalog-version"] }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await r.json().catch(() => null)) as { data?: { revalidated?: unknown[] } } | null;
  return { status: r.status, tags: Array.isArray(body?.data?.revalidated) ? body.data.revalidated.length : 0 };
}

async function warmAndParity(ctx: RunContext): Promise<Outcome> {
  const base = ctx.opts.webBase ?? "";
  if (ctx.opts.webStart) {
    const h = await hook(ctx, ctx.opts.webStart, "web-start");
    if (!h.ok) return h;
  }
  if (!(await webHealthy(base))) return { ok: false, detail: "the local web did not answer /api/health with 200" };
  // The catalogue volumes sit in Next's Data Cache with `revalidate: false`: whatever the deployment cached before the
  // restore is served until a tag purge. backfill-all purges the catalogue steps' tags only with --revalidate-url (D-K3,
  // fixed in INTEGRATE-3), and the local web is not up during window step 9, so the rehearsal does the runbook's explicit
  // `catalog-version` purge of the new deployment here (after the domain move, before warm-cache).
  const purge = await purgeCatalogue(base, ctx.env);
  ctx.facts.catalogPurge = purge;
  if (purge.status !== 200) return { ok: false, detail: `catalogue purge answered ${purge.status}` };
  const warm = await runChild(tsx("scripts/launch/warm-cache.ts", "--base", base, "--clerk-dev"), WEB_DIR, ctx);
  const parityReport = path.join(ctx.opts.work, "reports", `${ctx.opts.label}-url-parity.json`);
  const inventory = path.join(ctx.opts.work, "url-inventory.json");
  const built = await runChild(tsx("scripts/launch/url-parity.ts", "inventory", "--local", "--base", base, "--out", inventory), WEB_DIR, ctx, { DATABASE_URL: ctx.targets.urls.new, DIRECT_URL: ctx.targets.urls.new });
  // The runbook's documented removals (launch.md (f), P13-D43): legends P8 hides (D8-15) are marked from the new
  // database, read-only, as the owner does before the parity check (verify-1 re-run N2: the rehearsal skipped it, so its
  // parity failed on exactly those URLs).
  const inv = built.rc === 0
    ? await runChild(tsx("scripts/launch/url-parity.ts", "removals", "--inventory", inventory), WEB_DIR, ctx, { DATABASE_URL: ctx.targets.urls.new, DIRECT_URL: ctx.targets.urls.new })
    : built;
  const check = inv.rc === 0
    ? await runChild(tsx("scripts/launch/url-parity.ts", "check", "--base", base, "--inventory", inventory, "--temporary-ok", "--clerk-dev", "--rate", "25", ...(ctx.opts.parityLimit > 0 ? ["--limit", String(ctx.opts.parityLimit)] : []), "--report", parityReport), WEB_DIR, ctx)
    : inv;
  const urlParity: Record<string, unknown> = { total: 0, failures: -1 };
  const j = readJson<{ total?: number; failures?: number; temporaryAccepted?: number; byGroup?: Record<string, Record<string, number>> }>(parityReport);
  if (j) {
    urlParity.total = Number(j.total ?? 0);
    urlParity.failures = Number(j.failures ?? -1);
    urlParity.temporaryAccepted = Number(j.temporaryAccepted ?? 0);
    urlParity.byGroup = j.byGroup ?? {};
  }
  urlParity.ok = check.rc === 0;
  ctx.facts.urlParity = urlParity;
  return { ok: warm.rc === 0 && check.rc === 0, detail: `warm-cache rc ${warm.rc}; url-parity inventory rc ${inv.rc}, check rc ${check.rc}: ${String(urlParity.total)} URLs, ${String(urlParity.failures)} failures`, counts: { warmRc: warm.rc, parityRc: check.rc } };
}

/** Encrypts the archive with the age recipient of `--age-identity`, then decrypts it with scripts/ops/age-decrypt.ts. */
async function archiveRoundTrip(ctx: RunContext): Promise<Outcome> {
  const identityFile = ctx.opts.ageIdentity ?? "";
  const identity = readFileSync(identityFile, "utf8").split("\n").find((l) => l.startsWith("AGE-SECRET-KEY-"))?.trim();
  if (!identity) return { ok: false, detail: "--age-identity holds no AGE-SECRET-KEY line" };
  const age = (await import("age-encryption")) as typeof import("age-encryption");
  const plainFile = path.join(ctx.opts.work, DUMP_FILES.full);
  const cipherFile = path.join(ctx.opts.work, DUMP_FILES.archive);
  const e = new age.Encrypter();
  e.addRecipient(await age.identityToRecipient(identity));
  const cipher = await e.encrypt(readFileSync(plainFile));
  writeFileSync(cipherFile, cipher, { mode: 0o600 });
  const cipherSha = createHash("sha256").update(cipher).digest("hex");
  const back = path.join(ctx.opts.work, "old-full.roundtrip.dump");
  if (existsSync(back)) rmSync(back);
  const r = await runChild(tsx("scripts/ops/age-decrypt.ts", "--identity", identityFile, "--in", cipherFile, "--out", back, "--sha256", cipherSha), REPO_ROOT, ctx);
  const same = r.rc === 0 && existsSync(back) && sha256File(back) === sha256File(plainFile);
  if (existsSync(back)) rmSync(back);
  return { ok: same, rc: r.rc, detail: `archive ${statSync(cipherFile).size} bytes encrypted; decrypt rc ${r.rc}; plaintext sha256 ${same ? "equal" : "DIFFERENT"}`, counts: { cipherBytes: statSync(cipherFile).size } };
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** What the tools' own reports say (numbers and booleans only, copied into the rehearsal report). */
function verifySummary(file: string): Record<string, number | boolean> | null {
  const j = readJson<{ ok?: boolean; tables?: Record<string, unknown>; failures?: unknown[]; sequencesOk?: boolean; billingDiffs?: unknown; orphans?: Record<string, number> }>(file);
  if (!j) return null;
  const orphans = Object.values(j.orphans ?? {}).reduce((s, n) => s + Number(n || 0), 0);
  const billing = Array.isArray(j.billingDiffs) ? j.billingDiffs.length : typeof j.billingDiffs === "number" ? j.billingDiffs : 0;
  return { ok: j.ok === true, tables: Object.keys(j.tables ?? {}).length, failures: (j.failures ?? []).length, sequencesOk: j.sequencesOk === true, orphans, billingDiffs: billing };
}

/**
 * Plan §12.4: the anomaly classes B1/B2 (P2's play-columns backfill) met on the legacy games, from its own
 * `[backfill] applied: {…}` line (numbers only: rows, players, truncated, mateFixed, colorUnknown, byMode).
 */
export function legacyShapes(log: string): Record<string, unknown> | null {
  const line = log.split("\n").reverse().find((l) => l.includes("[backfill] applied: {"));
  if (!line) return null;
  try {
    const j = JSON.parse(line.slice(line.indexOf("{"))) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(j)) {
      if (typeof v === "number") out[k] = v;
      else if (v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, n]) => typeof n === "number"));
    }
    return out;
  } catch {
    return null;
  }
}

function backfillSummary(file: string): Record<string, unknown> | null {
  const j = readJson<{ ok?: boolean; durationMs?: number; steps?: Record<string, { status?: string; count?: Record<string, number>; verify?: Record<string, number>; ms?: number }> }>(file);
  if (!j) return null;
  const steps: Record<string, unknown> = {};
  for (const [id, s] of Object.entries(j.steps ?? {})) {
    steps[id] = { status: s.status ?? "unknown", ...(s.count ? { count: s.count } : {}), ...(s.verify ? { verify: s.verify } : {}), ...(typeof s.ms === "number" ? { ms: s.ms } : {}) };
  }
  return { ok: j.ok === true, durationMs: j.durationMs ?? 0, steps };
}

/** Counts of a `pg_restore --list` listing (no row data). */
export function parseArchiveList(text: string): { entries: number; tableData: number; sequenceSets: number } {
  const lines = text.split("\n").filter((l) => /^\d+;/.test(l));
  return { entries: lines.length, tableData: lines.filter((l) => / TABLE DATA /.test(l)).length, sequenceSets: lines.filter((l) => / SEQUENCE SET /.test(l)).length };
}

/** `pg_restore --list` with the same command pg-tools uses, EPIPE-safe (the cross-check kept from defect D-K2, fixed in pg-tools by INTEGRATE-3). */
export function listSafely(file: string, env: Env): Promise<{ rc: number; text: string }> {
  const [cmd, ...pre] = pgTools(env).restore;
  return new Promise((resolve) => {
    if (!cmd) return resolve({ rc: 2, text: "" });
    const child = spawn(cmd, [...pre, "--list"], { env: { ...env } as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"] });
    let text = "";
    child.stdout.on("data", (b: Buffer) => (text += b.toString("utf8")));
    child.stdin.on("error", () => undefined); // pg_restore --list stops reading after the TOC: EPIPE is expected
    createReadStream(file).on("error", () => child.kill()).pipe(child.stdin);
    child.on("error", () => resolve({ rc: 127, text }));
    child.on("close", (code) => resolve({ rc: code ?? 1, text }));
  });
}

/**
 * Window step 2's check "pg_restore --list OK", through the runbook's command (`pg-tools.ts list`). When that crashes
 * with the D-K2 signature (an unhandled `write EPIPE`), the TOC is still checked, with an EPIPE-safe listing of the same
 * archive by the same pg_restore command, and the step says so (`knownDefect` count, detail): the check is never skipped.
 */
async function listArchive(ctx: RunContext, file: string): Promise<{ ok: boolean; counts: { entries: number; tableData: number; sequenceSets: number; knownDefectDK2: number }; note: string }> {
  const r = await runChild(tsx("scripts/launch/lib/pg-tools.ts", "list", "--in", file), WEB_DIR, ctx);
  const m = /list: (\d+) entries, (\d+) TABLE DATA, (\d+) SEQUENCE SET/.exec(r.tail);
  if (r.rc === 0 && m) return { ok: true, counts: { entries: Number(m[1]), tableData: Number(m[2]), sequenceSets: Number(m[3]), knownDefectDK2: 0 }, note: "pg-tools list ok" };
  if (!/write EPIPE/.test(r.tail)) return { ok: false, counts: { entries: 0, tableData: 0, sequenceSets: 0, knownDefectDK2: 0 }, note: `pg-tools list rc ${r.rc}` };
  const safe = await listSafely(file, ctx.env);
  appendFileSync(ctx.logFile, `\n[D-K2] pg-tools list crashed with EPIPE; EPIPE-safe pg_restore --list rc ${safe.rc}\n`);
  ((ctx.facts.knownDefects ??= []) as string[]).push("D-K2");
  const c = parseArchiveList(safe.text);
  return { ok: safe.rc === 0 && c.entries > 0, counts: { ...c, knownDefectDK2: 1 }, note: `pg-tools list crashed with EPIPE (defect D-K2); TOC checked by an EPIPE-safe pg_restore --list (rc ${safe.rc})` };
}

// ── Step implementations ────────────────────────────────────────────────────────────────────────────────────────

type Impl = (ctx: RunContext) => Promise<Outcome>;

const IMPL: Record<string, Impl> = {
  reset: resetDatabases,
  "old-build": (ctx) => command("old-build", ctx),
  "old-fingerprint": async (ctx) => {
    const fp = await fingerprint(ctx.targets.urls.old);
    writeFileSync(path.join(ctx.opts.work, FINGERPRINT_FILE), JSON.stringify(fp), { mode: 0o600 });
    ctx.facts.old = await tableCounts(ctx.targets.urls.old, COUNT_TABLES);
    return { ok: true, detail: `${Object.keys(fp).length} tables fingerprinted`, counts: { tables: Object.keys(fp).length } };
  },
  "old-probe": (ctx) => command("old-probe", ctx),
  "drift-old": async (ctx) => {
    const r = await command("drift-old", ctx, 0);
    if (r.rc !== 0 && r.rc !== 1) return { ...r, ok: false };
    ctx.drift = r.rc === 1;
    ctx.facts.drift = ctx.drift;
    return { ok: true, rc: r.rc, detail: ctx.drift ? "drift found: the window takes the transit path (§8.4)" : "no drift: data-only dump straight from the old database" };
  },
  "target-at-17": (ctx) => command("target-at-17", ctx),
  "roles-t3d": (ctx) => command("roles-t3d", ctx),
  "w2-dump-full": async (ctx) => {
    const r = await command("w2-dump-full", ctx);
    if (!r.ok) return r;
    const file = path.join(ctx.opts.work, DUMP_FILES.full);
    const l = await listArchive(ctx, file);
    const counts = { bytes: statSync(file).size, tocEntries: l.counts.entries, tableData: l.counts.tableData, knownDefectDK2: l.counts.knownDefectDK2 };
    ctx.facts.fullDump = counts;
    return { ok: l.ok && counts.tableData > 0, detail: `archive ${counts.bytes} bytes, ${counts.tocEntries} TOC entries, ${counts.tableData} TABLE DATA; ${l.note}`, counts };
  },
  "w2-archive": archiveRoundTrip,
  "w2-transit-restore": (ctx) => command("w2-transit-restore", ctx),
  "w2-transit-fixups": (ctx) => command("w2-transit-fixups", ctx),
  "w2-transit-drift": (ctx) => command("w2-transit-drift", ctx),
  "w2-dump-data": async (ctx) => {
    const r = await command("w2-dump-data", ctx);
    if (!r.ok) return r;
    const file = path.join(ctx.opts.work, DUMP_FILES.data);
    const l = await listArchive(ctx, file);
    const counts = { bytes: statSync(file).size, tableData: l.counts.tableData, sequenceSets: l.counts.sequenceSets, knownDefectDK2: l.counts.knownDefectDK2 };
    ctx.facts.dataDump = counts;
    return { ok: l.ok && counts.tableData > 0, detail: `data-only ${counts.bytes} bytes, ${counts.tableData} TABLE DATA, ${counts.sequenceSets} SEQUENCE SET; ${l.note}`, counts };
  },
  "w3-target-check": (ctx) => command("w3-target-check", ctx),
  "w3-snapshot-prelaunch": (ctx) => takeSnapshot(ctx, "prelaunch"),
  "w4-restore": (ctx) => command("w4-restore", ctx),
  "w5-verify-restored": async (ctx) => {
    const r = await command("w5-verify-restored", ctx);
    ctx.facts.verifyRestored = verifySummary(path.join(ctx.opts.work, "reports", `${ctx.opts.label}-restored.json`));
    return r;
  },
  "w6-confirm-c3": async (ctx) => {
    const pair = c3Folders();
    if (pair.length === 0) return { ok: true, detail: "no contract migration in the tree" };
    const yes = await scriptedYes(ctx, `apply the contract pair ${pair.join(", ")} to ${ctx.targets.server}/${ctx.targets.dbs.new}? (yes) `);
    return { ok: yes, detail: `contract pair confirmed (${pair.length} folders; scripted yes on loopback)`, counts: { folders: pair.length } };
  },
  "w7-migrate": async (ctx) => {
    const r = await command("w7-migrate", ctx);
    if (!r.ok) return r;
    return migrationStatus(ctx);
  },
  "w8-roles": (ctx) => command("w8-roles", ctx),
  "w8-check-grants": (ctx) => command("w8-check-grants", ctx),
  "w9-backfills": async (ctx) => {
    const r = await command("w9-backfills", ctx);
    ctx.facts.backfillsWindow = backfillSummary(path.join(ctx.opts.work, "reports", `${ctx.opts.label}-backfill-window.json`));
    ctx.facts.legacyShapes = legacyShapes(readFileSync(ctx.logFile, "utf8"));
    return r;
  },
  "w10-verify-upgraded": async (ctx) => {
    const r = await command("w10-verify-upgraded", ctx);
    ctx.facts.verifyUpgraded = verifySummary(path.join(ctx.opts.work, "reports", `${ctx.opts.label}-upgraded.json`));
    ctx.facts.new = await tableCounts(ctx.targets.urls.new, [...COUNT_TABLES, ...NEW_ONLY_TABLES]);
    return r;
  },
  "w10-old-untouched": compareFingerprint,
  "w11-snapshot-postlaunch": (ctx) => takeSnapshot(ctx, "postlaunch"),
  "w12-deploy-worker": async (ctx) => {
    const h = await hook(ctx, ctx.opts.workerStart, "worker-start");
    if (!h.ok) return h;
    const w = await workerReady(ctx);
    if (!w.ok || !ctx.opts.socketReady) return w;
    const sock = await serviceReady(ctx.opts.socketReady, "socket");
    return { ok: sock.ok, detail: `${w.detail}; ${sock.detail}`, counts: { workerReadyMs: w.counts?.readyMs ?? 0, socketReadyMs: sock.counts?.readyMs ?? -1 } };
  },
  "w12-seed-recurring": async (ctx) => {
    const r = await command("w12-seed-recurring", ctx);
    if (!r.ok) return r;
    return recurringRows(ctx);
  },
  "w16-reconcile": async (ctx) => {
    const r = await command("w16-reconcile", ctx);
    const s = backfillSummary(path.join(ctx.opts.work, "reports", `${ctx.opts.label}-reconcile-rerun.json`));
    ctx.facts.reconcileRerun = s;
    const step = (s?.steps as Record<string, { verify?: Record<string, number> }> | undefined)?.["reconcile-billing"];
    const diffs = step?.verify?.differences ?? -1;
    // Security review H1: 0 failed reads as well (lib/reconcile-gate.ts), not only 0 differences.
    const gate = reconcileGate(step?.verify);
    return { ...r, ok: r.ok && gate.ok, detail: `reconcile re-run: ${diffs} differences, ${step?.verify?.failedReads ?? "?"} failed reads` };
  },
  "a16-19-backfills": async (ctx) => {
    const r = await command("a16-19-backfills", ctx);
    ctx.facts.backfillsAfterOpen = backfillSummary(path.join(ctx.opts.work, "reports", `${ctx.opts.label}-backfill-after-open.json`));
    return r;
  },
  "a17-real-engine": realEnginePass,
  "a17-drain": async (ctx) => {
    const r = await drain(ctx);
    ctx.facts.analyses = await withDb(ctx.targets.urls.new, async (db) => {
      const a = await rows<{ fake: number; real: number }>(db, `SELECT count(*) FILTER (WHERE engine LIKE 'fake%')::int AS fake, count(*) FILTER (WHERE engine NOT LIKE 'fake%')::int AS real FROM game_analyses`);
      return { fakeEngine: a[0]?.fake ?? 0, realEngine: a[0]?.real ?? 0 };
    });
    ctx.facts.afterDrain = await tableCounts(ctx.targets.urls.new, ["users", "games", "game_players", "game_analyses", "import_runs", "linked_accounts", "audit_logs", "jobs"]);
    return r;
  },
  "a19-warm-parity": warmAndParity,

  // restore drill
  "rd-worker": async (ctx) => {
    const ready = await workerReady(ctx, 5_000);
    if (ready.ok) return ready;
    const h = await hook(ctx, ctx.opts.workerStart, "worker-start");
    return h.ok ? workerReady(ctx) : h;
  },
  "rd-backup": async (ctx) => {
    const since = new Date(Date.now() - 1_000);
    const r = await command("rd-backup", ctx);
    if (!r.ok) return r;
    const t0 = Date.now();
    let status = "";
    while (Date.now() - t0 < BUDGETS_MS.backup) {
      status = await withDb(ctx.targets.urls.new, async (db) => {
        const x = await rows<{ status: string }>(db, `SELECT status::text AS status FROM jobs WHERE kind = 'BACKUP' AND "dedupeKey" LIKE 'backup:manual:%' AND "createdAt" >= $1::timestamp ORDER BY id DESC LIMIT 1`, since.toISOString().replace("Z", ""));
        return x[0]?.status ?? "";
      });
      if (status === "DONE" || status === "FAILED") break;
      await sleep(2_000);
    }
    const ms = Date.now() - t0;
    ctx.facts.backupMs = ms;
    return { ok: status === "DONE" && ms <= BUDGETS_MS.backup, detail: `manual BACKUP ${status || "not found"} after ${ms} ms`, counts: { backupMs: ms, budgetMs: BUDGETS_MS.backup } };
  },
  "rd-object": async (ctx) => {
    const meta = await withDb(ctx.targets.urls.new, async (db) => {
      const x = await rows<{ meta: Record<string, unknown> }>(db, `SELECT meta FROM audit_logs WHERE action = 'backup.completed' ORDER BY id DESC LIMIT 1`);
      return x[0]?.meta ?? null;
    });
    if (!meta || typeof meta.key !== "string" || typeof meta.sha256 !== "string") return { ok: false, detail: "no backup.completed audit row with a key and sha256" };
    const file = path.join(ctx.opts.backupMirror ?? "", "replay-backups-dev", meta.key);
    const want = Number(meta.cipherBytes ?? -1);
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000 && !(existsSync(file) && statSync(file).size === want)) await sleep(1_000);
    if (!existsSync(file) || statSync(file).size !== want) return { ok: false, detail: "the mirrored backup object is missing or has the wrong size" };
    ctx.facts.backupObject = { file, sha256: meta.sha256 };
    const counts = { plainBytes: Number(meta.plainBytes ?? 0), cipherBytes: want, tocEntries: Number(meta.tocEntries ?? 0), tables: Number(meta.tables ?? 0) };
    ctx.facts.backup = counts;
    return { ok: counts.tables > 0 && counts.tocEntries > 0, detail: `object ${want} bytes, ${counts.tables} tables, ${counts.tocEntries} TOC entries`, counts };
  },
  "rd-drill": async (ctx) => {
    const obj = ctx.facts.backupObject as { file: string; sha256: string } | undefined;
    if (!obj) return { ok: false, detail: "no backup object" };
    const day = isoNow().slice(0, 10);
    const reports = path.join(ctx.opts.work, "reports");
    const r = await runChild(
      ["bash", "scripts/ops/restore-drill.sh", "--in", obj.file, "--identity", ctx.opts.identity ?? "", "--sha256", obj.sha256, "--date", day, "--target-env", "DRILL_DIRECT_URL", "--source-env", "PROD_DIRECT_URL", "--report-dir", reports, "--apply"],
      REPO_ROOT,
      ctx,
    );
    const v = verifySummary(path.join(reports, `restore-drill-${day}.json`));
    ctx.facts.drillVerify = v;
    ctx.facts.drillMs = r.ms;
    delete ctx.facts.backupObject;
    return { ok: r.rc === 0 && r.ms <= BUDGETS_MS.drill, rc: r.rc, detail: `restore-drill rc ${r.rc} in ${r.ms} ms; ${lastLine(r.tail, /drill|verify|tables/i)}`, counts: { drillMs: r.ms, budgetMs: BUDGETS_MS.drill } };
  },

  // rollback drill
  "r4-worker-stop": (ctx) => hook(ctx, ctx.opts.workerStop, "worker-stop"),
  "r4-corrupt": async (ctx) => {
    const n = await withDb(ctx.targets.urls.new, async (db) => {
      const a = await db.$executeRawUnsafe(`DELETE FROM game_players WHERE ctid IN (SELECT ctid FROM game_players ORDER BY "gameId" DESC LIMIT 25)`);
      const b = await db.$executeRawUnsafe(`DELETE FROM linked_accounts WHERE id IN (SELECT id FROM linked_accounts ORDER BY id LIMIT 5)`);
      return { gamePlayers: a, linkedAccounts: b };
    });
    return { ok: n.gamePlayers > 0 && n.linkedAccounts > 0, detail: `deleted ${n.gamePlayers} game_players and ${n.linkedAccounts} linked_accounts rows`, counts: n };
  },
  "r4-detect": (ctx) => command("r4-detect", ctx, 1),
  "r4-restore": (ctx) => restoreSnapshot(ctx, "postlaunch"),
  "r4-verify": (ctx) => command("r4-verify", ctx),
  "r4-check-grants": (ctx) => command("r4-check-grants", ctx),
  "r4-redeploy": async (ctx) => {
    const h = await hook(ctx, ctx.opts.workerStart, "worker-start");
    if (!h.ok) return h;
    const ready = await workerReady(ctx);
    if (!ready.ok) return ready;
    const r = await command("r4-redeploy", ctx);
    if (!r.ok) return r;
    return recurringRows(ctx);
  },
  "r0-abort": (ctx) => hook(ctx, ctx.opts.workerStop, "worker-stop"),
  "r0-old-untouched": compareFingerprint,
  "r0-restore": (ctx) => restoreSnapshot(ctx, "prelaunch"),
  "r0-target-check": (ctx) => command("r0-target-check", ctx),
  "r0-retry": async (ctx) => {
    const r = await command("r0-retry", ctx);
    if (!r.ok) return r;
    const v = await runChild(tsx("scripts/launch/verify-counts.ts", "--stage", "restored", "--label", `${ctx.opts.label}-r0-retry`, "--report-dir", path.join(ctx.opts.work, "reports")), WEB_DIR, ctx);
    return { ok: v.rc === 0, rc: v.rc, detail: `retry: restore ok, verify-counts restored rc ${v.rc}` };
  },
};

/** Whether a conditional step applies, and why not. */
function applies(step: StepMeta, ctx: RunContext): string | null {
  switch (step.when) {
    case "drift": return ctx.drift ? null : "no drift: no transit path";
    case "archive": return ctx.opts.ageIdentity ? null : "no --age-identity";
    case "stockfish": return ctx.opts.stockfishGames > 0 ? null : "no --stockfish-games";
    case "web": return ctx.opts.webBase ? null : "no --web-base";
    default: return null;
  }
}

// ── The runner ──────────────────────────────────────────────────────────────────────────────────────────────────

export async function rehearse(opts: RehearsalOptions, env: Env, log: (s: string) => void): Promise<{ code: number; results: StepResult[]; reportPath: string }> {
  const targets = resolveTargets(env);
  for (const [k, v] of [["ANALYSIS_WORKER_URL", env.ANALYSIS_WORKER_URL]] as const) {
    if (v && !LOOPBACK_ORIGIN.test(v.replace(/\/+$/, ""))) throw new LaunchGuardError(`refusing: ${k} is not a loopback origin`);
  }
  mkdirSync(path.join(opts.work, "reports"), { recursive: true, mode: 0o700 });
  const logFile = path.join(opts.work, `${opts.label}.log`);
  writeFileSync(logFile, `rehearse-local ${opts.mode} ${opts.label} ${isoNow()} on ${targets.server}\n`, { mode: 0o600 });
  // `run` fixes the path from the drift step; the drills read it from the run's dumps.
  const ctx: RunContext = { opts, targets, env, log, logFile, drift: false, facts: {} };
  const steps = stepsFor(opts.mode);
  const results: StepResult[] = [];
  const t0 = Date.now();
  let failed = false;
  for (const step of steps) {
    const base = { id: step.id, window: step.window };
    if (failed) {
      results.push({ ...base, status: "not-reached", ok: false, startedAt: null, durationMs: 0, rc: null, detail: null });
      continue;
    }
    const skip = applies(step, ctx);
    if (skip) {
      results.push({ ...base, status: "skipped", ok: true, startedAt: null, durationMs: 0, rc: null, detail: skip });
      log(`  -  ${step.id.padEnd(24)} skipped (${skip})`);
      continue;
    }
    const impl = IMPL[step.id];
    if (!impl) throw new Error(`step ${step.id} has no implementation`);
    const startedAt = isoNow();
    const s0 = Date.now();
    let out: Outcome;
    try {
      out = await impl(ctx);
    } catch (err) {
      out = { ok: false, detail: safeText(redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))) };
    }
    const durationMs = Date.now() - s0;
    const r: StepResult = { ...base, status: out.ok ? "ok" : "failed", ok: out.ok, startedAt, durationMs, rc: out.rc ?? null, detail: out.detail ? scrubPaths(out.detail, opts.work) : null };
    if (out.counts) r.counts = out.counts;
    results.push(r);
    log(`  ${out.ok ? "ok" : "XX"} ${step.id.padEnd(24)} ${String(durationMs).padStart(7)} ms  ${r.detail ?? ""}`);
    if (!out.ok) failed = true;
  }
  const totalMs = Date.now() - t0;
  const report = buildReport(opts, results, ctx.facts, totalMs);
  const reportPath = writeRehearsalReport(opts.reportDir, opts.label, report);
  log(`${failed ? "FAILED" : "PASSED"} ${opts.mode} ${opts.label} in ${(totalMs / 1000).toFixed(1)} s; report ${path.relative(REPO_ROOT, reportPath)}; log ${path.basename(logFile)} in --work`);
  return { code: failed ? 1 : 0, results, reportPath };
}

/** A detail line for the report: local paths become `work/…`, `repo/…` or `~/…` (no user name), then the safe shape. */
export function scrubPaths(text: string, work: string, home: string = homedir()): string {
  let t = text;
  for (const [from, to] of [[work, "work"], [REPO_ROOT, "repo"], [home, "~"]] as const) if (from) t = t.split(from).join(to);
  return safeText(t.replace(/(\.\.\/)+\.config\/\S*/g, "(a path outside the repository)"));
}

export function buildReport(opts: Pick<RehearsalOptions, "mode" | "label">, results: readonly StepResult[], facts: Record<string, unknown>, totalMs: number): Record<string, unknown> {
  const ok = results.every((r) => r.ok);
  const steps = results.map((r) => ({ ...r }));
  const common = { label: opts.label, at: isoNow(), mode: opts.mode, data: "synthetic", result: ok ? "pass" : "fail", ok, durationMs: totalMs };
  const f = { ...facts };
  delete f.backupObject;
  if (opts.mode === "run") {
    const w = windowTiming(results);
    return {
      rehearsal: "R0-local",
      ...common,
      variant: readVariant(),
      window: { steps2to11Ms: w.stepsMs, wall2to11Ms: w.wallMs, budgetMs: BUDGETS_MS.window2to11, withinBudget: w.wallMs <= BUDGETS_MS.window2to11 },
      steps,
      counts: { old: f.old ?? null, new: f.new ?? null, fullDump: f.fullDump ?? null, dataDump: f.dataDump ?? null, afterDrain: f.afterDrain ?? null, jobsAfterDrain: f.jobsAfterDrain ?? null, analyses: f.analyses ?? null },
      drift: f.drift ?? null,
      knownDefectLabels: f.knownDefects ?? [],
      legacyShapes: f.legacyShapes ?? null,
      verify: { restored: f.verifyRestored ?? null, upgraded: f.verifyUpgraded ?? null },
      backfills: { window: f.backfillsWindow ?? null, reconcileRerun: f.reconcileRerun ?? null, afterOpen: f.backfillsAfterOpen ?? null },
      drills: [],
      k6: null,
      urlParity: f.urlParity ?? null,
      catalogPurge: f.catalogPurge ?? null,
    };
  }
  const byId = (id: string) => results.find((r) => r.id === id);
  const sum = (ids: readonly string[]) => ids.reduce((s, id) => s + (byId(id)?.durationMs ?? 0), 0);
  if (opts.mode === "rollback-drill") {
    const r4 = sum(["r4-worker-stop", "r4-corrupt", "r4-detect", "r4-restore", "r4-verify", "r4-check-grants", "r4-redeploy"]);
    const r0 = sum(["r0-abort", "r0-old-untouched"]);
    const r0Restore = sum(["r0-restore", "r0-target-check"]);
    return {
      rehearsal: "drill-local",
      ...common,
      steps,
      drills: [
        { id: "R4", durationMs: r4, budgetMs: BUDGETS_MS.r4, withinBudget: r4 <= BUDGETS_MS.r4, restoreMs: byId("r4-restore")?.durationMs ?? 0, ok: ["r4-worker-stop", "r4-corrupt", "r4-detect", "r4-restore", "r4-verify", "r4-check-grants", "r4-redeploy"].every((id) => byId(id)?.ok) },
        { id: "R0", durationMs: r0, budgetMs: BUDGETS_MS.r0, withinBudget: r0 <= BUDGETS_MS.r0, ok: ["r0-abort", "r0-old-untouched"].every((id) => byId(id)?.ok) },
        { id: "D-neon", durationMs: r0Restore, budgetMs: BUDGETS_MS.snapshotRestore, withinBudget: r0Restore <= BUDGETS_MS.snapshotRestore, ok: ["r0-restore", "r0-target-check", "r0-retry"].every((id) => byId(id)?.ok) },
      ],
    };
  }
  const drillMs = Number(f.drillMs ?? 0);
  const backupMs = Number(f.backupMs ?? 0);
  return {
    rehearsal: "drill-local",
    ...common,
    steps,
    backup: f.backup ?? null,
    verify: f.drillVerify ?? null,
    drills: [
      { id: "backup", durationMs: backupMs, budgetMs: BUDGETS_MS.backup, withinBudget: backupMs > 0 && backupMs <= BUDGETS_MS.backup },
      { id: "restore-drill", durationMs: drillMs, budgetMs: BUDGETS_MS.drill, withinBudget: drillMs > 0 && drillMs <= BUDGETS_MS.drill },
    ],
  };
}

function readVariant(): string {
  const j = readJson<{ variant?: string }>(path.join(REPO_ROOT, "launch/variant.json"));
  return typeof j?.variant === "string" ? j.variant : "unknown";
}

/** Prints the step table of a mode (window step, writes, confirm, condition). */
export function describeSteps(mode: Mode): string {
  return stepsFor(mode)
    .map((s) => `${(s.window === null ? "-" : String(s.window)).padStart(2)}  ${s.id.padEnd(24)} ${s.writes.padEnd(7)} ${s.confirm ? "confirm" : "       "} ${s.when ? `[${s.when}]` : ""}  ${s.title}`)
    .join("\n");
}

async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === "steps") {
    const mode = (argv[1] ?? "run") as Mode;
    if (!MODES.includes(mode)) {
      console.error(`rehearse-local: steps takes one of ${MODES.join(", ")}`);
      return 2;
    }
    console.log(describeSteps(mode));
    return 0;
  }
  let opts: RehearsalOptions;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`rehearse-local: ${(e as Error).message}`);
    return 2;
  }
  const { code } = await rehearse(opts, process.env, (s) => console.log(s));
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`rehearse-local failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError || err instanceof RehearsalUsageError ? 2 : 1);
    },
  );
}
