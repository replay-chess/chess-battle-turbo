/**
 * The worker throughput run of the pre-launch capacity runs (phase-13 plan §9.5 `analysis-throughput`; verify-1
 * plan-completeness F4): 200 fixture games at JOB_PRIORITY.BACKLOG, then 5 just-finished games at GAME_ENDED (80: they
 * must overtake the backlog, P3-D7), analysed by the RUNNING worker of the target; measured from the database.
 *
 *   pnpm exec tsx perf/analysis/enqueue.ts                                   # dry run: target and counts
 *   pnpm exec tsx perf/analysis/enqueue.ts --apply [--backlog 200] [--game-ended 5] [--timeout-min 120] [--out <file>]
 *   R#2 (owner, the production worker box serving rehearsal-2):
 *   REHEARSAL_DIRECT_URL=<rehearsal-2 direct URL> LAUNCH_ALLOWED_HOSTS=<its host> \
 *     pnpm exec tsx perf/analysis/enqueue.ts --apply --rehearsal --i-am-in-the-window
 *
 * Steps: the bench member and its games (packages/db/seed/bench.ts `runBenchSeed`: real Lichess oracle games and seeded
 * 60-ply games, tag `bench`), reset to "never analysed", enqueue the backlog in one batch (reason `backfill`), then the
 * GAME_ENDED games with `completedAt` = now (reason `bot_end`, so the worker records `readyMs` = completedAt → done).
 * The worker has no polling loop (P3-D22): after each enqueue one signed kick (`POST /internal/analysis/kick`, kid
 * `opswk`, else `webwk`, from INTERNAL_API_SECRET) to ANALYSIS_WORKER_URL (loopback, or the rehearsal lane's host:
 * the worker behind the prod box's Caddy). Then every POLL_MS one read of their state until all are done or failed
 * (or the timeout).
 *
 * Report (JSON, --out; default perf/results/p13-analysis-throughput-<sha>.json): games per hour over the whole run, the
 * GAME_ENDED games' `readyMs` p95 (worker.review_ready_ms, the plan's "complete ≤ 22 s") and their queue pickup p95
 * (jobs.startedAt − createdAt: the floor of "first badges ≤ 3 s"; the badges themselves are the Sentry metric
 * `worker.review_ready_ms` and the review page during the run). Gates (exit 1): ≥ 150 games/hour, readyMs p95 ≤ 22 s,
 * pickup p95 ≤ 3 s, no failed game. Targets: loopback always; a remote database only through the rehearsal guard
 * (apps/web/scripts/launch/lib/rehearsal-target.ts: --rehearsal, LAUNCH_ALLOWED_HOSTS, the window flag on Neon, and
 * never a database that has opened). Prints counts and hosts only.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OPS_TO_WORKER_KID, parseKeyRing, signInternal, WEB_TO_WORKER_KID } from "../../packages/contracts/src/internal/auth.ts";
import { JOB_PRIORITY } from "../../packages/contracts/src/internal/jobs.ts";
import { KICK_PATH } from "../../packages/contracts/src/internal/kick.ts";
import { PrismaClient, Prisma } from "../../packages/db/src/index.ts";
import { enqueueAnalysisSql } from "../../packages/db/src/jobs.ts";
import { BENCH_SEED_TAG, runBenchSeed } from "../../packages/db/seed/bench.ts";
import { assertNotLive, assertRehearsalDb, assertRehearsalSocket } from "../../apps/web/scripts/launch/lib/rehearsal-target.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const POLL_MS = 10_000;
export const GATE = { gamesPerHourMin: 150, readyP95MaxMs: 22_000, pickupP95MaxMs: 3_000 } as const;

export interface EnqueueArgs {
  apply: boolean;
  backlog: number;
  gameEnded: number;
  timeoutMin: number;
  out: string | null;
  targetEnv: string;
}

export function parseArgs(argv: readonly string[]): EnqueueArgs {
  const a: EnqueueArgs = { apply: false, backlog: 200, gameEnded: 5, timeoutMin: 120, out: null, targetEnv: "REHEARSAL_DIRECT_URL" };
  const int = (v: string | undefined, name: string, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number ${min}..${max}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x === "--apply") a.apply = true;
    else if (x === "--backlog") a.backlog = int(argv[++i], "--backlog", 1, 1000);
    else if (x === "--game-ended") a.gameEnded = int(argv[++i], "--game-ended", 1, 50);
    else if (x === "--timeout-min") a.timeoutMin = int(argv[++i], "--timeout-min", 1, 600);
    else if (x === "--out") a.out = argv[++i] ?? null;
    else if (x === "--target-env") a.targetEnv = argv[++i] ?? "";
    else if (x === "--rehearsal" || x === "--i-am-in-the-window") continue;
    else throw new Error(`unknown argument ${x}`);
  }
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(a.targetEnv)) throw new Error("--target-env needs an environment variable name");
  return a;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}

export interface ThroughputReport {
  scenario: "analysis-throughput";
  target: string;
  backlog: number;
  gameEnded: number;
  done: number;
  failed: number;
  elapsedMs: number;
  gamesPerHour: number | null;
  readyMsP95: number | null;
  pickupMsP95: number | null;
  gameEndedOvertook: boolean;
  gates: { name: string; ok: boolean; value: number | null; limit: number }[];
  ok: boolean;
}

/** Pure: the report from the measured rows. */
export function summarise(input: {
  target: string;
  backlog: number;
  gameEnded: number;
  rows: { priority: number; status: string; createdMs: number; startedMs: number | null; finishedMs: number | null; readyMs: number | null }[];
  startedMs: number;
}): ThroughputReport {
  const done = input.rows.filter((r) => r.status === "DONE");
  const failed = input.rows.filter((r) => r.status === "FAILED").length;
  const lastFinish = Math.max(input.startedMs, ...done.map((r) => r.finishedMs ?? input.startedMs));
  const elapsedMs = lastFinish - input.startedMs;
  const gamesPerHour = done.length > 0 && elapsedMs > 0 ? Math.round((done.length / elapsedMs) * 3_600_000) : null;
  const ended = input.rows.filter((r) => r.priority === JOB_PRIORITY.GAME_ENDED);
  const readyMsP95 = percentile(ended.flatMap((r) => (r.readyMs === null ? [] : [r.readyMs])), 95);
  const pickupMsP95 = percentile(ended.flatMap((r) => (r.startedMs === null ? [] : [r.startedMs - r.createdMs])), 95);
  // Every GAME_ENDED game finished before the backlog's last one: the priority held under load.
  const backlogLast = Math.max(0, ...input.rows.filter((r) => r.priority === JOB_PRIORITY.BACKLOG).map((r) => r.finishedMs ?? 0));
  const gameEndedOvertook = ended.length > 0 && ended.every((r) => r.finishedMs !== null && r.finishedMs <= backlogLast);
  const gates = [
    { name: "games per hour", ok: gamesPerHour !== null && gamesPerHour >= GATE.gamesPerHourMin, value: gamesPerHour, limit: GATE.gamesPerHourMin },
    { name: "GAME_ENDED readyMs p95", ok: readyMsP95 !== null && readyMsP95 <= GATE.readyP95MaxMs, value: readyMsP95, limit: GATE.readyP95MaxMs },
    { name: "GAME_ENDED pickup p95", ok: pickupMsP95 !== null && pickupMsP95 <= GATE.pickupP95MaxMs, value: pickupMsP95, limit: GATE.pickupP95MaxMs },
    { name: "failed games", ok: failed === 0, value: failed, limit: 0 },
  ];
  return {
    scenario: "analysis-throughput",
    target: input.target,
    backlog: input.backlog,
    gameEnded: input.gameEnded,
    done: done.length,
    failed,
    elapsedMs,
    gamesPerHour,
    readyMsP95,
    pickupMsP95,
    gameEndedOvertook,
    gates,
    ok: gates.every((g) => g.ok) && done.length + failed === input.rows.length,
  };
}

type Db = PrismaClient;

/** One signed kick to the worker (its loop is kick-driven). Returns the HTTP status. */
async function kick(workerUrl: string, secret: string | undefined, reason: "backfill" | "bot_end"): Promise<number> {
  const keys = parseKeyRing(secret);
  const kid = keys.keys.has(OPS_TO_WORKER_KID) ? OPS_TO_WORKER_KID : keys.keys.has(WEB_TO_WORKER_KID) ? WEB_TO_WORKER_KID : null;
  if (!kid) throw new Error(`INTERNAL_API_SECRET has no ${OPS_TO_WORKER_KID} or ${WEB_TO_WORKER_KID} key`);
  const body = JSON.stringify({ v: 1, reason, kinds: ["ANALYZE_GAME"] });
  const headers = { ...signInternal({ keys, kid, method: "POST", path: KICK_PATH, body, nowMs: Date.now() }), "content-type": "application/json" };
  const res = await fetch(`${workerUrl.replace(/\/+$/, "")}${KICK_PATH}`, { method: "POST", headers, body, signal: AbortSignal.timeout(10_000) });
  return res.status;
}

async function benchGames(db: Db, n: number): Promise<{ id: bigint; ref: string }[]> {
  return db.$queryRawUnsafe<{ id: bigint; ref: string }[]>(
    `SELECT id, "referenceId" AS ref FROM games WHERE "gameData"->>'p3Seed' = $1 AND status = 'COMPLETED' ORDER BY "completedAt", id LIMIT $2`,
    BENCH_SEED_TAG,
    n,
  );
}

async function reset(db: Db, ids: readonly bigint[]): Promise<void> {
  const list = ids.map(String);
  await db.$transaction([
    db.$executeRawUnsafe(`DELETE FROM player_reviews WHERE "gameId" = ANY($1::bigint[])`, list),
    db.$executeRawUnsafe(`DELETE FROM game_analyses WHERE "gameId" = ANY($1::bigint[])`, list),
    db.$executeRawUnsafe(`DELETE FROM jobs WHERE "dedupeKey" = ANY($1::text[])`, list.map((id) => `analyze:${id}`)),
    db.$executeRawUnsafe(`UPDATE games SET "analysisStatus" = 'NONE', "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ANY($1::bigint[])`, list),
  ]);
}

async function measured(db: Db, ids: readonly bigint[]) {
  return db.$queryRawUnsafe<{ priority: number; status: string; createdMs: number; startedMs: number | null; finishedMs: number | null; readyMs: number | null }[]>(
    `SELECT j.priority::int AS priority, j.status::text AS status,
            (extract(epoch FROM j."createdAt") * 1000)::float8 AS "createdMs",
            (extract(epoch FROM j."startedAt") * 1000)::float8 AS "startedMs",
            (extract(epoch FROM j."finishedAt") * 1000)::float8 AS "finishedMs",
            ga."readyMs" AS "readyMs"
       FROM jobs j LEFT JOIN game_analyses ga ON ga."gameId" = j."gameId"
      WHERE j."dedupeKey" = ANY($1::text[])`,
    ids.map((id) => `analyze:${id}`),
  );
}

export async function main(argv: readonly string[] = process.argv.slice(2), env: Record<string, string | undefined> = process.env, log = (s: string) => console.log(s)): Promise<number> {
  let args: EnqueueArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    log(`enqueue: ${(e as Error).message}`);
    return 2;
  }
  const url = env[args.targetEnv];
  let host: string;
  try {
    host = assertRehearsalDb(url, { env, argv, label: args.targetEnv }).host;
  } catch (e) {
    log(`enqueue: ${(e as Error).message}`);
    return 2;
  }
  const workerUrl = env.ANALYSIS_WORKER_URL?.trim() ?? "";
  try {
    if (args.apply) assertRehearsalSocket(workerUrl.replace(/^http/, "ws"));
  } catch (e) {
    log(`enqueue: ANALYSIS_WORKER_URL: ${(e as Error).message}`);
    return 2;
  }
  const total = args.backlog + args.gameEnded;
  log(`target   ${host}; ${args.backlog} at BACKLOG + ${args.gameEnded} at GAME_ENDED; ${args.apply ? "APPLY" : "dry run (pass --apply)"}`);
  const db = new PrismaClient({ datasourceUrl: url! });
  try {
    await assertNotLive(db);
    const seed = await runBenchSeed(db, { apply: args.apply, count: total });
    log(`bench    ${seed.games} games (${seed.written} written; ${seed.averagePlies.toFixed(1)} plies on average)`);
    if (!args.apply) return 0;
    const games = await benchGames(db, total);
    if (games.length < total) throw new Error(`only ${games.length} bench games found`);
    const backlog = games.slice(0, args.backlog);
    const ended = games.slice(args.backlog);
    await reset(db, games.map((g) => g.id));
    const t0 = Number((await db.$queryRawUnsafe<{ ms: number }[]>(`SELECT (extract(epoch FROM now()) * 1000)::float8 AS ms`))[0]!.ms);
    await db.$transaction(backlog.map((g, k) => db.$executeRaw(enqueueAnalysisSql({ gameId: g.id, gameRef: g.ref, priority: JOB_PRIORITY.BACKLOG, reason: "backfill", fairSeq: k }))));
    log(`kick     backlog → HTTP ${await kick(workerUrl, env.INTERNAL_API_SECRET, "backfill")}`);
    await new Promise((r) => setTimeout(r, 5_000)); // the backlog is running when the games end
    // The just-finished games: completed now, so readyMs measures completion → review ready under the backlog.
    await db.$executeRawUnsafe(`UPDATE games SET "completedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ANY($1::bigint[])`, ended.map((g) => String(g.id)));
    await db.$transaction(ended.map((g) => db.$executeRaw(enqueueAnalysisSql({ gameId: g.id, gameRef: g.ref, priority: JOB_PRIORITY.GAME_ENDED, reason: "bot_end" }))));
    log(`kick     game ended → HTTP ${await kick(workerUrl, env.INTERNAL_API_SECRET, "bot_end")}`);
    log(`enqueued ${games.length} job(s); polling every ${POLL_MS / 1000} s (timeout ${args.timeoutMin} min)`);
    const deadline = Date.now() + args.timeoutMin * 60_000;
    let rows = await measured(db, games.map((g) => g.id));
    for (;;) {
      const settled = rows.filter((r) => r.status === "DONE" || r.status === "FAILED").length;
      log(`progress ${settled}/${games.length}`);
      if (settled === games.length || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, POLL_MS));
      rows = await measured(db, games.map((g) => g.id));
    }
    const report = summarise({ target: host, backlog: args.backlog, gameEnded: args.gameEnded, rows, startedMs: t0 });
    let sha = "local";
    try {
      sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
    } catch {
      // not a checkout
    }
    const out = args.out ?? path.join(REPO, "perf/results", `p13-analysis-throughput-${sha}.json`);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    for (const g of report.gates) log(`${g.ok ? "ok  " : "FAIL"} ${g.name}: ${g.value ?? "n/a"} (limit ${g.limit})`);
    log(`GAME_ENDED overtook the backlog: ${report.gameEndedOvertook ? "yes" : "no"}; report ${path.relative(REPO, out)}`);
    return report.ok ? 0 : 1;
  } catch (e) {
    log(`enqueue: ${e instanceof Prisma.PrismaClientKnownRequestError ? e.code : (e as Error).message}`);
    return 1;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
