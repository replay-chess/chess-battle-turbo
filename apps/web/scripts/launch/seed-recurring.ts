/**
 * Seeds the worker's recurring rows (phase-13 plan §7.6, §8.3 window step 12; interface check N9).
 *
 *   pnpm --filter web exec tsx scripts/launch/seed-recurring.ts                       # dry run: prints the rows
 *   pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --apply               # inserts them, then kicks
 *   pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --apply --backup-now  # + a manual BACKUP due now
 *   options: --url-env NAME (default PROD_DIRECT_URL), --no-kick, --i-am-in-the-window (a Neon host, launch guard)
 *
 * Rows (all `ON CONFLICT ("dedupeKey") DO NOTHING`, so a re-run, or a worker boot that already planned them, changes
 * nothing):
 *   - the first HOUSEKEEPING row, `housekeeping:<day>` at the next 21:00 UTC (today's when it is not yet 21:00);
 *   - the first BACKUP row, `backup:<day>` at the same minute (the worker runs it only with BACKUP_ENABLED; on a
 *     worker with it off the row ends DONE `skipped: "disabled"`);
 *   - with `--backup-now`: a manual BACKUP `backup:manual:<yyyymmddThhmmssZ>` due now (payload `manual: true`), the
 *     worker CLI the plan names does not exist (N9). It runs even with BACKUP_ENABLED off, under that worker's
 *     BACKUP_PREFIX (neon/dev outside production), and plans no next row.
 * Then ONE signed kick (kid `webwk`, the web's worker-only key; reason `cron_backstop`, kinds HOUSEKEEPING + BACKUP,
 * `runAt` the earliest row) so both lanes set their sleep (or drain at once for --backup-now). The first night then
 * never depends on a boot path.
 *
 * Guards: the database URL comes from a NAMED variable and passes the launch guard (lib/guard.ts: loopback, or a host
 * listed in LAUNCH_ALLOWED_HOSTS; a Neon host also needs `--i-am-in-the-window`); the kick target ANALYSIS_WORKER_URL
 * must be loopback, or listed in LAUNCH_ALLOWED_HOSTS with the same flag. Nothing is printed but host:port/db, kinds,
 * keys and times. Exit 0 ok, 1 failure (a kick that failed included), 2 usage or a refused target.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signInternal, WEB_TO_WORKER_KID, parseKeyRing } from "@repo/contracts/internal/auth";
import {
  backupDedupeKey,
  housekeepingDedupeKey,
  JOB_MAX_ATTEMPTS,
  JOB_PRIORITY,
  manualBackupDedupeKey,
  type JobKind,
} from "@repo/contracts/internal/jobs";
import { KICK_PATH, KICK_TIMEOUT_MS, KickBodyV1 } from "@repo/contracts/internal/kick";
import { enqueueJob, type EnqueueJobInput } from "@repo/db/jobs";
import { allowedHosts, assertDbTargetAllowed, describeDbTarget, isLoopbackHost, LaunchGuardError, WINDOW_CONSENT_FLAG } from "./lib/guard";

/** HOUSEKEEPING and BACKUP run at this UTC hour (P3-D22, P13 D9). */
export const RECURRING_HOUR_UTC = 21;
const DAY_MS = 86_400_000;

/** What the inserts need of a Prisma client (or a transaction client). */
export type SqlClient = Parameters<typeof enqueueJob>[0];

export type SeedRow = EnqueueJobInput & { kind: JobKind; dedupeKey: string; runAt: Date };

function isoDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The next 21:00 UTC at or after `now` (today's when it is not past). */
export function firstRunAt(now: Date): Date {
  const today = new Date(`${isoDay(now)}T${String(RECURRING_HOUR_UTC).padStart(2, "0")}:00:00.000Z`);
  return today.getTime() >= now.getTime() ? today : new Date(today.getTime() + DAY_MS);
}

/** The rows the script inserts, in order. */
export function plannedRows(now: Date, opts: { backupNow?: boolean } = {}): SeedRow[] {
  const at = firstRunAt(now);
  const day = isoDay(at);
  const rows: SeedRow[] = [
    {
      kind: "HOUSEKEEPING",
      priority: JOB_PRIORITY.HOUSEKEEPING,
      payload: { v: 1, day },
      dedupeKey: housekeepingDedupeKey(day),
      runAt: at,
      maxAttempts: JOB_MAX_ATTEMPTS.HOUSEKEEPING,
    },
    {
      kind: "BACKUP",
      priority: JOB_PRIORITY.HOUSEKEEPING,
      payload: { v: 1, day },
      dedupeKey: backupDedupeKey(day),
      runAt: at,
      maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
    },
  ];
  if (opts.backupNow) {
    rows.push({
      kind: "BACKUP",
      priority: JOB_PRIORITY.HOUSEKEEPING,
      payload: { v: 1, day: isoDay(now), manual: true },
      dedupeKey: manualBackupDedupeKey(now),
      runAt: now,
      maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
    });
  }
  return rows;
}

export interface SeedResult {
  rows: { kind: JobKind; dedupeKey: string; runAt: string; created: boolean }[];
}

/** Inserts the rows (`keep`: an existing row is left alone and reported `created: false`). */
export async function seedRecurring(db: SqlClient, now: Date, opts: { backupNow?: boolean } = {}): Promise<SeedResult> {
  const out: SeedResult["rows"] = [];
  for (const row of plannedRows(now, opts)) {
    const job = await enqueueJob(db, { ...row, onConflict: "keep" });
    out.push({ kind: row.kind, dedupeKey: row.dedupeKey, runAt: row.runAt.toISOString(), created: job?.created === true });
  }
  return { rows: out };
}

/** The one kick after the inserts: both kinds, the earliest runAt. */
export function kickBody(rows: readonly Pick<SeedRow, "kind" | "runAt">[]): KickBodyV1 {
  const kinds = [...new Set(rows.map((r) => r.kind))];
  const earliest = Math.min(...rows.map((r) => r.runAt.getTime()));
  return KickBodyV1.parse({ v: 1, reason: "cron_backstop", kinds, runAt: new Date(earliest).toISOString() });
}

type Env = Readonly<Record<string, string | undefined>>;

/** The worker origin the kick may go to: loopback, or listed in LAUNCH_ALLOWED_HOSTS with the window flag. */
export function assertKickTarget(origin: string, env: Env, argv: readonly string[]): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new LaunchGuardError("ANALYSIS_WORKER_URL does not parse (value not printed)");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new LaunchGuardError("ANALYSIS_WORKER_URL must be http(s)");
  const host = url.hostname.toLowerCase();
  if (isLoopbackHost(host)) return host;
  if (!allowedHosts(env.LAUNCH_ALLOWED_HOSTS).includes(host)) {
    throw new LaunchGuardError(`the worker host ${host} is not loopback and not in LAUNCH_ALLOWED_HOSTS`);
  }
  if (!argv.includes(WINDOW_CONSENT_FLAG)) throw new LaunchGuardError(`kicking ${host} needs ${WINDOW_CONSENT_FLAG}`);
  if (url.protocol !== "https:") throw new LaunchGuardError("a remote worker is kicked over https only");
  return host;
}

export type KickOutcome = { ok: true; status: number } | { ok: false; reason: string; status?: number };

/** One signed POST of the kick (kid `webwk`); never throws, never prints a key. */
export async function sendKick(
  origin: string,
  body: KickBodyV1,
  env: Env,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<KickOutcome> {
  let keys;
  try {
    keys = parseKeyRing(env.INTERNAL_API_SECRET);
  } catch {
    return { ok: false, reason: "INTERNAL_API_SECRET is unset or malformed" };
  }
  if (!keys.keys.has(WEB_TO_WORKER_KID)) return { ok: false, reason: `INTERNAL_API_SECRET has no ${WEB_TO_WORKER_KID} key` };
  const text = JSON.stringify(body);
  const headers = { ...signInternal({ keys, method: "POST", path: KICK_PATH, body: text, nowMs, kid: WEB_TO_WORKER_KID }), "content-type": "application/json" };
  try {
    const res = await fetchImpl(`${origin.replace(/\/+$/, "")}${KICK_PATH}`, {
      method: "POST",
      headers,
      body: text,
      signal: AbortSignal.timeout(KICK_TIMEOUT_MS * 5),
    });
    await res.arrayBuffer().catch(() => undefined);
    return res.ok ? { ok: true, status: res.status } : { ok: false, reason: "http_error", status: res.status };
  } catch (err) {
    return { ok: false, reason: `network (${err instanceof Error ? err.name : "unknown"})` };
  }
}

export interface Args {
  apply: boolean;
  backupNow: boolean;
  kick: boolean;
  urlEnv: string;
}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { apply: false, backupNow: false, kick: true, urlEnv: "PROD_DIRECT_URL" };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i]!;
    if (v === "--apply") a.apply = true;
    else if (v === "--backup-now") a.backupNow = true;
    else if (v === "--no-kick") a.kick = false;
    else if (v === WINDOW_CONSENT_FLAG) continue;
    else if (v === "--url-env") {
      const name = argv[++i];
      if (!name || !/^[A-Z][A-Z0-9_]{0,63}$/.test(name)) throw new LaunchGuardError("--url-env needs an environment variable name");
      a.urlEnv = name;
    } else throw new LaunchGuardError(`unknown option ${v.slice(0, 40)}`);
  }
  return a;
}

export async function main(argv: readonly string[], env: Env = process.env, log: (s: string) => void = console.log): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    log(`seed-recurring: ${(e as Error).message}`);
    return 2;
  }
  const url = env[args.urlEnv];
  let target: string;
  let kickOrigin: string | null = null;
  try {
    assertDbTargetAllowed(url, { env, argv, lists: ["LAUNCH_ALLOWED_HOSTS"], label: args.urlEnv });
    target = describeDbTarget(url!, args.urlEnv);
    if (args.kick) {
      const origin = env.ANALYSIS_WORKER_URL?.trim();
      if (!origin) throw new LaunchGuardError("ANALYSIS_WORKER_URL is not set (or pass --no-kick)");
      assertKickTarget(origin, env, argv);
      kickOrigin = origin;
    }
  } catch (e) {
    log(`seed-recurring: refused: ${(e as Error).message}`);
    return 2;
  }
  const now = new Date();
  const rows = plannedRows(now, { backupNow: args.backupNow });
  log(`seed-recurring ${args.apply ? "APPLY" : "dry run"} on ${target}`);
  for (const r of rows) log(`  ${r.kind.padEnd(12)} ${r.dedupeKey.padEnd(34)} runAt ${r.runAt.toISOString()}`);
  if (!args.apply) {
    log("dry run: nothing written (pass --apply)");
    return 0;
  }
  const { PrismaClient } = await import("@repo/db");
  const prisma = new PrismaClient({ datasourceUrl: url! });
  let result: SeedResult;
  try {
    result = await seedRecurring(prisma, now, { backupNow: args.backupNow });
  } finally {
    await prisma.$disconnect();
  }
  for (const r of result.rows) log(`  ${r.created ? "inserted" : "kept    "} ${r.dedupeKey}`);
  if (!kickOrigin) return 0;
  const kick = await sendKick(kickOrigin, kickBody(rows), env);
  log(kick.ok ? `kicked the worker (${kick.status})` : `kick failed: ${kick.reason}${kick.ok === false && kick.status ? ` (${kick.status})` : ""}`);
  return kick.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`seed-recurring failed: ${err instanceof Error ? err.name : "error"}`);
      process.exit(1);
    },
  );
}
