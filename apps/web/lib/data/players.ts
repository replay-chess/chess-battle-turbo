// Player profiles: the DAL behind `/u/[username]`, `/p/[username]` and the PLY / ME-19…21 routes (phase-10 plan §5.2,
// §7.3, §8.7, §8.14, §9.1; D1, D2, D4). Server-only.
//
// - getPublicPlayer(usernameKey): the ONE public loader (D2). `cachedData` (Next's data cache through the route seam)
//   keyed ["player-public", key], tag `player:{key}`, 60 s. On a miss: the header statement, then one parallel batch
//   (ratings, the 90-day rated rows, the recent 6 Replay games, the counts, linked accounts, milestones, the analysed
//   count). A PRIVATE target reads only what the limited projection shows (ratings, rated rows, linked). Its body is
//   the same for every caller (it never sees a viewer), so PLY-1 can be CDN-cached and the signed-in RSC reuses it.
// - loadOwnProfile(viewer): the same shape for the viewer's own page, live (all sources, private allowed, strengths).
// - readViewerRelation(viewerId, targetId): PLY-7's ONE statement: both block EXISTS and the head-to-head aggregate on
//   the viewer's rows (`game_players_h2h_idx`), with the last five games.
// - public games (PLY-3), rating history (PLY-2 / ME-19), milestones (PLY-5 / ME-21), search (PLY-6 / PLY-8).
//
// Every statement is a plain `Prisma.sql` builder exported for the EXPLAIN capture and the statement-count tests.
import "server-only";
import { cache } from "react";
import {
  DEFAULT_POOL,
  PLAYER_GAMES_TOTAL_CAP,
  STRENGTHS_MIN_ANALYSED,
  playerCacheTag,
  type MilestoneItem,
  type MilestonesData,
  type PlayerCard,
  type PlayerGamesMeta,
  type PlayerGamesQuery,
  type PlayerPublic,
  type PlayerViewer,
  type Pool,
  type RatingHistory,
} from "@repo/contracts/http/players";
import { initialsOf, usernameKeyOf, USERNAME_HISTORY_DAYS } from "@repo/contracts/http/profile.rules";
import { GAME_SOURCES_WIRE, type GameSourceWire } from "@repo/contracts/http/review";
import { Prisma } from "@repo/db";
import { parseRatings, parseWeaknessMetrics } from "@repo/db/json";
import { evaluateMilestones, nextGoals, type MilestoneEvaluation } from "@repo/domain/milestones/definitions";
import { cachedData } from "@/lib/api/context";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { buildRatingHistory, headlinePool, headlineRating, headlineText, RATING_HISTORY_WINDOW_DAYS, PROVISIONAL_GAMES } from "@/lib/profile/rating-history";
import { applyAccess, publicProjection, viewerProjection, type BlockRelation } from "@/lib/profile/visibility";
import { archiveCountsSql, archivePageSql, FINISHED, type ArchiveCountsRow, type ArchiveFilter, type ArchiveRow } from "@/lib/services/analysis/archive-sql";
import { decodeArchiveCursor, encodeArchiveCursor, gameRowOf } from "@/lib/services/analysis/archive";
import { DECORATIVE_FEN } from "@/lib/milestones/definitions";

const DAY_MS = 86_400_000;
/** PLY-1…5 and the guest page's data-cache lifetime (= the CDN s-maxage). */
export const PLAYER_DATA_CACHE_SEC = 60;
/** Recent games on the Overview. */
export const RECENT_GAMES = 6;
/** Milestone rows read per player (the catalogue has 8 kinds; per-pool and per-legend keys stay well under this). */
export const MILESTONE_ROWS = 60;
/** Milestones strip on the Overview. */
export const OVERVIEW_MILESTONES = 4;
/** NEXT goals shown after the achieved ones. */
export const NEXT_GOALS = 3;

const POOLS: readonly Pool[] = ["bullet", "blitz", "rapid", "classical", "daily"];
const poolOf = (timeClass: string | null | undefined): Pool | null => {
  const p = (timeClass ?? "").toLowerCase();
  return (POOLS as readonly string[]).includes(p) ? (p as Pool) : null;
};
const TIME_CLASS: Record<Pool, string> = { bullet: "BULLET", blitz: "BLITZ", rapid: "RAPID", classical: "CLASSICAL", daily: "DAILY" };
const num = (v: unknown): number => (typeof v === "bigint" ? Number(v) : typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0);
const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

// ── Statements ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The users row of a handle (`users_usernameKey_key`). */
export function playerHeaderSql(usernameKey: string): Prisma.Sql {
  return Prisma.sql`SELECT id, "referenceId" AS ref, username, "usernameKey", "displayName", name, "avatarUrl", "countryCode",
       bio, visibility::text AS visibility, "isActive", "createdAt"
  FROM users WHERE "usernameKey" = ${usernameKey} LIMIT 1`;
}

/** The users row by id (the own profile, the alias by ref). */
export function playerHeaderByIdSql(id: bigint): Prisma.Sql {
  return Prisma.sql`SELECT id, "referenceId" AS ref, username, "usernameKey", "displayName", name, "avatarUrl", "countryCode",
       bio, visibility::text AS visibility, "isActive", "createdAt"
  FROM users WHERE id = ${id} LIMIT 1`;
}

/** A handle renamed in the last 90 days → the current username (`username_history_pkey`). */
export function renamedHandleSql(oldKey: string, now: Date): Prisma.Sql {
  const since = new Date(now.getTime() - USERNAME_HISTORY_DAYS * DAY_MS);
  return Prisma.sql`SELECT u.username FROM username_history h JOIN users u ON u.id = h."userId"
 WHERE h."oldKey" = ${oldKey} AND h."changedAt" > ${since} AND u."isActive" AND u.username IS NOT NULL LIMIT 1`;
}

/** `player_ratings` rows (≤ 5, PK prefix). */
export function playerRatingsSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT pool::text AS pool, rating, games, peak, "peakAt" FROM player_ratings WHERE "userId" = ${userId}`;
}

/** The rated rows of every pool in the window, oldest first (`game_players_userId_endedAt_gameId_idx` range). */
export function ratedRowsSql(userId: bigint, since: Date, replayOnly: boolean, pool?: Pool): Prisma.Sql {
  const src = replayOnly ? Prisma.sql`AND gp.source = 'REPLAY'::"GameSource"` : Prisma.empty;
  const tc = pool ? Prisma.sql`AND gp."timeClass" = ${TIME_CLASS[pool]}::"TimeClass"` : Prisma.empty;
  return Prisma.sql`SELECT gp."timeClass"::text AS pool, gp."endedAt", gp."ratingBefore", gp."ratingAfter"
  FROM game_players gp
 WHERE gp."userId" = ${userId} AND gp."endedAt" > ${since} AND gp."ratingAfter" IS NOT NULL ${src} ${tc}
 ORDER BY gp."endedAt" ASC, gp."gameId" ASC`;
}

/** Linked accounts (≤ 2 rows; `linked_accounts_userId_provider_key`). */
export function linkedAccountsSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT provider::text AS provider, username, ratings FROM linked_accounts
 WHERE "userId" = ${userId} ORDER BY provider LIMIT 2`;
}

/** Milestone rows: achieved newest first, then the open goals (`user_milestones_userId_achievedAt_idx`). */
export function milestonesSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT kind, key, title, detail, fen, href, progress, target, "achievedAt" FROM user_milestones
 WHERE "userId" = ${userId} ORDER BY "achievedAt" DESC NULLS LAST, id ASC LIMIT ${MILESTONE_ROWS}`;
}

/**
 * The analysed-games count (the Strengths progress "0 / 20") and, for the own page only, the latest weakness snapshot
 * (`weakness_snapshots_pkey` backward). One statement.
 */
export function strengthsSql(userId: bigint, own: boolean): Prisma.Sql {
  const snapshot = own
    ? Prisma.sql`, (SELECT json_build_object('status', s.status::text, 'metrics', s.metrics) FROM weakness_snapshots s
                    WHERE s."userId" = ${userId} ORDER BY s."weekStart" DESC LIMIT 1) AS snapshot`
    : Prisma.empty;
  return Prisma.sql`SELECT (SELECT count(*) FROM game_players gp JOIN games g ON g.id = gp."gameId"
           WHERE gp."userId" = ${userId} AND g."analysisStatus" = 'DONE')::int AS analysed ${snapshot}`;
}

/**
 * PLY-7: both block directions and the head-to-head on the VIEWER's rows against the target (`game_players_h2h_idx`
 * ("userId", "opponentUserId", "endedAt" DESC)), finished games only, with the last five. One statement.
 */
export function viewerRelationSql(viewerId: bigint, targetId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT
  EXISTS (SELECT 1 FROM user_blocks WHERE "blockerId" = ${viewerId} AND "blockedId" = ${targetId}) AS "viewerBlocked",
  EXISTS (SELECT 1 FROM user_blocks WHERE "blockerId" = ${targetId} AND "blockedId" = ${viewerId}) AS "targetBlocked",
  (SELECT json_build_object('w', count(*) FILTER (WHERE gp.result = 'WIN'), 'd', count(*) FILTER (WHERE gp.result = 'DRAW'),
                            'l', count(*) FILTER (WHERE gp.result = 'LOSS'))
     FROM game_players gp WHERE gp."userId" = ${viewerId} AND gp."opponentUserId" = ${targetId} AND ${FINISHED}) AS counts,
  (SELECT COALESCE(json_agg(json_build_object('ref', r.ref, 'endedAt', to_char(r.at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                                               'result', r.result, 'openingName', r."openingName",
                                               'positionTitle', r."positionTitle") ORDER BY r.at DESC), '[]'::json) FROM (
     SELECT g."referenceId" AS ref, gp."endedAt" AS at, gp.result::text AS result, g."openingName",
            g.meta->'position'->>'name' AS "positionTitle"
       FROM game_players gp JOIN games g ON g.id = gp."gameId"
      WHERE gp."userId" = ${viewerId} AND gp."opponentUserId" = ${targetId} AND ${FINISHED}
      ORDER BY gp."endedAt" DESC LIMIT 5) r) AS recent`;
}

/**
 * PLY-6 / PLY-8: active players whose handle starts with `q` (`users_username_prefix_idx`, text_pattern_ops), the
 * exact handle first; with `viewerId`, users who blocked the viewer are left out (block lists are never returned).
 */
/**
 * The facts of the public headline rating (`headlineRating`) of the user `userId` (an SQL expression), as three
 * columns `ratings`, `rated`, `linked`: the pools' ratings, the Replay-rated games per pool since `since` (90 days),
 * and the linked accounts' ratings. Shared by the player search rows and the own profile (ME-6a's preview), so both
 * show the headline the public profile shows (verify-1 UI 7, 8). Each subquery reads its user's index prefix.
 */
export function headlineFactsColumns(userId: Prisma.Sql, since: Date): Prisma.Sql {
  return Prisma.sql`(SELECT COALESCE(json_agg(json_build_object('pool', pr.pool::text, 'rating', round(pr.rating)::int, 'games', pr.games)), '[]'::json)
          FROM player_ratings pr WHERE pr."userId" = ${userId}) AS ratings,
       (SELECT COALESCE(json_object_agg(t.pool, t.n), '{}'::json) FROM (
          SELECT gp."timeClass"::text AS pool, count(*)::int AS n FROM game_players gp
           WHERE gp."userId" = ${userId} AND gp."endedAt" > ${since} AND gp."ratingAfter" IS NOT NULL AND gp.source = 'REPLAY'::"GameSource"
           GROUP BY gp."timeClass") t) AS rated,
       (SELECT COALESCE(json_agg(json_build_object('provider', l.provider::text, 'username', l.username, 'ratings', l.ratings)), '[]'::json)
          FROM linked_accounts l WHERE l."userId" = ${userId}) AS linked`;
}

export type HeadlineFacts = { ratings: readonly RatingRow[] | null; rated: Record<string, number> | null; linked: readonly LinkedRow[] | null };

export function playerSearchSql(q: string, limit: number, viewerId: bigint | null, now: Date): Prisma.Sql {
  const key = usernameKeyOf(q.replace(/^@/, "").trim());
  const prefix = `${key.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const since = new Date(now.getTime() - RATING_HISTORY_WINDOW_DAYS * DAY_MS);
  const notBlocked =
    viewerId === null
      ? Prisma.empty
      : // The viewer is never their own suggestion (verify-2 UI N16), nor sees users who blocked them.
        Prisma.sql`AND u.id <> ${viewerId} AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b."blockerId" = u.id AND b."blockedId" = ${viewerId})`;
  // The headline's facts, as the public profile reads them (verify-1 UI 8: the row showed the most-played pool of all
  // time, the header the 90-day headline): the pools' ratings, the Replay-rated games per pool in the window, and the
  // linked accounts' ratings. ≤ 5 rows, each subquery on its own user's index prefix.
  return Prisma.sql`SELECT u.username, u."displayName", u.name, u."avatarUrl", ${headlineFactsColumns(Prisma.sql`u.id`, since)}
  FROM users u
 WHERE u."usernameKey" LIKE ${prefix} AND u."usernameKey" IS NOT NULL AND u."isActive" ${notBlocked}
 ORDER BY (u."usernameKey" = ${key}) DESC, u."usernameKey" ASC
 LIMIT ${limit}`;
}

// ── Row shapes ───────────────────────────────────────────────────────────────────────────────────────────────────
export type PlayerHeaderRow = {
  id: bigint;
  ref: string;
  username: string | null;
  usernameKey: string | null;
  displayName: string | null;
  name: string;
  avatarUrl: string | null;
  countryCode: string | null;
  bio: string | null;
  visibility: "PUBLIC" | "PRIVATE";
  isActive: boolean;
  createdAt: Date;
};
type RatingRow = { pool: string; rating: number; games: number; peak: number | null; peakAt: Date | null };
type RatedRow = { pool: string; endedAt: Date; ratingBefore: number | null; ratingAfter: number };
type LinkedRow = { provider: string; username: string; ratings: unknown };
type MilestoneRow = {
  kind: string;
  key: string;
  title: string;
  detail: string | null;
  fen: string | null;
  href: string | null;
  progress: number;
  target: number;
  achievedAt: Date | null;
};
type StrengthsRow = { analysed: number; snapshot?: { status: string; metrics: unknown } | null };
type RelationRow = {
  viewerBlocked: boolean;
  targetBlocked: boolean;
  counts: { w: number; d: number; l: number } | null;
  recent: { ref: string; endedAt: string; result: string; openingName: string | null; positionTitle: string | null }[];
};

// ── Pure assembly ────────────────────────────────────────────────────────────────────────────────────────────────
/** The name a profile shows: displayName, else the account name (cut to the card's 24). */
export function shownDisplayName(row: Pick<PlayerHeaderRow, "displayName" | "name" | "username">): string {
  const name = (row.displayName ?? "").trim() || (row.name ?? "").trim() || row.username || "Player";
  return name.slice(0, 24);
}

/**
 * The user-owned avatar only (D11: an R2 upload). The Clerk picture (`profilePictureUrl`, often a Google photo) is not
 * published on public profiles; with no upload the card shows initials on the ref's gradient (§8.16).
 */
export function publicAvatar(row: Pick<PlayerHeaderRow, "avatarUrl">): string | null {
  return row.avatarUrl && /^https?:\/\//.test(row.avatarUrl) ? row.avatarUrl : null;
}

function ratingsOf(rows: readonly RatingRow[]): PlayerPublic["player"]["ratings"] {
  const out: PlayerPublic["player"]["ratings"] = {};
  for (const r of rows) {
    const pool = poolOf(r.pool);
    if (!pool) continue;
    const rating = Math.round(num(r.rating));
    out[pool] = { rating, peak: r.peak === null ? rating : Math.max(num(r.peak), rating), games: num(r.games), provisional: num(r.games) < PROVISIONAL_GAMES };
  }
  return out;
}

function ratedPerPool(rows: readonly RatedRow[]): Partial<Record<Pool, number>> {
  const out: Partial<Record<Pool, number>> = {};
  for (const r of rows) {
    const pool = poolOf(r.pool);
    if (pool) out[pool] = (out[pool] ?? 0) + 1;
  }
  return out;
}

type LinkedView = PlayerPublic["player"]["linked"][number] & { ratings: Partial<Record<Pool, number | null>> };

function linkedOf(rows: readonly LinkedRow[], pool: Pool): LinkedView[] {
  return rows
    .map((r): LinkedView | null => {
      const provider = r.provider === "CHESSCOM" ? "chesscom" : r.provider === "LICHESS" ? "lichess" : null;
      if (!provider) return null;
      const parsed = parseRatings(r.ratings);
      const ratings: Partial<Record<Pool, number | null>> = {};
      for (const p of POOLS) {
        const entry = parsed[p];
        if (entry) ratings[p] = entry.rating;
      }
      return { provider, username: r.username.slice(0, 40), rating: ratings[pool] ?? null, ratings };
    })
    .filter((x): x is LinkedView => x !== null);
}

function decorativeFenOf(kind: string): string | null {
  return (DECORATIVE_FEN as Record<string, string | undefined>)[kind] ?? null;
}

function milestoneItem(r: Pick<MilestoneRow, "kind" | "key" | "title" | "detail" | "fen" | "href" | "progress" | "target"> & { achievedAt: Date | string | null }): MilestoneItem {
  const achieved = r.achievedAt === null ? null : asDate(r.achievedAt);
  return {
    kind: r.kind.slice(0, 40),
    key: r.key.slice(0, 80),
    title: r.title.slice(0, 80),
    detail: r.detail ? r.detail.slice(0, 160) : null,
    // §8.9: a milestone without a triggering game shows its kind's decorative position (verify-1 UI 10: blank square).
    fen: (r.fen ?? decorativeFenOf(r.kind))?.slice(0, 100) ?? null,
    href: r.href ? r.href.slice(0, 200) : null,
    progress: Math.max(0, Math.round(num(r.progress))),
    target: Math.max(0, Math.round(num(r.target))),
    achievedAt: achieved ? achieved.toISOString() : null,
  };
}

/** The catalogue's goals at zero progress (what a player with no stored rows works towards first). */
function startingGoals(now: Date): MilestoneEvaluation[] {
  return evaluateMilestones(
    { reviewedGames: 0, ratings: [], dayStreakBest: 0, bankFixed: 0, legendMates: [], legendSets: [], podiums: null },
    [],
    now,
  );
}

/** PLY-5 / ME-21: achieved (newest first), then the NEXT goals by progress. */
export function milestonesOf(rows: readonly MilestoneRow[], now: Date, nextN = NEXT_GOALS): MilestonesData {
  const achieved = rows.filter((r) => r.achievedAt !== null).map(milestoneItem);
  const open = rows.filter((r) => r.achievedAt === null);
  type Goal = Pick<MilestoneEvaluation, "kind" | "key" | "title" | "detail" | "fen" | "href" | "progress" | "target" | "achievedAt">;
  const goals: Goal[] =
    open.length > 0
      ? open.map((r) => ({ ...r, kind: r.kind as MilestoneEvaluation["kind"], achievedAt: null }))
      : rows.length === 0
        ? startingGoals(now)
        : [];
  const next = nextGoals(goals, nextN).map(milestoneItem);
  return { achieved: achieved.slice(0, 100), next: next.slice(0, 20) };
}

/** The Strengths card from a READY snapshot: what costs most, the clock sentence, the strength (each ≤ 80). */
export function strengthsOf(snapshot: StrengthsRow["snapshot"]): NonNullable<NonNullable<PlayerPublic["overview"]>["strengths"]> | null {
  if (!snapshot || snapshot.status !== "READY") return null;
  const metrics = parseWeaknessMetrics(snapshot.metrics);
  const top = metrics?.rows[0];
  if (!metrics || !top) return null;
  const cut = (s: string) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
  const phase = top.phaseMode ? ` in the ${top.phaseMode}` : "";
  return {
    costsMost: cut(`${top.label.toLowerCase()}${phase}`),
    clock: cut(metrics.breakdown?.clock?.sentence || "No clock pattern yet."),
    strength: cut(metrics.breakdown?.strengths[0] || "Keep playing: your strengths show after more games."),
    href: "/train/weakness",
  };
}

export type ProfileFacts = {
  header: PlayerHeaderRow;
  ratings: readonly RatingRow[];
  rated: readonly RatedRow[];
  linked: readonly LinkedRow[];
  recent: readonly ArchiveRow[];
  counts: ArchiveCountsRow | null;
  milestones: readonly MilestoneRow[];
  strengths: StrengthsRow | null;
};

/** The default pool: most rated games in 90 days (ties blitz > rapid > bullet), else blitz (§5.2). */
export function defaultPoolOf(rated: readonly RatedRow[]): Pool {
  return headlinePool(ratedPerPool(rated)) ?? DEFAULT_POOL;
}

/** The PlayerCard part of a header (search rows, the header). */
export function cardOf(header: Pick<PlayerHeaderRow, "username" | "displayName" | "name" | "avatarUrl">, headline: PlayerCard["headline"]): PlayerCard {
  const displayName = shownDisplayName(header);
  return {
    username: header.username ?? "",
    displayName,
    initials: initialsOf(displayName, header.username) || "?",
    avatarUrl: publicAvatar(header),
    headline,
  };
}

/** Assembles a PlayerPublic (full or limited) from the facts. `own` = the self view (all sources, strengths). */
export function assembleProfile(facts: ProfileFacts, now: Date, mode: { own: boolean; access: "full" | "limited" }): PlayerPublic {
  const { header } = facts;
  const pool = defaultPoolOf(facts.rated);
  const linked = linkedOf(facts.linked, pool);
  const ratings = ratingsOf(facts.ratings);
  const h = headlineRating({
    ratedGames90d: ratedPerPool(facts.rated),
    ratings: Object.fromEntries(Object.entries(ratings).map(([p, r]) => [p, { rating: r.rating, games: r.games }])),
    linked: linked.map((l) => ({ provider: l.provider, ratings: l.ratings })),
  });
  const gamesTotal = facts.counts ? Math.min(PLAYER_GAMES_TOTAL_CAP, num(mode.own ? facts.counts.all : facts.counts.filteredTotal)) : 0;
  const poolRows = facts.rated
    .filter((r) => poolOf(r.pool) === pool)
    .map((r) => ({ endedAt: asDate(r.endedAt), ratingBefore: r.ratingBefore === null ? null : num(r.ratingBefore), ratingAfter: num(r.ratingAfter) }));
  const ratingHistory: RatingHistory | null = poolRows.length > 0 ? buildRatingHistory({ pool, rows: poolRows, now }) : null;
  const analysed = facts.strengths ? num(facts.strengths.analysed) : 0;
  const milestones = milestonesOf(facts.milestones, now);
  const body: PlayerPublic = {
    player: {
      ...cardOf(header, h ? { label: h.label.slice(0, 40), rating: h.rating } : null),
      bio: header.bio,
      countryCode: header.countryCode,
      joinedAt: asDate(header.createdAt).toISOString(),
      visibility: header.visibility === "PRIVATE" ? "private" : "public",
      ratings,
      gamesTotal,
      gamesImported: mode.own && facts.counts ? num(facts.counts.chesscom ?? 0) + num(facts.counts.lichess ?? 0) : 0,
      linked: linked.map(({ provider, username, rating }) => ({ provider, username, rating })),
      ref: header.ref,
    },
    access: "full",
    overview: {
      defaultPool: pool,
      ratingHistory,
      recentGames: facts.recent.slice(0, RECENT_GAMES).map((r) => gameRowOf(r, now.getTime(), "UTC")),
      strengths: mode.own && analysed >= STRENGTHS_MIN_ANALYSED ? strengthsOf(facts.strengths?.snapshot ?? null) : null,
      strengthsProgress: { analysed: Math.min(analysed, 1_000_000), needed: STRENGTHS_MIN_ANALYSED },
      milestones: milestones.achieved.slice(0, OVERVIEW_MILESTONES),
    },
    states: { newUser: gamesTotal === 0, notLinked: linked.length === 0 },
  };
  return applyAccess(body, mode.access);
}

// ── Loaders ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** The header of a handle, or null. */
export async function readPlayerHeader(db: GamesDb, usernameKey: string): Promise<PlayerHeaderRow | null> {
  const rows = await db.$queryRaw<PlayerHeaderRow[]>(playerHeaderSql(usernameKey));
  return rows[0] ?? null;
}

/** The current username of a handle renamed in the last 90 days, or null. */
export async function readRenamedHandle(db: GamesDb, oldKey: string, now: Date): Promise<string | null> {
  const rows = await db.$queryRaw<{ username: string }[]>(renamedHandleSql(oldKey, now));
  return rows[0]?.username ?? null;
}

/** The parallel batch after the header. `own`: all sources + the snapshot; `limited`: only what a private card shows. */
export async function readProfileFacts(
  db: GamesDb,
  header: PlayerHeaderRow,
  now: Date,
  mode: { own: boolean; limited: boolean },
): Promise<ProfileFacts> {
  const since = new Date(now.getTime() - RATING_HISTORY_WINDOW_DAYS * DAY_MS);
  const replayOnly = !mode.own;
  const filter: ArchiveFilter = replayOnly ? { source: "replay" } : {};
  if (mode.limited) {
    const [ratings, rated, linked] = await Promise.all([
      db.$queryRaw<RatingRow[]>(playerRatingsSql(header.id)),
      db.$queryRaw<RatedRow[]>(ratedRowsSql(header.id, since, replayOnly)),
      db.$queryRaw<LinkedRow[]>(linkedAccountsSql(header.id)),
    ]);
    return { header, ratings, rated, linked, recent: [], counts: null, milestones: [], strengths: null };
  }
  const [ratings, rated, recent, counts, linked, milestones, strengths] = await Promise.all([
    db.$queryRaw<RatingRow[]>(playerRatingsSql(header.id)),
    db.$queryRaw<RatedRow[]>(ratedRowsSql(header.id, since, replayOnly)),
    db.$queryRaw<ArchiveRow[]>(archivePageSql(header.id, filter, null, RECENT_GAMES)),
    db.$queryRaw<ArchiveCountsRow[]>(archiveCountsSql(header.id, filter)),
    db.$queryRaw<LinkedRow[]>(linkedAccountsSql(header.id)),
    db.$queryRaw<MilestoneRow[]>(milestonesSql(header.id)),
    db.$queryRaw<StrengthsRow[]>(strengthsSql(header.id, mode.own)),
  ]);
  return { header, ratings, rated, linked, recent: recent.slice(0, RECENT_GAMES), counts: counts[0] ?? null, milestones, strengths: strengths[0] ?? null };
}

/** What the public loader answers (JSON-safe: it goes through the data cache). */
export type PublicPlayerResult =
  | { kind: "found"; usernameKey: string; userId: string; ref: string; access: "full" | "limited"; body: PlayerPublic }
  | { kind: "renamed"; username: string }
  | { kind: "missing" };

/** The uncached public read (header → rename lookup → batch). */
export async function loadPublicPlayer(db: GamesDb, usernameKey: string, now: Date): Promise<PublicPlayerResult> {
  const header = await readPlayerHeader(db, usernameKey);
  if (!header || !header.username) {
    const renamed = await readRenamedHandle(db, usernameKey, now);
    return renamed ? { kind: "renamed", username: renamed } : { kind: "missing" };
  }
  const projection = publicProjection({ ref: header.ref, visibility: header.visibility, isActive: header.isActive });
  if (!projection.found) return { kind: "missing" };
  const facts = await readProfileFacts(db, header, now, { own: false, limited: projection.access === "limited" });
  const body = assembleProfile(facts, now, { own: false, access: projection.access });
  return { kind: "found", usernameKey, userId: header.id.toString(), ref: header.ref, access: projection.access, body };
}

/**
 * D2: the ONE public loader (PLY-1, `/p/{u}`, the public part of `/u/{u}` for another player). Data cache keyed
 * ["player-public", key], tag `player:{key}`, 60 s; purged by profile edits, visibility and username changes, and
 * deletion. `now` is only used on a miss.
 */
export async function getPublicPlayer(db: GamesDb, usernameKey: string, now: Date): Promise<PublicPlayerResult> {
  const cached = await cachedData(
    async () => ({ at: now.getTime(), result: await loadPublicPlayer(db, usernameKey, now) }),
    ["player-public-v2", usernameKey],
    { tags: [playerCacheTag(usernameKey)], revalidate: PLAYER_DATA_CACHE_SEC },
  )();
  // The data cache serves an expired entry once while it revalidates in the background (stale-while-revalidate), so the
  // first view after an idle hour showed hours-old games and ratings (verify-2 UI N11). An entry older than
  // PLAYER_STALE_LIMIT_SEC is read fresh instead; the background revalidation still refreshes the cache.
  if (typeof cached?.at !== "number" || now.getTime() - cached.at > PLAYER_STALE_LIMIT_SEC * 1000) return loadPublicPlayer(db, usernameKey, now);
  return cached.result;
}

/** The oldest public body `getPublicPlayer` serves from the data cache: two revalidate windows. */
export const PLAYER_STALE_LIMIT_SEC = 2 * PLAYER_DATA_CACHE_SEC;

/** Who a handle names, for the sub-resources (PLY-2…5, PLY-7): JSON-safe, through the data cache. */
export type PlayerTarget =
  | {
      kind: "found";
      userId: string;
      ref: string;
      username: string;
      usernameKey: string;
      visibility: "PUBLIC" | "PRIVATE";
      displayName: string;
    }
  | { kind: "renamed"; username: string }
  | { kind: "missing" };

/** The uncached target read: the header statement (+ the rename lookup on a miss). */
export async function loadPlayerTarget(db: GamesDb, usernameKey: string, now: Date): Promise<PlayerTarget> {
  const header = await readPlayerHeader(db, usernameKey);
  if (!header || !header.username) {
    const renamed = await readRenamedHandle(db, usernameKey, now);
    return renamed ? { kind: "renamed", username: renamed } : { kind: "missing" };
  }
  if (!publicProjection({ ref: header.ref, visibility: header.visibility, isActive: header.isActive }).found) return { kind: "missing" };
  return {
    kind: "found",
    userId: header.id.toString(),
    ref: header.ref,
    username: header.username,
    usernameKey,
    visibility: header.visibility,
    displayName: shownDisplayName(header),
  };
}

/** The target of a handle, data-cached ["player-target", key] under the same `player:{key}` tag (0 statements on a hit). */
export function getPlayerTarget(db: GamesDb, usernameKey: string, now: Date): Promise<PlayerTarget> {
  return cachedData(() => loadPlayerTarget(db, usernameKey, now), ["player-target", usernameKey], {
    tags: [playerCacheTag(usernameKey)],
    revalidate: PLAYER_DATA_CACHE_SEC,
  })();
}

/** The own profile (live, all sources, strengths). Null when the viewer's row has no username yet. */
export async function loadOwnProfile(db: GamesDb, viewerId: bigint, now: Date): Promise<{ header: PlayerHeaderRow; body: PlayerPublic } | null> {
  const rows = await db.$queryRaw<PlayerHeaderRow[]>(playerHeaderByIdSql(viewerId));
  const header = rows[0];
  if (!header || !header.username || !header.isActive) return null;
  const facts = await readProfileFacts(db, header, now, { own: true, limited: false });
  return { header, body: assembleProfile(facts, now, { own: true, access: "full" }) };
}

/** The viewer's own username (the `/profile` redirect). One PK read, memoised per request. */
export const readOwnUsername = cache(async (db: GamesDb, viewerId: bigint): Promise<string | null> => {
  const rows = await db.$queryRaw<{ username: string | null }[]>(Prisma.sql`SELECT username FROM users WHERE id = ${viewerId}`);
  return rows[0]?.username ?? null;
});

/** PLY-7 facts. */
export async function readViewerRelation(db: GamesDb, viewerId: bigint, targetId: bigint): Promise<RelationRow> {
  const rows = await db.$queryRaw<RelationRow[]>(viewerRelationSql(viewerId, targetId));
  return rows[0] ?? { viewerBlocked: false, targetBlocked: false, counts: { w: 0, d: 0, l: 0 }, recent: [] };
}

const RESULT_WORD: Record<string, string> = { WIN: "you won", LOSS: "you lost", DRAW: "you drew" };

/** "Last game today: you won the Opera Game position" (≤ 120). */
export function h2hSummary(last: RelationRow["recent"][number], now: Date): string {
  const at = asDate(last.endedAt);
  const days = Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())) / DAY_MS);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const what = last.positionTitle?.trim() || last.openingName?.trim();
  const text = `Last game ${when}: ${RESULT_WORD[last.result] ?? "you played"}${what ? ` the ${what}` : ""}`;
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

/** PLY-7's DTO from the projection and the relation row (ticket signed by the caller). */
export function playerViewerOf(input: {
  viewer: { ref: string; member: boolean };
  target: Pick<PlayerHeaderRow, "ref" | "visibility" | "isActive">;
  relation: RelationRow;
  presenceTicket: (allowed: boolean) => string | null;
  now: Date;
}): PlayerViewer | null {
  const blocks: BlockRelation = { viewerBlockedTarget: input.relation.viewerBlocked, targetBlockedViewer: input.relation.targetBlocked };
  const proj = viewerProjection(input.viewer, { ref: input.target.ref, visibility: input.target.visibility, isActive: input.target.isActive }, blocks);
  if (!proj.found) return null;
  const counts = input.relation.counts ?? { w: 0, d: 0, l: 0 };
  const recent = input.relation.recent ?? [];
  const last = recent[0];
  return {
    relation: proj.relation,
    access: proj.access,
    canChallenge: proj.canChallenge,
    blocked: proj.blocked,
    presenceTicket: input.presenceTicket(proj.presence),
    h2h: proj.h2h
      ? {
          w: num(counts.w),
          d: num(counts.d),
          l: num(counts.l),
          recent: recent.slice(0, 5).map((r) => ({ gameRef: r.ref, playedAt: asDate(r.endedAt).toISOString() })),
          last: last
            ? { gameRef: last.ref, summary: h2hSummary(last, input.now), playedAt: asDate(last.endedAt).toISOString(), href: `/review/${last.ref}` }
            : null,
        }
      : null,
  };
}

/** PLY-2 / ME-19: one pool's history over 90 days (`replayOnly` on the public route). */
export async function readRatingHistory(db: GamesDb, userId: bigint, pool: Pool, now: Date, replayOnly: boolean): Promise<RatingHistory> {
  const since = new Date(now.getTime() - RATING_HISTORY_WINDOW_DAYS * DAY_MS);
  const rows = await db.$queryRaw<RatedRow[]>(ratedRowsSql(userId, since, replayOnly, pool));
  return buildRatingHistory({
    pool,
    rows: rows.map((r) => ({ endedAt: asDate(r.endedAt), ratingBefore: r.ratingBefore === null ? null : num(r.ratingBefore), ratingAfter: num(r.ratingAfter) })),
    now,
  });
}

/** The default pool of a player (the 90-day rated rows of every pool; PLY-2/4 without `?pool`). */
export async function readDefaultPool(db: GamesDb, userId: bigint, now: Date, replayOnly: boolean): Promise<Pool> {
  const since = new Date(now.getTime() - RATING_HISTORY_WINDOW_DAYS * DAY_MS);
  return defaultPoolOf(await db.$queryRaw<RatedRow[]>(ratedRowsSql(userId, since, replayOnly)));
}

/** PLY-5 / ME-21. */
export async function readMilestones(db: GamesDb, userId: bigint, now: Date): Promise<MilestonesData> {
  return milestonesOf(await db.$queryRaw<MilestoneRow[]>(milestonesSql(userId)), now);
}

/** PLY-3's archive filter: Replay games only (§14 Q3), the result, pool, legend and search filters. */
export function publicGamesFilter(query: Pick<PlayerGamesQuery, "result" | "pool" | "legend" | "q">): ArchiveFilter {
  const filter: ArchiveFilter = { source: "replay" };
  if (query.result) filter.result = [query.result];
  if (query.pool && query.pool !== "daily") filter.tc = [query.pool];
  if (query.legend) filter.legend = true;
  if (query.q) filter.q = query.q;
  return filter;
}

/** The own Games tab's source chips as an archive filter (all sources when every chip is on). */
export function ownSourcesOf(src: string | undefined): GameSourceWire[] | undefined {
  const list = (src ?? "").split(",").filter((s): s is GameSourceWire => (GAME_SOURCES_WIRE as readonly string[]).includes(s));
  return list.length && list.length < GAME_SOURCES_WIRE.length ? list : undefined;
}

/**
 * PLY-3: a page of the target's Replay games (keyset `LIMIT limit + 1`) and, on page 1 or `limit=0`, the filtered
 * total (capped) — the counts statement runs only then (AP-38).
 */
export async function readPublicGames(
  db: GamesDb,
  userId: bigint,
  query: PlayerGamesQuery,
  now: Date,
): Promise<{ rows: ReturnType<typeof gameRowOf>[]; meta: PlayerGamesMeta }> {
  const filter = publicGamesFilter(query);
  const cursor = decodeArchiveCursor(query.cursor);
  const withTotal = cursor === null || query.limit === 0;
  const [rows, counts] = await Promise.all([
    query.limit > 0 ? db.$queryRaw<ArchiveRow[]>(archivePageSql(userId, filter, cursor, query.limit)) : Promise.resolve([] as ArchiveRow[]),
    withTotal ? db.$queryRaw<ArchiveCountsRow[]>(archiveCountsSql(userId, filter)) : Promise.resolve(null),
  ]);
  const page = rows.slice(0, query.limit);
  const nextCursor = query.limit > 0 && rows.length > query.limit ? encodeArchiveCursor(page[page.length - 1]!) : null;
  const meta: PlayerGamesMeta = { nextCursor };
  if (counts) meta.total = Math.min(PLAYER_GAMES_TOTAL_CAP, num(counts[0]?.filteredTotal ?? 0));
  return { rows: page.map((r) => gameRowOf(r, now.getTime(), "UTC")), meta };
}


/** PLY-6 / PLY-8 rows → cards, with the headline the player's public profile shows ("BLITZ 1032?" there → Blitz 1032). */
export async function searchPlayers(db: GamesDb, q: string, limit: number, viewerId: bigint | null, now: Date): Promise<PlayerCard[]> {
  type Row = {
    username: string;
    displayName: string | null;
    name: string;
    avatarUrl: string | null;
    ratings: RatingRow[] | null;
    rated: Record<string, number> | null;
    linked: LinkedRow[] | null;
  };
  const rows = await db.$queryRaw<Row[]>(playerSearchSql(q, limit, viewerId, now));
  return rows.map((r) => cardOf(r, searchHeadline(r)));
}

/** The public profile's headline (`headlineRating`) from `headlineFactsColumns`' facts. */
export function headlineOfFacts(r: HeadlineFacts): ReturnType<typeof headlineRating> {
  const ratedGames90d: Partial<Record<Pool, number>> = {};
  for (const [k, n] of Object.entries(r.rated ?? {})) {
    const pool = poolOf(k);
    if (pool) ratedGames90d[pool] = num(n);
  }
  const ratings = ratingsOf((r.ratings ?? []).map((x) => ({ ...x, peak: null, peakAt: null })));
  const pool = headlinePool(ratedGames90d) ?? DEFAULT_POOL;
  return headlineRating({
    ratedGames90d,
    ratings: Object.fromEntries(Object.entries(ratings).map(([p, x]) => [p, { rating: x.rating, games: x.games }])),
    linked: linkedOf(r.linked ?? [], pool).map((l) => ({ provider: l.provider, ratings: l.ratings })),
  });
}

/** The public profile's headline rule on one search row's facts (a card's label and rating). */
export function searchHeadline(r: HeadlineFacts): PlayerCard["headline"] {
  const h = headlineOfFacts(r);
  return h ? { label: h.label.slice(0, 40), rating: h.rating } : null;
}

/** "BLITZ 1032?": the header's meta text of the same facts (the own profile's edit preview), or null. */
export function headlineTextOfFacts(r: HeadlineFacts): string | null {
  const h = headlineOfFacts(r);
  return h ? headlineText(h).slice(0, 40) : null;
}
