/**
 * Backfill B7 (phase-12 plan §6.6; build-plan P12-A2; interface check D-F): the legacy tournaments (created by the
 * legacy routes, before M12) get what the arena engine reads.
 *
 *   predicate  tournaments with `slug IS NULL`, or with a participant whose "joinOrder" IS NULL (a run that stopped
 *              half-way is picked up again); batches of 500 by id, each batch one transaction
 *   steps      slug        DOM `slugFor(name, referenceId, attempt)` (lowercase ASCII ≤ 72 + `-` + 3 Crockford chars from
 *                          a referenceId hash); a unique violation retries the batch with the next attempt
 *              inviteCode  DOM `newInviteCode()` (8 Crockford chars, crypto.randomInt), retried the same way
 *              visibility  PUBLIC (every legacy tournament was public)
 *              game points game_players."tournamentPoints" of COMPLETED legacy games: win 2, draw 1, loss 0 (aborted
 *                          and unfinished games stay NULL; tournamentFire stays false); before the score step
 *              score       legacy rows ("joinOrder" IS NULL): the sum of the member's game points in the tournament
 *                          (legacy games as above plus any the P12 finish clause scored before B7 ran), or
 *                          round(points × 2) when a game behind "gamesPlayed" is gone (verify-2 correctness 2)
 *              joinOrder   ROW_NUMBER() OVER (PARTITION BY tournament ORDER BY "joinedAt", id), after any existing one
 *              displayName the shown name: P10's users."displayName", else users.name (left 40), where NULL (P10's B13
 *                          normally did it already; the legacy routes never write one; verify-1-cycle-2 security 2)
 *              counters    "participantCount" = count(*), "joinSeq" = GREATEST("joinSeq", max("joinOrder"))
 *              position 0  from chessPositionId (FEN + "White vs Black"), else openingId (FEN + name), else legendId
 *                          (one published position of the legend), else the start position "Standard start"
 *              lifecycle   LOBBY / ACTIVE: lobbyOpensAt = scheduledStartAt − 60 min, lateJoinUntil = coalesce(endsAt,
 *                          scheduledStartAt + duration) − 10 min (DOM's lifecycle constants)
 *   finalize   every COMPLETED tournament with "finalizedAt" IS NULL: finalRank and FinalStandingsV1 by the D12-13
 *              order (DOM `rankStandings`: score DESC, gamesPlayed ASC, joinOrder ASC), finalizedAt = completedAt
 *   stale      LOBBY / ACTIVE rows whose time has passed by more than an hour (expected end = coalesce(endsAt,
 *              coalesce(startedAt, scheduledStartAt) + duration)): COMPLETED when they have games, else CANCELLED with
 *              cancelledReason 'legacy_expired'. A data change the owner confirms from the dry run's counts first
 *              (CLAUDE.md rule 5, plan §14.1 R10): without `--fix-stale` this step only reports its counts.
 *   verify     0 rows with slug or joinOrder NULL; joinOrder unique per tournament; participantCount = count(*);
 *              every COMPLETED tournament finalized, its finalRank = the order by score, and (where every row is
 *              legacy-scored) that order = the old order by points with the new tie-break; every score = the sum of
 *              its games' points where all of them are there; LOBBY/ACTIVE rows have
 *              their lifecycle times; every tournament has position 0; every completed game scored.
 *
 *   cd apps/web && DATABASE_URL=… npx tsx scripts/backfill/tournaments.ts [--dry-run | --apply] [--fix-stale]
 *
 * Shared rules (./p08-common.ts): a dry run by default; the URL from the shell only (no env file); the host must be in
 * BACKFILL_ALLOWED_HOSTS (unset: loopback only); one audit_logs row per applied run (SYSTEM, backfill.tournaments,
 * counts only); a second `--apply` changes 0 rows; `--apply` exits 1 when the verification is not clean.
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { buildFinalStandings, FINAL_STANDINGS_MAX_ROWS, type FinalStandingsRowV1 } from "@repo/db/json";
import {
  DELETED_PLAYER_NAME,
  LATE_JOIN_CLOSES_BEFORE_END_MS,
  LOBBY_OPENS_BEFORE_MS,
  newInviteCode,
  rankStandings,
  slugFor,
} from "@repo/domain/tournaments";
import { audit } from "../../lib/audit";
import { milestonesJobSql } from "../../lib/notify/jobs.server";
import { BATCH_SIZE, eachBatch, isEntryPoint, openP8Db, parseP8Args, reportFailure, SeedGuardError } from "./p08-common";

export const B7_NAME = "tournaments";
export const STANDARD_START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
export const STANDARD_START_LABEL = "Standard start";
export const LEGACY_EXPIRED = "legacy_expired";
/** Grace after a legacy row's expected end before the stale step touches it (a game may still be finishing). */
export const STALE_GRACE_MS = 60 * 60_000;
/** Slug / invite-code draws per batch before the run stops (a unique violation retries the batch). */
export const MAX_ATTEMPTS = 5;

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;

/** Restricts every statement to these tournaments (the integration test: its database is shared). The CLI never scopes. */
function inScope(column: Prisma.Sql, scope: readonly bigint[] | undefined): Prisma.Sql {
  return scope ? Prisma.sql`AND ${column} = ANY(${[...scope]}::bigint[])` : Prisma.empty;
}

const CANDIDATE = Prisma.sql`(t.slug IS NULL OR t."inviteCode" IS NULL
  OR EXISTS (SELECT 1 FROM tournament_participants q WHERE q."tournamentId" = t.id AND q."joinOrder" IS NULL))`;

/** The expected end of a legacy row (`endsAt`, else start + duration). */
const EXPECTED_END = Prisma.sql`COALESCE(t."endsAt", COALESCE(t."startedAt", t."scheduledStartAt") + make_interval(mins => t."durationMinutes"))`;

function staleSql(now: Date): Prisma.Sql {
  return Prisma.sql`t.status IN ('LOBBY', 'ACTIVE') AND ${EXPECTED_END} < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC') - make_interval(secs => ${STALE_GRACE_MS / 1000})`;
}

export interface B7Counts {
  slugs: number;
  inviteCodes: number;
  scores: number;
  joinOrders: number;
  displayNames: number;
  counters: number;
  positions: number;
  lifecycle: number;
  gamePoints: number;
  finalized: number;
  finalRanks: number;
}

export interface B7Verify {
  slugNull: number;
  joinOrderNull: number;
  joinOrderDuplicate: number;
  countMismatch: number;
  completedNotFinal: number;
  rankMismatch: number;
  pointsOrderMismatch: number;
  /** participants whose every game is still there and whose score is not the sum of those games' points */
  scoreMismatch: number;
  lifecycleNull: number;
  positionMissing: number;
  gamesUnscored: number;
}

export interface B7Result {
  apply: boolean;
  candidates: number;
  batches: number;
  changed: B7Counts;
  stale: { completed: number; cancelled: number; fixed: boolean };
  verify: B7Verify;
  verifyFailures: number;
}

const zeroCounts = (): B7Counts => ({
  slugs: 0, inviteCodes: 0, scores: 0, joinOrders: 0, displayNames: 0, counters: 0, positions: 0, lifecycle: 0, gamePoints: 0, finalized: 0, finalRanks: 0,
});

/** "vera_b" → "VB", "Deleted player" → "DP", "knightrider" → "KN" (FinalStandingsV1.initials, 1–3 chars). */
export function initialsOf(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => /\p{L}/u.test(w));
  if (words.length >= 2) return `${[...words[0]!][0]}${[...words[1]!][0]}`.toUpperCase();
  const w = words[0] ?? "?";
  return [...w].slice(0, 2).join("").toUpperCase();
}

/** A unique-key violation from a raw statement (Postgres 23505). */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string }; message?: string };
  return e?.code === "P2002" || e?.meta?.code === "23505" || /23505|unique constraint/i.test(String(e?.message ?? ""));
}

/**
 * The slug and invite code each row of a batch gets: `slugFor(name, referenceId, attempt)` skipping slugs other
 * tournaments (or earlier rows of the batch) hold, and fresh invite codes skipping taken ones. Pure given `taken`.
 */
export function assignIdentifiers(
  rows: readonly { id: bigint; name: string; ref: string; slug: string | null; inviteCode: string | null }[],
  taken: { slugs: ReadonlySet<string>; codes: ReadonlySet<string> },
  attempt: number,
  code: () => string = newInviteCode,
): Map<bigint, { slug: string | null; inviteCode: string | null }> {
  const slugs = new Set(taken.slugs);
  const codes = new Set(taken.codes);
  const out = new Map<bigint, { slug: string | null; inviteCode: string | null }>();
  for (const r of rows) {
    let slug: string | null = null;
    if (r.slug === null) {
      for (let a = attempt; a < attempt + 50; a++) {
        const s = slugFor(r.name, r.ref, a);
        if (!slugs.has(s)) {
          slug = s;
          break;
        }
      }
      if (slug === null) throw new SeedGuardError(`no free slug for tournament ${r.ref}`);
      slugs.add(slug);
    }
    let inviteCode: string | null = null;
    if (r.inviteCode === null) {
      for (let i = 0; i < 50 && inviteCode === null; i++) {
        const c = code();
        if (!codes.has(c)) inviteCode = c;
      }
      if (inviteCode === null) throw new SeedGuardError("no free invite code after 50 draws");
      codes.add(inviteCode);
    }
    out.set(r.id, { slug, inviteCode });
  }
  return out;
}

/** One batch: every step for these tournament ids, in one transaction. Returns the rows each step changed. */
async function backfillBatch(tx: Tx, rows: readonly { id: bigint; name: string; ref: string; slug: string | null; inviteCode: string | null }[], attempt: number): Promise<B7Counts> {
  const c = zeroCounts();
  const ids = rows.map((r) => r.id);
  // slug, inviteCode, visibility
  const candidateSlugs = rows.filter((r) => r.slug === null).flatMap((r) => Array.from({ length: 50 }, (_, a) => slugFor(r.name, r.ref, attempt + a)));
  const takenSlugs = candidateSlugs.length
    ? (await tx.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT slug AS s FROM tournaments WHERE slug = ANY(${candidateSlugs}::text[])`)).map((x) => x.s)
    : [];
  const draft = assignIdentifiers(rows, { slugs: new Set(takenSlugs), codes: new Set() }, attempt);
  const codesDrawn = [...draft.values()].map((v) => v.inviteCode).filter((v): v is string => v !== null);
  const takenCodes = codesDrawn.length
    ? new Set((await tx.$queryRaw<{ c: string }[]>(Prisma.sql`SELECT "inviteCode" AS c FROM tournaments WHERE "inviteCode" = ANY(${codesDrawn}::text[])`)).map((x) => x.c))
    : new Set<string>();
  const assigned = takenCodes.size ? assignIdentifiers(rows, { slugs: new Set(takenSlugs), codes: takenCodes }, attempt) : draft;
  for (const r of rows) {
    const a = assigned.get(r.id)!;
    if (a.slug === null && a.inviteCode === null) continue;
    await tx.$executeRaw(Prisma.sql`
      UPDATE tournaments SET slug = COALESCE(slug, ${a.slug}), "inviteCode" = COALESCE("inviteCode", ${a.inviteCode}),
             visibility = CASE WHEN slug IS NULL THEN 'PUBLIC'::"TournamentVisibility" ELSE visibility END
       WHERE id = ${r.id}`);
    if (a.slug) c.slugs++;
    if (a.inviteCode) c.inviteCodes++;
  }
  c.gamePoints = await tx.$executeRaw(Prisma.sql`
    UPDATE game_players gp SET "tournamentPoints" = CASE gp.result WHEN 'WIN' THEN 2 WHEN 'DRAW' THEN 1 ELSE 0 END
      FROM games g
     WHERE g.id = gp."gameId" AND g."tournamentId" = ANY(${ids}::bigint[]) AND g.status = 'COMPLETED'
       AND gp."tournamentPoints" IS NULL AND gp.result IN ('WIN', 'DRAW', 'LOSS')`);
  // score before joinOrder: "joinOrder" IS NULL marks the legacy rows. A legacy row may already hold part of its score:
  // the P12 finish clause scores legacy arenas (slug NULL) too, so a game finished by the new socket before B7 ran added
  // its arena points to `score` while `points` keeps the whole history (verify-2 correctness 2). The score is therefore
  // the sum of the member's game points in that tournament (the legacy games just scored above, win 2 / draw 1, plus
  // what the finish clause wrote), when every game behind "gamesPlayed" is still there; otherwise (a game row gone)
  // round(points × 2), the legacy history.
  c.scores = await tx.$executeRaw(Prisma.sql`
    UPDATE tournament_participants p SET score = LEAST(32767, CASE WHEN k.games = p."gamesPlayed" THEN k.pts ELSE round(p.points * 2) END)::smallint
      FROM (SELECT x.id, ${legacyGameSumsSql(Prisma.sql`x`)}
              FROM tournament_participants x
             WHERE x."tournamentId" = ANY(${ids}::bigint[]) AND x."joinOrder" IS NULL) k
     WHERE p.id = k.id
       AND p.score IS DISTINCT FROM LEAST(32767, CASE WHEN k.games = p."gamesPlayed" THEN k.pts ELSE round(p.points * 2) END)::smallint`);
  c.joinOrders = await tx.$executeRaw(Prisma.sql`
    UPDATE tournament_participants p SET "joinOrder" = (r.base + r.n)::int
      FROM (SELECT x.id, ROW_NUMBER() OVER (PARTITION BY x."tournamentId" ORDER BY x."joinedAt", x.id) AS n,
                   COALESCE((SELECT max(y."joinOrder") FROM tournament_participants y WHERE y."tournamentId" = x."tournamentId"), 0) AS base
              FROM tournament_participants x
             WHERE x."tournamentId" = ANY(${ids}::bigint[]) AND x."joinOrder" IS NULL) r
     WHERE p.id = r.id`);
  c.displayNames = await tx.$executeRaw(Prisma.sql`
    UPDATE tournament_participants p SET "displayName" = left(COALESCE(NULLIF(btrim(u."displayName"), ''), u.name), 40)
      FROM users u
     WHERE u.id = p."userId" AND p."tournamentId" = ANY(${ids}::bigint[]) AND p."displayName" IS NULL`);
  c.counters = await tx.$executeRaw(Prisma.sql`
    UPDATE tournaments t SET "participantCount" = k.n, "joinSeq" = GREATEST(t."joinSeq", k.mx)
      FROM (SELECT tt.id, count(p.id)::int AS n, COALESCE(max(p."joinOrder"), 0)::int AS mx
              FROM tournaments tt LEFT JOIN tournament_participants p ON p."tournamentId" = tt.id
             WHERE tt.id = ANY(${ids}::bigint[]) GROUP BY tt.id) k
     WHERE t.id = k.id AND (t."participantCount" <> k.n OR t."joinSeq" < k.mx)`);
  c.positions = await tx.$executeRaw(Prisma.sql`
    INSERT INTO tournament_positions ("tournamentId", "order", "chessPositionId", fen, label)
    SELECT t.id, 0,
           COALESCE(cp.id, lp.id),
           COALESCE(cp.fen, o.fen, lp.fen, ${STANDARD_START_FEN}),
           left(COALESCE(
             CASE WHEN cp.id IS NOT NULL THEN COALESCE(cp.title, NULLIF(concat_ws(' vs ', cp."whitePlayerName", cp."blackPlayerName"), ''), 'Position') END,
             CASE WHEN o.id IS NOT NULL THEN o.name END,
             CASE WHEN lp.id IS NOT NULL THEN COALESCE(lp.title, NULLIF(concat_ws(' vs ', lp."whitePlayerName", lp."blackPlayerName"), ''), 'Position') END,
             ${STANDARD_START_LABEL}), 80)
      FROM tournaments t
      LEFT JOIN chess_positions cp ON cp.id = t."chessPositionId"
      LEFT JOIN openings o ON o.id = t."openingId" AND cp.id IS NULL
      LEFT JOIN LATERAL (
        SELECT q.id, q.fen, q.title, q."whitePlayerName", q."blackPlayerName" FROM chess_positions q
         WHERE t."legendId" IS NOT NULL AND cp.id IS NULL AND o.id IS NULL
           AND (q."whitePlayerId" = t."legendId" OR q."blackPlayerId" = t."legendId") AND q.status = 'PUBLISHED' AND q."isActive"
         ORDER BY q.featured DESC, q.id LIMIT 1) lp ON true
     WHERE t.id = ANY(${ids}::bigint[])
       AND NOT EXISTS (SELECT 1 FROM tournament_positions x WHERE x."tournamentId" = t.id)`);
  c.lifecycle = await tx.$executeRaw(Prisma.sql`
    UPDATE tournaments t
       SET "lobbyOpensAt" = COALESCE(t."lobbyOpensAt", t."scheduledStartAt" - make_interval(secs => ${LOBBY_OPENS_BEFORE_MS / 1000})),
           "lateJoinUntil" = COALESCE(t."lateJoinUntil",
             COALESCE(t."endsAt", t."scheduledStartAt" + make_interval(mins => t."durationMinutes")) - make_interval(secs => ${LATE_JOIN_CLOSES_BEFORE_END_MS / 1000}))
     WHERE t.id = ANY(${ids}::bigint[]) AND t.status IN ('LOBBY', 'ACTIVE') AND (t."lobbyOpensAt" IS NULL OR t."lateJoinUntil" IS NULL)`);
  return c;
}

/**
 * A participant row's completed tournament games: `games` (decisive or drawn, with a result) and `pts` (the sum of their
 * game_players."tournamentPoints", a not-yet-scored legacy game counted as the game-points step scores it: win 2, draw
 * 1, loss 0, so the dry run reports what the apply writes). A deleted member (userId NULL) has none.
 */
function legacyGameSumsSql(p: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    (SELECT count(*)::int FROM game_players gp JOIN games g ON g.id = gp."gameId"
      WHERE g."tournamentId" = ${p}."tournamentId" AND gp."userId" = ${p}."userId" AND g.status = 'COMPLETED'
        AND gp.result IN ('WIN', 'DRAW', 'LOSS')) AS games,
    (SELECT COALESCE(sum(COALESCE(gp."tournamentPoints", CASE gp.result WHEN 'WIN' THEN 2 WHEN 'DRAW' THEN 1 ELSE 0 END)), 0)::int
       FROM game_players gp JOIN games g ON g.id = gp."gameId"
      WHERE g."tournamentId" = ${p}."tournamentId" AND gp."userId" = ${p}."userId" AND g.status = 'COMPLETED'
        AND gp.result IN ('WIN', 'DRAW', 'LOSS')) AS pts`;
}

const add = (a: B7Counts, b: B7Counts): B7Counts =>
  Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v + b[k as keyof B7Counts]])) as unknown as B7Counts;

interface StandingRow {
  id: bigint;
  userId: bigint | null;
  ref: string | null;
  username: string | null;
  displayName: string | null;
  name: string | null;
  score: number;
  gamesPlayed: number;
  joinOrder: number | null;
  wins: number;
  draws: number;
  losses: number;
  fire: boolean;
  rating: number | null;
}

/** FinalStandingsV1 rows from ranked participants (the first 256; a deleted member keeps only the name snapshot). */
export function standingsRows(ranked: readonly (StandingRow & { rank: number })[]): FinalStandingsRowV1[] {
  return ranked.slice(0, FINAL_STANDINGS_MAX_ROWS).map((r) => {
    const displayName = (r.displayName ?? (r.userId !== null ? r.name : null) ?? DELETED_PLAYER_NAME).slice(0, 40) || DELETED_PLAYER_NAME;
    return {
      rank: r.rank,
      userRef: r.userId === null ? null : r.ref,
      username: r.userId !== null && r.username && /^[A-Za-z0-9_]{3,20}$/.test(r.username) ? r.username : null,
      displayName,
      initials: initialsOf(displayName),
      rating: r.rating === null ? null : Math.max(0, Math.min(4000, Math.round(r.rating))),
      games: r.gamesPlayed,
      score: r.score,
      w: r.wins,
      d: r.draws,
      l: r.losses,
      fire: r.fire,
    };
  });
}

/** Freezes one COMPLETED tournament: finalRank for every row, FinalStandingsV1, finalizedAt = completedAt. */
/**
 * Freezes one COMPLETED tournament. Its podium members (rank ≤ 3 with a game, an account) get P10's MILESTONES_EVALUATE
 * in the same transaction, silent (B14's rule for awards found by a backfill: no toast, no notification), so the "Top 3"
 * milestone a legacy tournament lost when the podium source moved to the frozen rank comes back with B7
 * (verify-2 plan-completeness N7). The worker picks the job up on its next poll.
 */
async function finalizeOne(db: Db, t: { id: bigint; finalizedAt: Date }, now: Date): Promise<number> {
  const rows = await db.$queryRaw<StandingRow[]>(Prisma.sql`
    SELECT p.id, p."userId", u."referenceId" AS ref, u.username, p."displayName",
           COALESCE(NULLIF(btrim(u."displayName"), ''), u.name) AS name, p.score::int AS score,
           p."gamesPlayed", p."joinOrder", p.wins, p.draws, p.losses, p.fire, p."ratingAtJoin" AS rating
      FROM tournament_participants p LEFT JOIN users u ON u.id = p."userId"
     WHERE p."tournamentId" = ${t.id} AND p."withdrawnAt" IS NULL`);
  const ranked = rankStandings(rows);
  const doc = buildFinalStandings({ v: 1, frozenAt: t.finalizedAt.toISOString(), rows: standingsRows(ranked) });
  await db.$transaction([
    ...ranked.map((r) => db.$executeRaw(Prisma.sql`UPDATE tournament_participants SET "finalRank" = ${r.rank} WHERE id = ${r.id}`)),
    db.$executeRaw(Prisma.sql`
      UPDATE tournaments SET "finalStandings" = ${JSON.stringify(doc)}::jsonb,
             "finalizedAt" = (${t.finalizedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC')
       WHERE id = ${t.id} AND "finalizedAt" IS NULL`),
    ...ranked
      .filter((r) => r.rank <= 3 && r.gamesPlayed > 0 && r.userId !== null)
      .map((r) => db.$executeRaw(milestonesJobSql(BigInt(r.userId!), "backfill", { now, silent: true }))),
  ]);
  return ranked.length;
}

export async function verifyTournaments(db: Db, scope?: readonly bigint[]): Promise<B7Verify> {
  const s = inScope(Prisma.sql`t.id`, scope);
  const [v] = await db.$queryRaw<B7Verify[]>(Prisma.sql`
    WITH ranks AS (
      SELECT p."tournamentId", p."finalRank", p.score, round(p.points * 2) AS legacy,
             ROW_NUMBER() OVER (PARTITION BY p."tournamentId" ORDER BY p.score DESC, p."gamesPlayed" ASC, p."joinOrder" ASC) AS by_score,
             ROW_NUMBER() OVER (PARTITION BY p."tournamentId" ORDER BY p.points DESC, p."gamesPlayed" ASC, p."joinOrder" ASC) AS by_points
        FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId"
       WHERE t.status = 'COMPLETED' AND p."withdrawnAt" IS NULL ${s}
    )
    SELECT
      (SELECT count(*) FROM tournaments t WHERE t.slug IS NULL ${s})::int AS "slugNull",
      (SELECT count(*) FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId" WHERE p."joinOrder" IS NULL ${s})::int AS "joinOrderNull",
      (SELECT count(*) FROM (SELECT p."tournamentId", p."joinOrder" FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId"
                              WHERE p."joinOrder" IS NOT NULL ${s} GROUP BY 1, 2 HAVING count(*) > 1) d)::int AS "joinOrderDuplicate",
      (SELECT count(*) FROM tournaments t WHERE t."participantCount" <> (SELECT count(*) FROM tournament_participants p WHERE p."tournamentId" = t.id) ${s})::int AS "countMismatch",
      (SELECT count(*) FROM tournaments t WHERE t.status = 'COMPLETED' AND (t."finalizedAt" IS NULL OR t."finalStandings" IS NULL) ${s})::int AS "completedNotFinal",
      (SELECT count(DISTINCT r."tournamentId") FROM ranks r WHERE r."finalRank" IS DISTINCT FROM r.by_score)::int AS "rankMismatch",
      (SELECT count(DISTINCT r."tournamentId") FROM ranks r
        WHERE r.by_score <> r.by_points
          AND NOT EXISTS (SELECT 1 FROM ranks q WHERE q."tournamentId" = r."tournamentId" AND q.score <> q.legacy))::int AS "pointsOrderMismatch",
      (SELECT count(*) FROM (SELECT x.score, x."gamesPlayed", ${legacyGameSumsSql(Prisma.sql`x`)}
                               FROM tournament_participants x JOIN tournaments t ON t.id = x."tournamentId"
                              WHERE x."userId" IS NOT NULL ${s}) k
        WHERE k.games = k."gamesPlayed" AND k.score <> k.pts)::int AS "scoreMismatch",
      (SELECT count(*) FROM tournaments t WHERE t.status IN ('LOBBY', 'ACTIVE') AND (t."lobbyOpensAt" IS NULL OR t."lateJoinUntil" IS NULL) ${s})::int AS "lifecycleNull",
      (SELECT count(*) FROM tournaments t WHERE NOT EXISTS (SELECT 1 FROM tournament_positions x WHERE x."tournamentId" = t.id AND x."order" = 0) ${s})::int AS "positionMissing",
      (SELECT count(*) FROM game_players gp JOIN games g ON g.id = gp."gameId" JOIN tournaments t ON t.id = g."tournamentId"
        WHERE g.status = 'COMPLETED' AND gp.result IN ('WIN', 'DRAW', 'LOSS') AND gp."tournamentPoints" IS NULL
          AND (t."finalizedAt" IS NULL OR gp."endedAt" IS NULL OR gp."endedAt" <= t."finalizedAt") ${s})::int AS "gamesUnscored"`);
  return v!;
}

export const verifyFailuresOf = (v: B7Verify): number => Object.values(v).reduce((a, b) => a + b, 0);

export interface B7Options {
  apply: boolean;
  fixStale: boolean;
  now: Date;
  log?: (line: string) => void;
  batchSize?: number;
  scope?: readonly bigint[];
}

export async function backfillTournaments(db: Db, opts: B7Options): Promise<B7Result> {
  const log = opts.log ?? (() => undefined);
  const scope = inScope(Prisma.sql`t.id`, opts.scope);
  const [st] = await db.$queryRaw<{ completed: number; cancelled: number }[]>(Prisma.sql`
    SELECT count(*) FILTER (WHERE EXISTS (SELECT 1 FROM games g WHERE g."tournamentId" = t.id))::int AS completed,
           count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM games g WHERE g."tournamentId" = t.id))::int AS cancelled
      FROM tournaments t WHERE ${staleSql(opts.now)} ${scope}`);
  const stale = { completed: st?.completed ?? 0, cancelled: st?.cancelled ?? 0, fixed: false };
  log(`stale    ${stale.completed} → COMPLETED (had games), ${stale.cancelled} → CANCELLED '${LEGACY_EXPIRED}' ${opts.fixStale ? "" : "(report only: pass --fix-stale to change them)"}`);
  if (opts.apply && opts.fixStale && stale.completed + stale.cancelled > 0) {
    await db.$executeRaw(Prisma.sql`
      UPDATE tournaments t
         SET status = CASE WHEN EXISTS (SELECT 1 FROM games g WHERE g."tournamentId" = t.id) THEN 'COMPLETED'::"TournamentStatus" ELSE 'CANCELLED'::"TournamentStatus" END,
             "completedAt" = CASE WHEN EXISTS (SELECT 1 FROM games g WHERE g."tournamentId" = t.id) THEN COALESCE(t."completedAt", ${EXPECTED_END}) ELSE t."completedAt" END,
             "cancelledReason" = CASE WHEN EXISTS (SELECT 1 FROM games g WHERE g."tournamentId" = t.id) THEN t."cancelledReason" ELSE ${LEGACY_EXPIRED} END,
             "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE ${staleSql(opts.now)} ${scope}`);
    stale.fixed = true;
  }

  const [cand] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM tournaments t WHERE ${CANDIDATE} ${scope}`);
  const candidates = cand?.n ?? 0;
  let changed = zeroCounts();
  let batches = 0;
  if (opts.apply) {
    batches = await eachBatch(async (cursor, limit) => {
      const rows = await db.$queryRaw<{ id: bigint; name: string; ref: string; slug: string | null; inviteCode: string | null }[]>(Prisma.sql`
        SELECT t.id, t.name, t."referenceId" AS ref, t.slug, t."inviteCode" FROM tournaments t
         WHERE ${CANDIDATE} ${scope} AND t.id > ${cursor} ORDER BY t.id LIMIT ${limit}`);
      if (rows.length === 0) return { last: null, size: 0 };
      for (let attempt = 0; ; attempt++) {
        try {
          const c = await db.$transaction((tx) => backfillBatch(tx, rows, attempt), { timeout: 120_000, maxWait: 10_000 });
          changed = add(changed, c);
          break;
        } catch (err) {
          if (!isUniqueViolation(err) || attempt + 1 >= MAX_ATTEMPTS) throw err;
          log(`  batch after id ${cursor}: a slug or invite code was taken meanwhile; retrying (attempt ${attempt + 2})`);
        }
      }
      log(`  batch: ${rows.length} tournament(s)`);
      return { last: rows.at(-1)!.id, size: rows.length };
    }, opts.batchSize ?? BATCH_SIZE);

    // Finalize every COMPLETED tournament that has no frozen standings (legacy, and stale rows completed above).
    await eachBatch(async (cursor, limit) => {
      const ts = await db.$queryRaw<{ id: bigint; finalizedAt: Date }[]>(Prisma.sql`
        SELECT t.id, (COALESCE(t."completedAt", t."endsAt", t."updatedAt") AT TIME ZONE 'UTC') AS "finalizedAt" FROM tournaments t
         WHERE t.status = 'COMPLETED' AND t."finalizedAt" IS NULL ${scope} AND t.id > ${cursor} ORDER BY t.id LIMIT ${limit}`);
      for (const t of ts) {
        changed.finalRanks += await finalizeOne(db, t, opts.now);
        changed.finalized++;
      }
      return { last: ts.at(-1)?.id ?? null, size: ts.length };
    }, opts.batchSize ?? BATCH_SIZE);
  } else {
    // Dry run: what each step would change, from the same predicates.
    const ids = Prisma.sql`SELECT t.id FROM tournaments t WHERE ${CANDIDATE} ${scope}`;
    const [d] = await db.$queryRaw<B7Counts[]>(Prisma.sql`
      SELECT
        (SELECT count(*) FROM tournaments t WHERE t.slug IS NULL ${scope})::int AS slugs,
        (SELECT count(*) FROM tournaments t WHERE t."inviteCode" IS NULL ${scope})::int AS "inviteCodes",
        (SELECT count(*) FROM (SELECT x.score, x.points, x."gamesPlayed", ${legacyGameSumsSql(Prisma.sql`x`)}
                                 FROM tournament_participants x WHERE x."tournamentId" IN (${ids}) AND x."joinOrder" IS NULL) k
          WHERE k.score IS DISTINCT FROM LEAST(32767, CASE WHEN k.games = k."gamesPlayed" THEN k.pts ELSE round(k.points * 2) END))::int AS scores,
        (SELECT count(*) FROM tournament_participants p WHERE p."tournamentId" IN (${ids}) AND p."joinOrder" IS NULL)::int AS "joinOrders",
        (SELECT count(*) FROM tournament_participants p WHERE p."tournamentId" IN (${ids}) AND p."displayName" IS NULL AND p."userId" IS NOT NULL)::int AS "displayNames",
        (SELECT count(*) FROM tournaments t WHERE t.id IN (${ids}) AND t."participantCount" <> (SELECT count(*) FROM tournament_participants p WHERE p."tournamentId" = t.id))::int AS counters,
        (SELECT count(*) FROM tournaments t WHERE t.id IN (${ids}) AND NOT EXISTS (SELECT 1 FROM tournament_positions x WHERE x."tournamentId" = t.id))::int AS positions,
        (SELECT count(*) FROM tournaments t WHERE t.id IN (${ids}) AND t.status IN ('LOBBY', 'ACTIVE') AND (t."lobbyOpensAt" IS NULL OR t."lateJoinUntil" IS NULL))::int AS lifecycle,
        (SELECT count(*) FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE g."tournamentId" IN (${ids}) AND g.status = 'COMPLETED'
            AND gp."tournamentPoints" IS NULL AND gp.result IN ('WIN', 'DRAW', 'LOSS'))::int AS "gamePoints",
        (SELECT count(*) FROM tournaments t WHERE t.status = 'COMPLETED' AND t."finalizedAt" IS NULL ${scope})::int AS finalized,
        (SELECT count(*) FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId"
          WHERE t.status = 'COMPLETED' AND t."finalizedAt" IS NULL ${scope})::int AS "finalRanks"`);
    changed = d!;
  }
  log(`${opts.apply ? "changed" : "would change"}  ${Object.entries(changed).map(([k, v]) => `${k} ${v}`).join(", ")}`);

  const verify = await verifyTournaments(db, opts.scope);
  const verifyFailures = verifyFailuresOf(verify);
  if (opts.apply) {
    await audit(db, {
      category: "SYSTEM",
      action: `backfill.${B7_NAME}`,
      actorKind: "SYSTEM",
      targetType: "backfill",
      targetId: B7_NAME,
      meta: { candidates, batches, ...changed, staleCompleted: stale.completed, staleCancelled: stale.cancelled, staleFixed: stale.fixed, verifyFailures },
    });
  }
  return { apply: opts.apply, candidates, batches, changed, stale, verify, verifyFailures };
}

async function main(): Promise<void> {
  const cli = parseP8Args(process.argv.slice(2), { flags: ["--fix-stale"] });
  const fixStale = cli.flags.has("--fix-stale");
  if (fixStale && !cli.apply) console.log("--fix-stale without --apply: the dry run reports the stale counts only");
  const log = (line: string) => console.log(line);
  const { db } = await openP8Db(log);
  try {
    const r = await backfillTournaments(db, { apply: cli.apply, fixStale, now: new Date(), log });
    log(`B7 tournaments: ${r.apply ? "applied" : "dry run"}; candidates ${r.candidates} in ${r.batches} batch(es); ` +
      `verification ${r.verifyFailures === 0 ? "clean" : `${r.verifyFailures} failure(s) ${JSON.stringify(r.verify)}`}`);
    if (r.apply && r.verifyFailures > 0) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) {
  main().catch((err) => reportFailure("tournaments", err));
}
