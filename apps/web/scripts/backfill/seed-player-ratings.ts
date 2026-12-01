/**
 * P9 rating seed backfill (phase-09 plan 6.6, 8.7): every member whose game-rating start is known (a linked Chess.com or
 * Lichess account with games in a pool, or the onboarding level) gets one `player_ratings` row per such pool, written
 * exactly as the product writes them at link / level time (@repo/domain/ratings `insertSeedRowsSql`: games 0, the
 * recompute anchors seedRating / seedRd, ON CONFLICT DO NOTHING). Rows that exist are never touched, so a member who
 * already played rated games keeps the earned rating, and a second `--apply` writes nothing.
 *
 *   cd apps/web
 *   DATABASE_URL=postgresql://…@127.0.0.1:…/… npx tsx scripts/backfill/seed-player-ratings.ts            # dry run
 *   DATABASE_URL=postgresql://…@127.0.0.1:…/… npx tsx scripts/backfill/seed-player-ratings.ts --apply    # writes
 *   npx tsx scripts/backfill/seed-player-ratings.ts --apply --remote     # stage B only: the Neon dev endpoint or a
 *                                                                        # host listed in BACKFILL_ALLOWED_HOSTS
 *
 * The seed rule is @repo/game-core/rating/seed `seedsFor` over the inputs @repo/domain/ratings reads
 * (`SEED_INPUTS_COLUMNS` / `SEED_INPUTS_FROM`: users.initialRating / ratingBand and the two linked accounts' RatingsV1),
 * so the backfill, the link / level writers, the viewer statement and the socket token decide alike.
 *
 * Batches: keyset over users.id, 500 users per statement pair (the read with each user's existing pools, then one
 * INSERT … SELECT FROM unnest for the batch). The dry run makes the same reads and counts the rows the insert would
 * write (pools a rule covers and no row holds yet); `--apply` reports the rows the insert returned, so on a quiet
 * database the two counts are equal. Verification afterwards: `SELECT pool, count(*), round(avg(rating))` of the seed
 * rows (games = 0) per pool.
 *
 * Guards (before any query; p04-common): a loopback Postgres always; anything else only with `--remote` AND the P4 host
 * rules (the Neon dev endpoint, or BACKFILL_ALLOWED_HOSTS for the production window). The user tripwire (≤ 60 users,
 * `@test.invalid` excluded) on local and dev hosts. Only hosts and counts are printed. One `audit_logs` row per
 * `--apply` (`backfill.seed_player_ratings`, counts only).
 */
import { Prisma } from "@repo/db";
import { SEED_INPUTS_COLUMNS, SEED_INPUTS_FROM, seedInputsOf, type SeedInputRow } from "@repo/domain/ratings/inputs";
import { insertSeedRowsSql, type SeedRow } from "@repo/domain/ratings/seedPlayerRatings";
import { SEED_POOLS, seedsFor, type SeedPool, type SeededFrom } from "@repo/game-core/rating/seed";
import { audit } from "../../lib/audit";
import {
  BATCH_SIZE,
  SeedGuardError,
  assertBackfillHost,
  checkBackfillTripwire,
  isEntryPoint,
  parseBackfillArgs,
  reportFailure,
  resolveBackfillUrl,
  type BackfillDb,
  type TargetKind,
} from "./p04-common";

export const BACKFILL_NAME = "seed_player_ratings";

/** Loopback hosts and the CI service name (stage A: the only targets without `--remote`). */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres"]);

/**
 * The target check, before any query: loopback always; another host only with `--remote`, and then only where the P4
 * backfill rules allow it (the Neon dev endpoint, or a host listed in BACKFILL_ALLOWED_HOSTS).
 */
export function assertSeedTarget(
  url: string | undefined | null,
  remote: boolean,
  env: Record<string, string | undefined> = process.env,
): { host: string; kind: TargetKind } {
  const target = assertBackfillHost(url, env);
  if (!LOOPBACK.has(target.host) && !remote) {
    throw new SeedGuardError(`refusing: ${target.host} is not a loopback Postgres; pass --remote to write to it (stage B only)`);
  }
  return target;
}

/** One user of a batch: the seed inputs and the pools that already hold a row. */
export interface SeedBatchRow extends SeedInputRow {
  pools: string[] | null;
}

export type PoolCounts = Record<SeedPool, number>;
const zero = (): PoolCounts => ({ BULLET: 0, BLITZ: 0, RAPID: 0 });

export interface SeedPlan {
  rows: SeedRow[];
  /** Rows per pool the insert would write. */
  byPool: PoolCounts;
  /** Rows per source. */
  bySource: Record<SeededFrom, number>;
  /** Pools a rule covers whose row already exists (left alone). */
  kept: number;
  /** Users with nothing known (no link with games, no level): no row, the defaults apply in code. */
  unknown: number;
}

/** The rows one batch would insert (pure; unit-tested): the seed rule per user, minus the pools that hold a row. */
export function planSeedBatch(batch: readonly SeedBatchRow[]): SeedPlan {
  const plan: SeedPlan = { rows: [], byPool: zero(), bySource: { chesscom: 0, lichess: 0, self: 0 }, kept: 0, unknown: 0 };
  for (const user of batch) {
    const seeds = seedsFor(seedInputsOf(user));
    if (seeds.length === 0) {
      plan.unknown++;
      continue;
    }
    const have = new Set(user.pools ?? []);
    for (const seed of seeds) {
      if (have.has(seed.pool)) {
        plan.kept++;
        continue;
      }
      plan.rows.push({ userId: user.userId, seed });
      plan.byPool[seed.pool]++;
      plan.bySource[seed.seededFrom]++;
    }
  }
  return plan;
}

/**
 * Members a run is limited to: the integration test's own members, so a run on a database other suites write to at the
 * same time (CI's `pnpm -r test:int`) counts and writes only theirs. The CLI never sets it: a real run covers everyone.
 */
export type SeedScope = readonly bigint[];

/** One batch's read: the next ≤ limit users after `cursor` with their seed inputs and existing pools. */
export function seedBatchSql(cursor: bigint, limit: number, scope?: SeedScope): Prisma.Sql {
  const only = scope ? Prisma.sql` AND u.id = ANY(${scope.map(String)}::bigint[])` : Prisma.empty;
  return Prisma.sql`
    SELECT ${SEED_INPUTS_COLUMNS},
           (SELECT array_agg(p.pool::text) FROM player_ratings p WHERE p."userId" = u.id) AS pools
    ${SEED_INPUTS_FROM}
    WHERE u.id > ${cursor}${only}
    ORDER BY u.id
    LIMIT ${limit}`;
}

/** The verification query (plan 6.6): the seed rows (games 0) per pool. */
export function seedVerificationSql(scope?: SeedScope): Prisma.Sql {
  const only = scope ? Prisma.sql` AND "userId" = ANY(${scope.map(String)}::bigint[])` : Prisma.empty;
  return Prisma.sql`SELECT pool::text AS pool, count(*)::int AS n, round(avg(rating))::int AS avg
    FROM player_ratings WHERE games = 0${only} GROUP BY pool ORDER BY pool`;
}

export interface SeedBackfillResult {
  apply: boolean;
  users: number;
  batches: number;
  /** Rows the rule asks for (dry run and apply alike). */
  planned: PoolCounts;
  plannedBySource: Record<SeededFrom, number>;
  /** Rows the inserts returned (apply only; 0 in a dry run). A row written in between by a link is not counted. */
  inserted: PoolCounts;
  kept: number;
  unknown: number;
  verification: { pool: string; n: number; avg: number }[];
}

const total = (c: PoolCounts) => c.BULLET + c.BLITZ + c.RAPID;

/** Runs the backfill on `db` (the caller has checked the target). */
export async function runSeedRatingsBackfill(
  db: BackfillDb,
  opts: { apply: boolean; log?: (line: string) => void; batchSize?: number; scope?: SeedScope },
): Promise<SeedBackfillResult> {
  const log = opts.log ?? (() => {});
  const limit = opts.batchSize ?? BATCH_SIZE;
  const result: SeedBackfillResult = {
    apply: opts.apply,
    users: 0,
    batches: 0,
    planned: zero(),
    plannedBySource: { chesscom: 0, lichess: 0, self: 0 },
    inserted: zero(),
    kept: 0,
    unknown: 0,
    verification: [],
  };
  let cursor = 0n;
  for (;;) {
    const batch = await db.$queryRaw<SeedBatchRow[]>(seedBatchSql(cursor, limit, opts.scope));
    if (batch.length === 0) break;
    result.batches++;
    result.users += batch.length;
    cursor = BigInt(batch[batch.length - 1]!.userId);
    const plan = planSeedBatch(batch);
    for (const pool of SEED_POOLS) result.planned[pool] += plan.byPool[pool];
    for (const k of Object.keys(plan.bySource) as SeededFrom[]) result.plannedBySource[k] += plan.bySource[k];
    result.kept += plan.kept;
    result.unknown += plan.unknown;
    if (opts.apply && plan.rows.length > 0) {
      const written = await db.$queryRaw<{ userId: bigint; pool: string }[]>(insertSeedRowsSql(plan.rows));
      for (const w of written) result.inserted[w.pool as SeedPool]++;
      log(`[seed] batch ${result.batches} (users up to id ${cursor}): ${written.length} of ${plan.rows.length} rows written`);
    } else if (plan.rows.length > 0) {
      log(`[seed] batch ${result.batches}: ${plan.rows.length} rows would be written`);
    }
    if (batch.length < limit) break;
  }
  result.verification = (await db.$queryRaw<{ pool: string; n: number; avg: number }[]>(seedVerificationSql(opts.scope))).map((r) => ({
    pool: r.pool,
    n: Number(r.n),
    avg: Number(r.avg),
  }));
  if (opts.apply) {
    await audit(db, {
      category: "SYSTEM",
      action: `backfill.${BACKFILL_NAME}`,
      actorKind: "SYSTEM",
      targetType: "backfill",
      targetId: BACKFILL_NAME,
      meta: {
        users: result.users,
        batches: result.batches,
        planned: total(result.planned),
        inserted: total(result.inserted),
        bullet: result.inserted.BULLET,
        blitz: result.inserted.BLITZ,
        rapid: result.inserted.RAPID,
      },
    });
  }
  return result;
}

/** The printed report (counts only). */
export function formatSeedReport(r: SeedBackfillResult): string[] {
  const pools = (c: PoolCounts) => SEED_POOLS.map((p) => `${p.toLowerCase()} ${c[p]}`).join(", ");
  return [
    `mode     ${r.apply ? "apply" : "dry run (no writes)"}`,
    `users    ${r.users} in ${r.batches} batch(es) of ≤ ${BATCH_SIZE}`,
    `planned  ${total(r.planned)} row(s): ${pools(r.planned)} (chesscom ${r.plannedBySource.chesscom}, lichess ${r.plannedBySource.lichess}, self ${r.plannedBySource.self})`,
    ...(r.apply ? [`inserted ${total(r.inserted)} row(s): ${pools(r.inserted)}`] : []),
    `kept     ${r.kept} existing row(s); ${r.unknown} user(s) with nothing known (defaults in code, no row)`,
    `verify   seed rows (games = 0) per pool: ${r.verification.map((v) => `${v.pool} ${v.n} (avg ${v.avg})`).join(", ") || "none"}`,
  ];
}

async function main(argv: readonly string[]): Promise<void> {
  const cli = parseBackfillArgs(argv, ["--remote"]);
  const { url, origin } = resolveBackfillUrl();
  const { host, kind } = assertSeedTarget(url, cli.flags.has("--remote"));
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const users = await checkBackfillTripwire(db, kind);
    console.log(`target   ${host} (${kind}; URL from ${origin})${users === null ? "" : `; users ${users}`}`);
    const result = await runSeedRatingsBackfill(db, { apply: cli.apply, log: (l) => console.log(l) });
    for (const line of formatSeedReport(result)) console.log(line);
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => reportFailure("seed-player-ratings", err));
}
