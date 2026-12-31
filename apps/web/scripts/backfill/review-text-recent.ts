/**
 * REVIEW_TEXT backfill for recent games (phase-07 plan 7.8 enqueue path (c), 13 task B2): every member side of a game
 * analysed in the last N days whose review still holds text from an older prompt (or P3's template) gets one
 * REVIEW_TEXT job, so a member's recent reviews are rewritten by the coach model without anyone reopening them. Import
 * backlog games are left to the lazy enqueue of the review page (D24): only `--days` (default 14) of finished games.
 *
 *   cd apps/web
 *   npx tsx scripts/backfill/review-text-recent.ts                      # dry run: candidates, members, the job key
 *   npx tsx scripts/backfill/review-text-recent.ts --apply              # inserts the jobs in keyset batches of 500
 *   … --days <1..90>            only games that ended in the last N days (default 14)
 *   … --member <email>          only that member's games
 *   … --prompt-version <n>      the REVIEW_TEXT prompt version (default: the web's REVIEW_TEXT_PROMPT_VERSION)
 *
 * Statement per keyset batch over `(gameId, color)`: INSERT INTO jobs (kind REVIEW_TEXT, dedupeKey
 * `review_text:<gameId>:<color>:v<pv>` (= reviewTextDedupeKey), priority JOB_PRIORITY.BACKLOG, fairSeq =
 * row_number() OVER (PARTITION BY userId ORDER BY endedAt DESC) inside the batch, payload ReviewTextPayloadV1
 * `{v:1, gameId, color, promptVersion, llm:true}` with the id as a decimal string, userId, gameId, maxAttempts
 * JOB_MAX_ATTEMPTS.REVIEW_TEXT) … ON CONFLICT ("dedupeKey") DO NOTHING. Predicate: the game is analysed (DONE), the side
 * has a review document, its "promptVersion" is NULL (P3's template) or older than `pv`, the side's member is entitled
 * now (@repo/db/billing/entitled-sql, the web's isEntitled in SQL: text is a member feature and costs money), the side
 * ended within the window, and no job with that key exists yet. A second apply therefore inserts nothing (the key, and
 * the NOT EXISTS), and after the worker writes the text the side's promptVersion leaves the predicate for good.
 * Then ONE kick of the worker's I/O lane (reason `review_text`, kinds ["REVIEW_TEXT"]) under ops' worker-only kid
 * `opswk`, when ANALYSIS_WORKER_URL and an `opswk` key are in the shell; otherwise the worker takes the jobs at its
 * next drain.
 *
 * Rules: ./p04-common.ts (host guard: the Neon dev endpoint, a local Postgres or a BACKFILL_ALLOWED_HOSTS host; the
 * user tripwire; dry run by default; hosts and counts printed only; one audit_logs row per apply). Release rule: run
 * --apply only once the worker build that HANDLES REVIEW_TEXT (P7-E) is deployed. Stage B owner action on the Neon dev
 * branch; never run against production without the BACKFILL_ALLOWED_HOSTS window.
 */
import { Prisma } from "@repo/db";
import { entitledSql } from "@repo/db/billing/entitled-sql";
import { OPS_TO_WORKER_KID, parseKeyRing, restrictKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, reviewTextDedupeKey } from "@repo/contracts/internal/jobs";
import { KICK_PATH, KICK_TIMEOUT_MS, KickBodyV1 } from "@repo/contracts/internal/kick";
import { audit } from "../../lib/audit";
import { REVIEW_TEXT_PROMPT_VERSION } from "../../lib/review/enqueue-review-text";
import {
  BATCH_SIZE,
  isEntryPoint,
  openBackfillDb,
  parseBackfillArgs,
  reportFailure,
  SeedGuardError,
  type BackfillDb,
} from "./p04-common";

/**
 * The prompt version this backfill targets unless `--prompt-version` says otherwise: the web's REVIEW_TEXT version
 * (lib/review/enqueue-review-text.ts, equal to the worker's REVIEW_PROMPT_VERSION), so the backfill, the review page's
 * lazy enqueue and a live game's completion all land on the same dedupe key.
 */
export const REVIEW_TEXT_PROMPT_VERSION_DEFAULT = REVIEW_TEXT_PROMPT_VERSION;
export const RECENT_DAYS_DEFAULT = 14;
export const RECENT_DAYS_MAX = 90;
const DAY_MS = 86_400_000;

export interface ReviewTextScope {
  /** The prompt version the jobs target (REVIEW_TEXT payload `promptVersion`). */
  promptVersion: number;
  /** Game sides that ended at or after this instant. */
  since: Date;
  /** The business clock for "entitled now". */
  at: Date;
  /** Only these members (the CLI's --member; tests). */
  userIds?: readonly bigint[] | null;
}

export function scopeOf(opts: { promptVersion?: number; days?: number; at?: Date; userIds?: readonly bigint[] | null }): ReviewTextScope {
  const promptVersion = opts.promptVersion ?? REVIEW_TEXT_PROMPT_VERSION_DEFAULT;
  if (!Number.isInteger(promptVersion) || promptVersion < 1 || promptVersion > 9_999) throw new SeedGuardError("--prompt-version must be 1..9999");
  const days = opts.days ?? RECENT_DAYS_DEFAULT;
  if (!Number.isInteger(days) || days < 1 || days > RECENT_DAYS_MAX) throw new SeedGuardError(`--days must be 1..${RECENT_DAYS_MAX}`);
  const at = opts.at ?? new Date();
  return { promptVersion, since: new Date(at.getTime() - days * DAY_MS), at, userIds: opts.userIds ?? null };
}

const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/** The predicate (and the verification's "0 left"): see the file header. Aliases: g games, gp game_players, pr player_reviews, u users. */
export function eligibleSql(s: ReviewTextScope): Prisma.Sql {
  const members = s.userIds && s.userIds.length > 0 ? Prisma.sql`AND gp."userId" = ANY(${s.userIds.map(String)}::bigint[])` : Prisma.empty;
  return Prisma.sql`g."analysisStatus" = 'DONE'
    AND jsonb_typeof(pr.content) = 'object'
    AND (pr."promptVersion" IS NULL OR pr."promptVersion" < ${s.promptVersion}::smallint)
    AND gp."endedAt" >= ${utc(s.since)}
    AND ${entitledSql("u", s.at)}
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j."dedupeKey" = 'review_text:' || gp."gameId" || ':' || gp.color || ':v' || ${s.promptVersion}::int)
    ${members}`;
}

const FROM = Prisma.sql`game_players gp
  JOIN games g ON g.id = gp."gameId"
  JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
  JOIN users u ON u.id = gp."userId"`;

/** Dry run: how many game sides, how many members. */
export async function countCandidates(db: BackfillDb, s: ReviewTextScope): Promise<{ sides: number; members: number }> {
  const rows = await db.$queryRaw<{ sides: number; members: number }[]>(Prisma.sql`
    SELECT count(*)::int AS sides, count(DISTINCT gp."userId")::int AS members FROM ${FROM} WHERE ${eligibleSql(s)}`);
  return rows[0] ?? { sides: 0, members: 0 };
}

/** One keyset batch: the candidates after `(gameId, color)` and their jobs, in one statement. */
export function enqueueBatchSql(after: { gameId: bigint; color: string }, limit: number, s: ReviewTextScope): Prisma.Sql {
  return Prisma.sql`
    WITH batch AS (
      SELECT gp."gameId", gp.color, gp."userId", gp."endedAt"
        FROM ${FROM}
       WHERE ${eligibleSql(s)} AND (gp."gameId", gp.color) > (${after.gameId.toString()}::bigint, ${after.color}::char(1))
       ORDER BY gp."gameId", gp.color
       LIMIT ${limit}
    ), ins AS (
      INSERT INTO jobs (kind, "dedupeKey", priority, "fairSeq", payload, "userId", "gameId", "runAt", "maxAttempts", "createdAt")
      SELECT 'REVIEW_TEXT', 'review_text:' || b."gameId" || ':' || b.color || ':v' || ${s.promptVersion}::int,
             ${JOB_PRIORITY.BACKLOG}::smallint,
             row_number() OVER (PARTITION BY b."userId" ORDER BY b."endedAt" DESC NULLS LAST, b."gameId" DESC)::int,
             jsonb_build_object('v', 1, 'gameId', b."gameId"::text, 'color', b.color::text, 'promptVersion', ${s.promptVersion}::int, 'llm', true),
             b."userId", b."gameId", (now() AT TIME ZONE 'UTC'), ${JOB_MAX_ATTEMPTS.REVIEW_TEXT}::smallint, (now() AT TIME ZONE 'UTC')
        FROM batch b
      ON CONFLICT ("dedupeKey") DO NOTHING
      RETURNING 1
    )
    SELECT (SELECT count(*)::int FROM batch) AS size, (SELECT count(*)::int FROM ins) AS inserted,
           (SELECT "gameId" FROM batch ORDER BY "gameId" DESC, color DESC LIMIT 1) AS "lastGameId",
           (SELECT color::text FROM batch ORDER BY "gameId" DESC, color DESC LIMIT 1) AS "lastColor"`;
}

export interface EnqueueOutcome {
  batches: number;
  seen: number;
  inserted: number;
}

/** --apply: every keyset batch until the predicate is exhausted. */
export async function runEnqueueReviewText(db: BackfillDb, s: ReviewTextScope, opts: { limit?: number; log?: (line: string) => void } = {}): Promise<EnqueueOutcome> {
  const limit = opts.limit ?? BATCH_SIZE;
  let after = { gameId: 0n, color: "" };
  const out: EnqueueOutcome = { batches: 0, seen: 0, inserted: 0 };
  for (;;) {
    const [r] = await db.$queryRaw<{ size: number; inserted: number; lastGameId: bigint | null; lastColor: string | null }[]>(enqueueBatchSql(after, limit, s));
    if (!r || r.size === 0 || r.lastGameId === null || r.lastColor === null) break;
    out.batches++;
    out.seen += r.size;
    out.inserted += r.inserted;
    opts.log?.(`  batch ${out.batches}: ${r.size} game side(s), ${r.inserted} job(s) inserted`);
    after = { gameId: BigInt(r.lastGameId), color: r.lastColor };
    if (r.size < limit) break;
  }
  return out;
}

/** One audit_logs row for an applied run (counts only). */
export async function recordReviewTextBackfill(db: BackfillDb, meta: { sides: number; inserted: number; batches: number; promptVersion: number; days: number }): Promise<void> {
  await audit(db, {
    category: "SYSTEM",
    action: "backfill.review_text_recent",
    actorKind: "SYSTEM",
    targetType: "backfill",
    targetId: "review_text_recent",
    meta,
  });
}

/** The post-backfill wake-up of the worker's I/O lane. Returns a one-line outcome; never throws. */
export async function kickReviewText(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<string> {
  const base = env.ANALYSIS_WORKER_URL?.trim();
  let ring;
  try {
    ring = restrictKeyRing(parseKeyRing(env.INTERNAL_API_SECRET), [OPS_TO_WORKER_KID]);
  } catch (err) {
    return `no kick: INTERNAL_API_SECRET does not parse (${(err as Error).message})`;
  }
  if (!base || !ring.signingKid) {
    return "no kick: ANALYSIS_WORKER_URL and an `opswk` key in INTERNAL_API_SECRET are not both set; the worker takes the jobs at its next drain";
  }
  const body = JSON.stringify(KickBodyV1.parse({ v: 1, reason: "review_text", kinds: ["REVIEW_TEXT"] }));
  const headers = signInternal({ keys: ring, method: "POST", path: KICK_PATH, body, nowMs });
  const url = new URL(KICK_PATH, base);
  try {
    const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(KICK_TIMEOUT_MS) });
    return `kick → ${url.host}: HTTP ${res.status}`;
  } catch (err) {
    return `kick → ${url.host} failed (${(err as Error).name}); the worker takes the jobs at its next drain`;
  }
}

/** `--member <email>`, `--days <n>`, `--prompt-version <n>` (valued flags outside parseBackfillArgs' booleans). */
export function splitValuedArgs(argv: readonly string[]): { rest: string[]; member?: string; days?: number; promptVersion?: number } {
  const rest: string[] = [];
  const out: { rest: string[]; member?: string; days?: number; promptVersion?: number } = { rest };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--member" || a === "--days" || a === "--prompt-version") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new SeedGuardError(`${a} needs a value`);
      i++;
      if (a === "--member") out.member = v;
      else if (!/^\d{1,4}$/.test(v)) throw new SeedGuardError(`${a} must be a whole number`);
      else if (a === "--days") out.days = Number(v);
      else out.promptVersion = Number(v);
    } else rest.push(a);
  }
  return out;
}

async function memberIdOf(db: BackfillDb, email: string | undefined): Promise<bigint[] | null> {
  if (!email) return null;
  const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`);
  if (!rows[0]) throw new SeedGuardError("no user with that email");
  return [rows[0].id];
}

async function main(): Promise<void> {
  const args = splitValuedArgs(process.argv.slice(2));
  const cli = parseBackfillArgs(args.rest);
  const opened = await openBackfillDb((l) => console.log(l));
  const { db } = opened;
  try {
    const scope = scopeOf({ promptVersion: args.promptVersion, days: args.days, userIds: await memberIdOf(db, args.member) });
    const before = await countCandidates(db, scope);
    const days = Math.round((scope.at.getTime() - scope.since.getTime()) / DAY_MS);
    console.log(`mode     ${cli.apply ? "APPLY" : "dry run (pass --apply to write)"}`);
    console.log(`found    ${before.sides} member side(s) of games analysed in the last ${days} day(s) without v${scope.promptVersion} text, ${before.members} member(s)`);
    console.log(`job key  e.g. ${reviewTextDedupeKey(1, "w", scope.promptVersion)} · priority BACKLOG (${JOB_PRIORITY.BACKLOG})`);
    if (!cli.apply) {
      console.log("\ndry run: no writes.");
      return;
    }
    const r = await runEnqueueReviewText(db, scope, { log: (l) => console.log(l) });
    await recordReviewTextBackfill(db, { sides: r.seen, inserted: r.inserted, batches: r.batches, promptVersion: scope.promptVersion, days });
    console.log(`\napplied: ${r.inserted} REVIEW_TEXT job(s) inserted over ${r.batches} batch(es).`);
    if (r.inserted > 0) console.log(await kickReviewText());
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err: unknown) => reportFailure("backfill/review-text-recent", err));
