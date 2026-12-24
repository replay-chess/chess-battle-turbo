// The tournament DAL and the routes' shared side effects (phase-12 plan §5.2-5.6 server side, §7.2, §9.2-9.4,
// §10.1, §10.3, D12-8, D12-9, D12-17). Used by the TOU-* routes, the pages (P12-E2) and the admin service.
//
// Reads (each ONE statement unless noted; every one handles a deleted player: participant / host `userId` NULL):
//   listTournaments(tab, cursor, limit, now)   TOU-1: page 1 adds the counts (2 statements); Data Cache 15 s,
//                                             `tournaments:list`; invite-only, cancelled and legacy (no slug) rows never
//   getTournamentSnapshot(slug, now)           TOU-2: the detail + the top-board hint (2 statements in parallel); Data
//                                             Cache 30 s, `tournament:<slug>`; null for an unknown slug or a tournament
//                                             cancelled more than 24 h ago. Never writes (AA F-22)
//   getStandings(slug, after, limit, minVersion)  TOU-6: Data Cache 5 s, `tournament:<slug>:standings`; a `minVersion`
//                                             above the cached version reads the database directly (§9.3)
//   getParticipants(slug, after, limit, q)    TOU-3 (by seed; `q` escaped)
//   getResults(slug)                          TOU-11: the frozen document (one PK read); Data Cache 3,600 s
//   getInvite(code, tag, now)                 TOU-12: by invite code; the inviter from the verified tag only
//   getMyTournamentState(viewer, slug)        TOU-7 (uncached; one statement)
//   getMyResults(viewer, slug)                TOU-11m (uncached; one statement)
//   listMyTournaments(viewer, statuses, limit, now)  TOU-13 (one statement; `card` for invite-only rows only)
// Effects (never throw):
//   purgeTournamentPages(slug, kinds)         `revalidateTag` for the Data Cache: IN the handler, synchronously (below)
//   purgeTournamentCdn(tags)                  `invalidateByTag` for the CDN copies: from `after()`
//   purgeTournament(slug, kinds)              both, for code that runs inside the handler's own await chain (cron, hooks)
//   captureTournamentEvent / captureAdminAction   posthog-node server events (`distinct_id` = the actor's ref)
// Test seams: setTournamentPurger, setTournamentEventSink (node:test has no Next incremental cache or Vercel runtime).
//
// Server code without `import "server-only"`: the tsx contract and authz walkers load every route module.
import { tournamentsServerEvents, adminServerEvents, type EventProps } from "@repo/analytics";
import { revalidateTag } from "next/cache";
import {
  TOURNAMENTS_LIST_TAG,
  TOURNAMENTS_SCHEDULE_TAG,
  TOURNAMENTS_TAG,
  tournamentStandingsTag,
  tournamentTag,
  type InviteData,
  type ListTournamentsData,
  type PersonLite,
  type MyTournamentItem,
  type MyTournamentState,
  type ResultsData,
  type StandingsData,
  type TournamentSnapshot,
} from "@repo/contracts/http/tournaments";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { Prisma } from "@repo/db";
import { parseFinalStandings, type FinalStandingsRowV1 } from "@repo/db/json";
import type { SqlClient } from "@repo/db/live";
import {
  CARD_COLUMNS_SQL,
  CARD_JOIN_SQL,
  cardRowOf,
  clockOf,
  epochMs,
  initialsOf,
  isoOf,
  msOf,
  personColumnsSql,
  personFromRow,
  personLite,
  standingSourceOf,
  topBoardView,
  tournamentCard,
  tournamentDetail,
  utcTs,
  type CardRow,
  type PersonSource,
  type PositionSource,
  type TopBoardSource,
} from "@repo/domain/tournaments/dto";
import { inviteUrl as buildInviteUrl, inviterTag, verifyInviterTag } from "@repo/domain/tournaments/invite";
import { DELETED_PLAYER_NAME } from "@repo/domain/tournaments/limits";
import { joinStateOf, derivePhase, type TournamentStatus } from "@repo/domain/tournaments/phase";
import {
  frozenStandingRow,
  myTournamentState,
  participantRow,
  readMyResults,
  readMyResultsGated,
  readMyState,
  readParticipantsPage,
  readStandingsPage,
  standingsRows,
} from "@repo/domain/tournaments/standings";
import { getRouteDeps } from "@/lib/api/context";
import { ApiError } from "@/lib/api/api-error";
import { respondWith } from "@/lib/api/respond";
import type { Viewer } from "@/lib/auth/viewer";
import { tournamentInviteSecret, tournamentInviteSecretConfigured } from "@/lib/env-server";
import { appOrigin } from "@/lib/site-url";

// ── Database access ─────────────────────────────────────────────────────────────────────────────────────────────────
/** lib/prisma through rawDb (Next bundles @repo/db's Prisma.Sql apart from lib/prisma's runtime copy). */
export async function tournamentDb(): Promise<SqlClient> {
  const [{ rawDb }, { prisma }] = await Promise.all([import("@/lib/games/snapshot.server"), import("@/lib/prisma")]);
  return rawDb(prisma);
}

/** An interactive-transaction runner over lib/prisma for the domain use cases (each tx client wrapped with rawDb). */
export async function tournamentTx(): Promise<{
  $transaction<T>(fn: (tx: SqlClient) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
}> {
  const [{ rawDb }, { prisma }] = await Promise.all([import("@/lib/games/snapshot.server"), import("@/lib/prisma")]);
  return { $transaction: (fn, options) => prisma.$transaction((tx) => fn(rawDb(tx)), options) };
}

function cached<T>(fn: () => Promise<T>, key: string[], tags: string[], revalidate: number): Promise<T> {
  return getRouteDeps().dataCache(fn, key, { tags, revalidate })();
}

export const LIST_CACHE_SEC = 15;
export const SNAPSHOT_CACHE_SEC = 30;
export const STANDINGS_CACHE_SEC = 5;
export const RESULTS_CACHE_SEC = 3_600;
/** TOU-2 answers 404 for a tournament cancelled longer ago than this. */
export const CANCELLED_VISIBLE_MS = 24 * 3_600_000;

// ── TOU-1 list ──────────────────────────────────────────────────────────────────────────────────────────────────────
type Tab = "live" | "upcoming" | "finished";
const TAB_STATUS: Record<Tab, TournamentStatus> = { live: "ACTIVE", upcoming: "LOBBY", finished: "COMPLETED" };

export interface ListRows {
  counts?: { live: number; upcoming: number; finished: number };
  rows: CardRow[];
  nextCursor: string | null;
}

export function listCountsSql(): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*) FILTER (WHERE status = 'ACTIVE')::int AS live, count(*) FILTER (WHERE status = 'LOBBY')::int AS upcoming,
           count(*) FILTER (WHERE status = 'COMPLETED')::int AS finished
      FROM tournaments WHERE visibility = 'PUBLIC' AND slug IS NOT NULL AND status IN ('ACTIVE', 'LOBBY', 'COMPLETED')`;
}

export function listPageSql(tab: Tab, after: [number, string] | null, limit: number): Prisma.Sql {
  const finished = tab === "finished";
  const keyCol = finished ? 't."completedAt"' : 't."scheduledStartAt"';
  const keyset = after
    ? finished
      ? Prisma.sql`AND (t."completedAt", t.id) < (${utcTs(new Date(after[0]))}, ${BigInt(after[1])}::bigint)`
      : Prisma.sql`AND (t."scheduledStartAt", t.id) > (${utcTs(new Date(after[0]))}, ${BigInt(after[1])}::bigint)`
    : Prisma.empty;
  return Prisma.sql`
    SELECT ${CARD_COLUMNS_SQL}, ${epochMs(keyCol)} AS "keyMs"
      FROM tournaments t ${CARD_JOIN_SQL}
     WHERE t.visibility = 'PUBLIC' AND t.slug IS NOT NULL AND t.status = ${TAB_STATUS[tab]}::"TournamentStatus"
       ${finished ? Prisma.sql`AND t."completedAt" IS NOT NULL` : Prisma.empty} ${keyset}
     ORDER BY ${Prisma.raw(keyCol)} ${Prisma.raw(finished ? "DESC" : "ASC")}, t.id ${Prisma.raw(finished ? "DESC" : "ASC")}
     LIMIT ${limit + 1}`;
}

export async function readListRows(db: SqlClient, tab: Tab, cursor: string | null, limit: number): Promise<ListRows> {
  let after: [number, string] | null = null;
  if (cursor) {
    const parts = decodeCursor<[number, string]>(cursor, 2);
    if (!parts || typeof parts[0] !== "number" || typeof parts[1] !== "string" || !/^\d{1,20}$/.test(parts[1])) {
      throw new ApiError("validation_failed", { fields: { cursor: "Invalid cursor" } });
    }
    after = parts;
  }
  const [counts, rows] = await Promise.all([
    cursor ? Promise.resolve(null) : db.$queryRaw<{ live: number; upcoming: number; finished: number }[]>(listCountsSql()),
    db.$queryRaw<Record<string, unknown>[]>(listPageSql(tab, after, limit)),
  ]);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    ...(counts ? { counts: { live: Number(counts[0]?.live ?? 0), upcoming: Number(counts[0]?.upcoming ?? 0), finished: Number(counts[0]?.finished ?? 0) } } : {}),
    rows: page.map(cardRowOf),
    nextCursor: more && last ? encodeCursor([msOf(last.keyMs) ?? 0, String(last.id)]) : null,
  };
}

export async function listTournaments(tab: Tab, cursor: string | null, limit: number, now: Date): Promise<{ data: ListTournamentsData; nextCursor: string | null }> {
  const db = await tournamentDb();
  const raw = await cached(() => readListRows(db, tab, cursor, limit), ["tournaments-list", "v1", tab, cursor ?? "", String(limit)], [TOURNAMENTS_LIST_TAG], LIST_CACHE_SEC);
  return {
    data: { ...(raw.counts ? { counts: raw.counts } : {}), items: raw.rows.map((r) => tournamentCard(r, now)) },
    nextCursor: raw.nextCursor,
  };
}

// ── TOU-2 snapshot ──────────────────────────────────────────────────────────────────────────────────────────────────
export interface SnapshotRaw {
  card: CardRow;
  standingsVersion: number;
  cancelledReason: string | null;
  updatedAtMs: number;
  positions: PositionSource[];
  host: PersonSource | null;
  hint: TopBoardSource | null;
}

export function snapshotSql(slug: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${CARD_COLUMNS_SQL}, t."standingsVersion", t."cancelledReason", ${epochMs('t."updatedAt"')} AS "updatedAtMs",
           (SELECT json_agg(json_build_object('order', tp."order", 'fen', tp.fen, 'label', tp.label, 'note', tp.note) ORDER BY tp."order")
              FROM tournament_positions tp WHERE tp."tournamentId" = t.id) AS positions,
           (h.id IS NOT NULL) AS "hasHost", ${personColumnsSql("h", null, "host")}
      FROM tournaments t ${CARD_JOIN_SQL}
      LEFT JOIN users h ON h.id = t."hostUserId"
     WHERE t.slug = ${slug}`;
}

const sideCols = (r: string, u: string, prefix: string) =>
  Prisma.raw(
    `${r}.rank AS "${prefix}Rank", ${r}."gamesPlayed" AS "${prefix}Games", ${r}.score AS "${prefix}Score", ${r}.wins AS "${prefix}W",` +
      ` ${r}.draws AS "${prefix}D", ${r}.losses AS "${prefix}L", ${r}.streak AS "${prefix}Streak", ${r}.fire AS "${prefix}Fire",` +
      ` ${u}."referenceId" AS "${prefix}Ref", ${u}.username AS "${prefix}Username", ${u}."displayName" AS "${prefix}Udn",` +
      ` ${u}.name AS "${prefix}Name", ${r}."displayName" AS "${prefix}Snap", ${u}."avatarUrl" AS "${prefix}Avatar",` +
      ` ${u}."profilePictureUrl" AS "${prefix}Picture", ${r}."ratingAtJoin" AS "${prefix}Rating"`,
  );

/** The top-board hint (§7.2 TOU-2): the live game of the best-ranked player, from its last checkpoint. */
export function topBoardHintSql(slug: string): Prisma.Sql {
  return Prisma.sql`
    WITH t AS (SELECT id FROM tournaments WHERE slug = ${slug}),
    r AS (SELECT p.*, ROW_NUMBER() OVER (ORDER BY p.score DESC, p."gamesPlayed", p."joinOrder") AS rank
            FROM tournament_participants p JOIN t ON p."tournamentId" = t.id WHERE p."withdrawnAt" IS NULL)
    SELECT g."referenceId" AS "gameRef", COALESCE(g.fen, g."startingFen") AS fen, right(g.moves, 9) AS tail, g."plyCount",
           g."startPly", g."whiteTimeMs", g."blackTimeMs", g."clockRunning", ${epochMs('g."lastMoveAt"')} AS "lastMoveAtMs",
           ${sideCols("rw", "uw", "w")}, ${sideCols("rb", "ub", "b")}
      FROM games g JOIN t ON g."tournamentId" = t.id
      LEFT JOIN r rw ON rw."userId" = g."whitePlayerId" LEFT JOIN users uw ON uw.id = g."whitePlayerId"
      LEFT JOIN r rb ON rb."userId" = g."blackPlayerId" LEFT JOIN users ub ON ub.id = g."blackPlayerId"
     WHERE g.status = 'IN_PROGRESS'
     ORDER BY LEAST(rw.rank, rb.rank) NULLS LAST, g."startedAt" NULLS LAST
     LIMIT 1`;
}

function hintSide(r: Record<string, unknown>, p: "w" | "b"): TopBoardSource["white"] {
  const s = standingSourceOf({
    rank: r[`${p}Rank`],
    games: r[`${p}Games`],
    score: r[`${p}Score`],
    w: r[`${p}W`],
    d: r[`${p}D`],
    l: r[`${p}L`],
    streak: r[`${p}Streak`],
    fire: r[`${p}Fire`],
  });
  return { ...s, person: personFromRow(r, p), rankOrNull: r[`${p}Rank`] === null || r[`${p}Rank`] === undefined ? null : Number(r[`${p}Rank`]) };
}

export async function readSnapshotRaw(db: SqlClient, slug: string): Promise<SnapshotRaw | null> {
  const [rows, hints] = await Promise.all([
    db.$queryRaw<Record<string, unknown>[]>(snapshotSql(slug)),
    db.$queryRaw<Record<string, unknown>[]>(topBoardHintSql(slug)),
  ]);
  const r = rows[0];
  if (!r) return null;
  const h = hints[0];
  const positions = Array.isArray(r.positions)
    ? (r.positions as Record<string, unknown>[]).map((p) => ({
        order: Number(p.order),
        fen: String(p.fen),
        label: String(p.label ?? ""),
        note: typeof p.note === "string" ? p.note : null,
      }))
    : [];
  return {
    card: cardRowOf(r),
    standingsVersion: Number(r.standingsVersion ?? 0),
    cancelledReason: typeof r.cancelledReason === "string" ? r.cancelledReason : null,
    updatedAtMs: msOf(r.updatedAtMs) ?? 0,
    positions,
    host: r.hasHost === true ? personFromRow(r, "host") : null,
    hint: h
      ? {
          gameRef: String(h.gameRef),
          fen: String(h.fen),
          tail: typeof h.tail === "string" ? h.tail : null,
          plyCount: Number(h.plyCount ?? 0),
          startPly: Number(h.startPly ?? 0),
          whiteTimeMs: h.whiteTimeMs === null || h.whiteTimeMs === undefined ? null : Number(h.whiteTimeMs),
          blackTimeMs: h.blackTimeMs === null || h.blackTimeMs === undefined ? null : Number(h.blackTimeMs),
          clockRunning: typeof h.clockRunning === "string" ? h.clockRunning : null,
          lastMoveAtMs: msOf(h.lastMoveAtMs),
          white: hintSide(h, "w"),
          black: hintSide(h, "b"),
        }
      : null,
  };
}

export function snapshotOf(raw: SnapshotRaw, now: Date): TournamentSnapshot | null {
  if (raw.card.status === "CANCELLED" && now.getTime() - raw.updatedAtMs > CANCELLED_VISIBLE_MS) return null;
  return {
    tournament: tournamentDetail(raw.card, { host: raw.host, positions: raw.positions, cancelledReason: raw.cancelledReason }, now),
    standingsVersion: raw.standingsVersion,
    topBoardHint: raw.hint && (raw.card.status === "ACTIVE") ? topBoardView(raw.hint) : null,
    serverNow: now.getTime(),
  };
}

/** TOU-2 and the pages: the snapshot, or null (unknown, or cancelled more than a day ago). */
export async function getTournamentSnapshot(slug: string, now: Date): Promise<TournamentSnapshot | null> {
  const db = await tournamentDb();
  const raw = await cached(() => readSnapshotRaw(db, slug), ["tournament-snapshot", "v1", slug], [tournamentTag(slug)], SNAPSHOT_CACHE_SEC);
  return raw ? snapshotOf(raw, now) : null;
}

/**
 * fix-r16 item 1: an invite-only arena's current invite code (null for a public arena or an unknown slug). Server-side
 * only: never in a public response (D12-8); the access rule (features/tournaments/access.ts) compares against it.
 */
export async function inviteCodeOf(slug: string): Promise<string | null> {
  const db = await tournamentDb();
  return cached(
    async () => {
      const rows = await db.$queryRaw<{ code: string | null }[]>(
        Prisma.sql`SELECT "inviteCode" AS code FROM tournaments WHERE slug = ${slug} AND visibility = 'INVITE'`,
      );
      return rows[0]?.code ?? null;
    },
    ["tournament-invite-code", "v1", slug],
    [tournamentTag(slug)],
    SNAPSHOT_CACHE_SEC,
  );
}

/**
 * fix-r16 item 1: whether this viewer may see the arena, and the code the client must send with its public reads
 * (`c`, so a participant's or admin's refetch of an invite-only arena is answered). `accessCode` is null for public
 * arenas and for viewers who may not see it.
 */
export async function arenaAccessFor(
  slug: string,
  snapshot: TournamentSnapshot,
  viewer: Viewer | null,
  presentedCode: string | null | undefined,
): Promise<{ allowed: boolean; accessCode: string | null }> {
  if (snapshot.tournament.visibility !== "invite") return { allowed: true, accessCode: null };
  const { canSeeArena } = await import("@/features/tournaments/access");
  const [inviteCode, me] = await Promise.all([inviteCodeOf(slug), viewer ? getMyTournamentState(viewer, slug) : Promise.resolve(null)]);
  const allowed = canSeeArena({
    visibility: "invite",
    inviteCode,
    presentedCode,
    participant: me?.participant === true,
    host: me?.isHost === true,
    admin: viewer?.role === "admin",
  });
  return { allowed, accessCode: allowed ? inviteCode : null };
}

/**
 * fix-r16 item 1: the public reads of an invite-only arena answer only with its code (`c`), else 404 as unknown.
 * `visibility`, when the caller already read it (TOU-2's snapshot), spares the code read for a public arena.
 */
export async function requireArenaCode(slug: string, url: string, visibility?: "public" | "invite"): Promise<void> {
  if (visibility === "public") return;
  const code = await inviteCodeOf(slug);
  if (code === null) return; // public (or unknown: the read itself answers 404)
  const { inviteCodeMatches } = await import("@/features/tournaments/access");
  if (!inviteCodeMatches(code, new URL(url).searchParams.get("c"))) throw new ApiError("not_found");
}

/** fix-r16 item 1: the `c` (invite code) of a public read's URL; the query schemas drop unknown keys, so it is read raw. */
export function codeParam(url: string): string | null {
  return new URL(url).searchParams.get("c");
}

/** fix-r16 item 1: a read's gate column (null/undefined: public) against the presented `c`. */
async function codeAdmits(inviteCode: string | null | undefined, presented: string | null): Promise<boolean> {
  if (typeof inviteCode !== "string") return true;
  if (!inviteCode) return false;
  const { inviteCodeMatches } = await import("@/features/tournaments/access");
  return inviteCodeMatches(inviteCode, presented);
}

// ── TOU-6 standings ─────────────────────────────────────────────────────────────────────────────────────────────────
export async function getStandings(
  slug: string,
  after: number,
  limit: number,
  minVersion: number | null,
  /** fix-r16 item 1: the public route's `c`; given, an invite-only arena answers null (404) without its code. */
  presentedCode?: string | null,
): Promise<{ data: StandingsData; nextCursor: string | null } | null> {
  const db = await tournamentDb();
  let page = await cached(
    () => readStandingsPage(db, slug, after, limit),
    // v2: the page carries the gate column (a v1 entry has none).
    ["tournament-standings", "v2", slug, String(after), String(limit)],
    [tournamentStandingsTag(slug)],
    STANDINGS_CACHE_SEC,
  );
  // §9.3: a client that saw a newer version (socket delta) reads past the Data Cache once.
  if (page.found && minVersion !== null && page.version < minVersion) page = await readStandingsPage(db, slug, after, limit);
  if (!page.found) return null;
  if (presentedCode !== undefined && !(await codeAdmits(page.inviteCode, presentedCode))) return null;
  const rows = standingsRows(page);
  const last = rows[rows.length - 1];
  const nextCursor = last && last.rank < page.total ? String(last.rank) : null;
  return { data: { version: page.version, total: page.total, rows }, nextCursor };
}

// ── TOU-3 participants ──────────────────────────────────────────────────────────────────────────────────────────────
export async function getParticipants(slug: string, cursor: string | null, limit: number, q: string | null, presentedCode?: string | null) {
  let afterSeed = 0;
  if (cursor) {
    const parts = decodeCursor<[number]>(cursor, 1);
    if (!parts || typeof parts[0] !== "number" || !Number.isInteger(parts[0]) || parts[0] < 0) {
      throw new ApiError("validation_failed", { fields: { cursor: "Invalid cursor" } });
    }
    afterSeed = parts[0];
  }
  const page = await readParticipantsPage(await tournamentDb(), slug, afterSeed, limit, q);
  if (!page.found) return null;
  // fix-r16 item 1: the public route's `c` (given): an invite-only arena's players only with its code.
  if (presentedCode !== undefined && !(await codeAdmits(page.inviteCode, presentedCode))) return null;
  const last = page.rows[page.rows.length - 1];
  return { rows: page.rows.map(participantRow), nextCursor: page.more && last ? encodeCursor([last.seed]) : null };
}

// ── TOU-11 results ──────────────────────────────────────────────────────────────────────────────────────────────────
interface ResultsRaw {
  slug: string;
  name: string;
  status: string;
  completedAtMs: number | null;
  initialSeconds: number;
  incrementSeconds: number;
  finalStandings: unknown;
  /**
   * The live handle of every account the frozen document names (users.referenceId → username; absent = the account
   * was deleted). The document keeps rank, score and the name shown at finalize; the handle (the profile link) and
   * the person's existence are read live, so a deleted or renamed member never stays linked on public results
   * (verify-2 security 1). Undefined for a raw read made before this field existed (an older cache entry).
   */
  liveHandles?: Record<string, string | null>;
  /** fix-r16 item 1: the invite code of an invite-only arena (null: public). Never in the payload. */
  inviteCode?: string | null;
}

export async function readResultsRaw(db: SqlClient, slug: string): Promise<ResultsRaw | null> {
  // One statement (TOU-11 is one read, §9.2): the row and the live handle of every account its frozen rows name, by
  // users."referenceId" (unique index; ≤ 256 refs). An account missing from the map was deleted.
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT t.slug, t.name, t.status::text AS status, ${epochMs('t."completedAt"')} AS "completedAtMs",
           t."initialTimeSeconds" AS "initialSeconds", t."incrementSeconds", t."finalStandings",
           CASE WHEN t.visibility = 'INVITE' THEN COALESCE(t."inviteCode", '') END AS "inviteCode",
           COALESCE((SELECT json_object_agg(u."referenceId", u.username) FROM users u
                      WHERE u."referenceId" IN (
                        SELECT e.r->>'userRef' FROM jsonb_array_elements(
                          CASE WHEN jsonb_typeof(t."finalStandings"->'rows') = 'array' THEN t."finalStandings"->'rows' ELSE '[]'::jsonb END) AS e(r)
                         WHERE e.r->>'userRef' IS NOT NULL)), '{}'::json) AS "liveHandles"
      FROM tournaments t WHERE t.slug = ${slug}`);
  const r = rows[0];
  if (!r) return null;
  const liveHandles: Record<string, string | null> = {};
  if (r.liveHandles && typeof r.liveHandles === "object") {
    for (const [ref, handle] of Object.entries(r.liveHandles as Record<string, unknown>)) liveHandles[ref] = typeof handle === "string" ? handle : null;
  }
  return {
    slug: String(r.slug),
    name: String(r.name ?? ""),
    status: String(r.status),
    completedAtMs: msOf(r.completedAtMs),
    initialSeconds: Number(r.initialSeconds),
    incrementSeconds: Number(r.incrementSeconds),
    finalStandings: r.finalStandings ?? null,
    liveHandles,
    inviteCode: typeof r.inviteCode === "string" ? r.inviteCode : null,
  };
}

const LIVE_HANDLE_RE = /^[A-Za-z0-9_]{3,20}$/;

/**
 * A frozen row against the live accounts: a row whose account is gone becomes the deleted person (no ref, handle or
 * rating; the frozen counts stay), a renamed member's row carries the current handle. Rows without a ref are as stored.
 */
export function withLivePerson(row: FinalStandingsRowV1, live: Record<string, string | null> | undefined): FinalStandingsRowV1 {
  if (!live || row.userRef === null) return row;
  if (!Object.hasOwn(live, row.userRef)) {
    return { ...row, userRef: null, username: null, displayName: DELETED_PLAYER_NAME, initials: initialsOf(DELETED_PLAYER_NAME), rating: null };
  }
  const handle = live[row.userRef] ?? null;
  return { ...row, username: handle !== null && LIVE_HANDLE_RE.test(handle) ? handle : null };
}

/**
 * TOU-11: the frozen results; null = unknown slug, "not_finished" before finalize. fix-r16 item 1: with
 * `presentedCode` given (the public route), an invite-only arena answers null (404) unless it is its code; the same
 * one statement carries the code (cache key v3: a v2 entry has no code field).
 */
export async function getResults(slug: string, presentedCode?: string | null): Promise<ResultsData | null | "not_finished"> {
  const db = await tournamentDb();
  const raw = await cached(() => readResultsRaw(db, slug), ["tournament-results", "v3", slug], [tournamentTag(slug)], RESULTS_CACHE_SEC);
  if (presentedCode !== undefined && raw && !(await codeAdmits(raw.inviteCode, presentedCode))) return null;
  return resultsOf(raw);
}

export function resultsOf(raw: ResultsRaw | null): ResultsData | null | "not_finished" {
  if (!raw || raw.status === "CANCELLED") return null;
  const doc = parseFinalStandings(raw.finalStandings);
  if (raw.status !== "COMPLETED" || !doc) return "not_finished";
  const standings = doc.rows.map((row) => frozenStandingRow(withLivePerson(row, raw.liveHandles)));
  return {
    tournament: {
      slug: raw.slug,
      name: raw.name.slice(0, 100),
      finishedAt: isoOf(raw.completedAtMs ?? Date.parse(doc.frozenAt)),
      clock: clockOf(raw.initialSeconds, raw.incrementSeconds),
      players: standings.length,
    },
    podium: standings.slice(0, 3),
    standings,
  };
}

// ── TOU-12 invite preview ───────────────────────────────────────────────────────────────────────────────────────────
export async function getInvite(code: string, tag: string | null, now: Date): Promise<InviteData | null> {
  const db = await tournamentDb();
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT ${CARD_COLUMNS_SQL} FROM tournaments t ${CARD_JOIN_SQL} WHERE t."inviteCode" = ${code} AND t.slug IS NOT NULL`);
  const r = rows[0];
  if (!r) return null;
  const card = cardRowOf(r);
  const joinState = joinStateOf(
    {
      status: card.status,
      lobbyOpensAt: card.lobbyOpensAtMs,
      endsAt: card.endsAtMs,
      startsAt: card.startsAtMs,
      lateJoinUntil: card.lateJoinUntilMs,
      participantCount: card.players,
      maxParticipants: card.cap,
    },
    now,
  );
  let inviter: InviteData["inviter"] = null;
  if (tag && card.status !== "CANCELLED" && tournamentInviteSecretConfigured()) {
    const userId = verifyInviterTag(tag, BigInt(card.id), tournamentInviteSecret());
    if (userId !== null) {
      const users = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT ${personColumnsSql("u", null, "pl")} FROM users u WHERE u.id = ${userId}::bigint AND u."isActive"`);
      if (users[0]) inviter = personLite(personFromRow(users[0], "pl"));
    }
  }
  return { tournament: tournamentCard(card, now), format: "arena", inviter, joinState, serverNow: now.getTime() };
}

// ── TOU-7 my state ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The participant's or admin's own tagged share link, or null (no code, or neither participant nor admin). */
export function inviteUrlFor(input: { tournamentId: bigint; inviteCode: string | null; userId: bigint; allowed: boolean }): string | null {
  if (!input.allowed || !input.inviteCode) return null;
  const tag = tournamentInviteSecretConfigured() ? inviterTag(input.tournamentId, input.userId, tournamentInviteSecret()) : null;
  return buildInviteUrl(appOrigin(), input.inviteCode, tag);
}

export async function getMyTournamentState(viewer: Viewer, slug: string, db?: SqlClient): Promise<MyTournamentState | null> {
  return (await getMyTournamentStateWithPerson(viewer, slug, db))?.me ?? null;
}

/** TOU-7 plus the viewer's own `PersonLite` as the standings show it (TOU-4a's `player_joined` payload). */
export async function getMyTournamentStateWithPerson(
  viewer: Viewer,
  slug: string,
  db?: SqlClient,
): Promise<{ me: MyTournamentState; person: PersonLite | null } | null> {
  const row = await readMyState(db ?? (await tournamentDb()), slug, viewer.id);
  if (!row) return null;
  return getMyTournamentStateWithPersonFromRow(viewer, row);
}

function getMyTournamentStateWithPersonFromRow(viewer: Viewer, row: NonNullable<Awaited<ReturnType<typeof readMyState>>>): { me: MyTournamentState; person: PersonLite | null } {
  const inviteUrl = inviteUrlFor({
    tournamentId: row.tournamentId,
    inviteCode: row.inviteCode,
    userId: viewer.id,
    allowed: (row.participant || viewer.role === "admin") && row.status !== "CANCELLED",
  });
  const me = myTournamentState(row, { inviteUrl, entitled: viewer.entitlement.member });
  return {
    // Plan §4.3 `host`: `viewer.id = hostUserId` or `viewer.role = ADMIN` (TOU-9a lets either start the arena).
    me: viewer.role === "admin" && !me.isHost ? { ...me, isHost: true } : me,
    person: row.standing ? personLite(row.standing.person) : null,
  };
}

// ── TOU-11m my results ──────────────────────────────────────────────────────────────────────────────────────────────
export async function getMyResults(viewer: Viewer, slug: string) {
  return readMyResults(await tournamentDb(), slug, viewer.id);
}

/**
 * fix-r17 F3: the per-viewer reads of the public routes (TOU-7 `…/me`, TOU-11m `…/results/me`): an invite-only arena
 * answers null (404, as an unknown slug) to a viewer who is not in it, does not host it, is not an admin and does not
 * present its code `c`. Same statement as before (the gate rides in it).
 */
export async function getMyTournamentStateFor(viewer: Viewer, slug: string, presentedCode: string | null): Promise<MyTournamentState | null> {
  const db = await tournamentDb();
  const row = await readMyState(db, slug, viewer.id);
  if (!row) return null;
  if (row.inviteOnly && !(row.participant || row.isHost || viewer.role === "admin") && !(await codeAdmits(row.inviteCode ?? "", presentedCode))) return null;
  return (await getMyTournamentStateWithPersonFromRow(viewer, row)).me;
}

export async function getMyResultsFor(viewer: Viewer, slug: string, presentedCode: string | null) {
  const out = await readMyResultsGated(await tournamentDb(), slug, viewer.id);
  if (!out) return null;
  if (out.gateCode !== null && !(out.member || out.isHost || viewer.role === "admin") && !(await codeAdmits(out.gateCode, presentedCode))) return null;
  return out.results;
}

/**
 * fix-r17 F3: whether an invite-only arena must look unknown to this viewer (not in it, not its host, not an admin, no
 * code). For the write routes' refusal paths only (leave as a non-participant, start/end as a non-host): one read
 * there, none on the success path.
 */
export async function arenaHiddenFrom(viewer: Viewer, slug: string, presentedCode: string | null): Promise<boolean> {
  const row = await readMyState(await tournamentDb(), slug, viewer.id);
  if (!row || !row.inviteOnly) return false;
  if (row.participant || row.isHost || viewer.role === "admin") return false;
  return !(await codeAdmits(row.inviteCode ?? "", presentedCode));
}

// ── TOU-13 mine ─────────────────────────────────────────────────────────────────────────────────────────────────────
const MINE_STATUS = { lobby: "LOBBY", active: "ACTIVE", completed: "COMPLETED" } as const;

/**
 * Driven by the member's own rows (`tournament_participants_userId_idx`, a MATERIALIZED CTE), then the tournaments by
 * primary key, and the enum compared as the enum: the cost grows with the member's tournaments, not with every
 * tournament ever held (verify-1 correctness finding 7: `t.status::text = ANY(…)` drove a seq scan of tournaments with
 * one participant probe per row).
 */
export function mineSql(userId: bigint, statuses: readonly (keyof typeof MINE_STATUS)[], limit: number): Prisma.Sql {
  return Prisma.sql`
    WITH mine AS MATERIALIZED (
      SELECT * FROM tournament_participants WHERE "userId" = ${userId}::bigint AND "withdrawnAt" IS NULL
    )
    SELECT ${CARD_COLUMNS_SQL}, p.score AS "myScore",
           COALESCE(p."finalRank", (
             SELECT count(*)::int + 1 FROM tournament_participants q
              WHERE q."tournamentId" = p."tournamentId" AND q."withdrawnAt" IS NULL AND q.id <> p.id
                AND (q.score > p.score OR (q.score = p.score AND (q."gamesPlayed" < p."gamesPlayed"
                     OR (q."gamesPlayed" = p."gamesPlayed" AND q."joinOrder" < p."joinOrder")))))) AS "myRank"
      FROM mine p JOIN tournaments t ON t.id = p."tournamentId" ${CARD_JOIN_SQL}
     WHERE t.slug IS NOT NULL
       AND t.status = ANY(${statuses.map((s) => MINE_STATUS[s])}::"TournamentStatus"[])
     ORDER BY t."scheduledStartAt" DESC, t.id DESC
     LIMIT ${limit}`;
}

export async function listMyTournaments(
  viewer: Viewer,
  statuses: readonly (keyof typeof MINE_STATUS)[],
  limit: number,
  now: Date,
): Promise<MyTournamentItem[]> {
  const db = await tournamentDb();
  const rows = await db.$queryRaw<Record<string, unknown>[]>(mineSql(viewer.id, statuses, limit));
  return rows.map((r) => {
    const card = cardRowOf(r);
    const phase = derivePhase({ status: card.status, lobbyOpensAt: card.lobbyOpensAtMs, endsAt: card.endsAtMs, startsAt: card.startsAtMs }, now);
    return {
      slug: card.slug,
      phase,
      rank: card.status === "LOBBY" ? null : Number(r.myRank),
      score: Math.max(0, Number(r.myScore ?? 0)),
      card: card.visibility === "INVITE" ? tournamentCard(card, now) : null,
    };
  });
}

// ── Purges (§9.3) ───────────────────────────────────────────────────────────────────────────────────────────────────
export type TournamentPurger = {
  /** The Data Cache entries (next/cache revalidateTag). */
  page(tag: string): void;
  /** The CDN copies (Vercel-Cache-Tag); a no-op off Vercel. */
  cdn(tag: string): Promise<void>;
};

const defaultPurger: TournamentPurger = {
  // Synchronous: Next flushes the tags a route handler revalidated when its response is produced. Outside a Next server
  // (the tsx walkers) it throws for want of a store; purgeTournamentPages catches that.
  page: (tag) => revalidateTag(tag),
  cdn: async (tag) => {
    const { invalidateByTag } = await import("@vercel/functions");
    await invalidateByTag(tag);
  },
};
let purger: TournamentPurger = defaultPurger;

/** Test seam: records purges instead (node:test has no incremental cache); returns a restore function. */
export function setTournamentPurger(next: TournamentPurger | null): () => void {
  const previous = purger;
  purger = next ?? defaultPurger;
  return () => {
    purger = previous;
  };
}

export type PurgeKind = "list" | "detail" | "standings" | "schedule";

/** The cache tags of a write: `tournaments:list`, `tournament:<slug>`, `tournament:<slug>:standings`, `tournaments:schedule`. */
export function purgeTags(slug: string | null, kinds: readonly PurgeKind[]): string[] {
  const tags: string[] = [];
  for (const k of kinds) {
    if (k === "list") tags.push(TOURNAMENTS_LIST_TAG);
    if (k === "schedule") tags.push(TOURNAMENTS_SCHEDULE_TAG);
    if (k === "detail" && slug) tags.push(tournamentTag(slug));
    if (k === "standings" && slug) tags.push(tournamentStandingsTag(slug));
  }
  return [...new Set(tags)];
}

/**
 * Purges the Data Cache entries of a write and returns its tags. Call it IN the route handler, after the commit and
 * before the response: route()'s `ctx.after` starts its task on the next macrotask (lib/api/context.ts `scheduleAfter`),
 * after Next has flushed the handler's revalidated tags, so a `revalidateTag` from there is lost (P12-G1 measured it on
 * `next start`; INTEGRATE-2 moved every tournament purge here). Synchronous; never throws.
 */
export function purgeTournamentPages(slug: string | null, kinds: readonly PurgeKind[]): string[] {
  const tags = purgeTags(slug, kinds);
  for (const tag of tags) {
    try {
      purger.page(tag);
    } catch {
      // A purge that did not happen never fails a committed write (the short TTLs cover it).
    }
  }
  return tags;
}

/** Purges the CDN copies of the tags `purgeTournamentPages` returned (no CDN entry for the schedule). From `after()`. Never throws. */
export async function purgeTournamentCdn(tags: readonly string[]): Promise<void> {
  await Promise.all(tags.filter((t) => t !== TOURNAMENTS_SCHEDULE_TAG).map((t) => purger.cdn(t).catch(() => undefined)));
}

/** Both purges, for code that runs inside the handler's own await chain (the cron task, the test hooks). Never throws. */
export async function purgeTournament(slug: string | null, kinds: readonly PurgeKind[]): Promise<string[]> {
  const tags = purgeTournamentPages(slug, kinds);
  await purgeTournamentCdn(tags);
  return tags;
}

/**
 * The cached tournament reads that show a member (results, standings, the detail's podium) after their handle
 * changed (ADM-15 rename): their tournaments' Data Cache entries are purged here, in the handler; the returned tags go
 * to `purgeTournamentCdn` from `after()`. ≤ 500 tournaments (the member's own rows, tournament_participants_userId_idx).
 */
export async function purgeTournamentsOfUser(userId: bigint): Promise<string[]> {
  const db = await tournamentDb();
  const rows = await db.$queryRaw<{ slug: string }[]>(Prisma.sql`
    SELECT t.slug FROM tournament_participants tp JOIN tournaments t ON t.id = tp."tournamentId"
     WHERE tp."userId" = ${userId}::bigint AND t.slug IS NOT NULL
     LIMIT 500`);
  const tags = new Set<string>();
  for (const r of rows) for (const t of purgeTournamentPages(r.slug, ["detail", "standings"])) tags.add(t);
  return [...tags];
}

/**
 * True when the viewer blocked this member (P10's `user_blocks`, primary key (blockerId, blockedId)): the join page hides
 * a blocked inviter's line (§4.2, §8.8, §11.4) while TOU-12 itself stays public and viewer-independent.
 */
export async function viewerBlocked(viewerId: bigint, ref: string): Promise<boolean> {
  const db = await tournamentDb();
  const rows = await db.$queryRaw<{ blocked: boolean }[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 FROM user_blocks b JOIN users u ON u.id = b."blockedId"
                    WHERE b."blockerId" = ${viewerId}::bigint AND u."referenceId" = ${ref}) AS blocked`);
  return rows[0]?.blocked === true;
}

/** The static CDN tag of every public tournament read (a manual purge-all). */
export const PURGE_ALL_TAG = TOURNAMENTS_TAG;

// ── Server events (§10.1) ───────────────────────────────────────────────────────────────────────────────────────────
type TournamentServerEvent = keyof typeof tournamentsServerEvents;
type AdminServerEvent = keyof typeof adminServerEvents;
type AnyServerEvent = TournamentServerEvent | AdminServerEvent;

type Capturer = {
  capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void;
  flush(): Promise<void>;
};
let capturer: Capturer | null | undefined;
export type TournamentEventSink = (event: AnyServerEvent, properties: Record<string, unknown>, distinctId: string) => void;
let sink: TournamentEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setTournamentEventSink(next: TournamentEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

async function captureMany(events: readonly { event: AnyServerEvent; props: unknown; distinctId: string }[]): Promise<void> {
  if (!events.length) return;
  try {
    const client = sink ? null : await getCapturer();
    for (const e of events) {
      const schema = (e.event in tournamentsServerEvents
        ? tournamentsServerEvents[e.event as TournamentServerEvent]
        : adminServerEvents[e.event as AdminServerEvent]) as { safeParse(v: unknown): { success: boolean; data?: unknown } };
      const parsed = schema.safeParse(e.props);
      if (!parsed.success) continue;
      const properties = { ...(parsed.data as Record<string, unknown>), app_env: appEnv() };
      if (sink) sink(e.event, properties, e.distinctId);
      else client?.capture({ distinctId: e.distinctId, event: e.event, properties });
    }
    await client?.flush();
  } catch {
    // Telemetry never fails a tournament write.
  }
}

/** One registered tournament server event (validated; dropped when it fails its schema). Call it inside `after()`. */
export function captureTournamentEvent<N extends TournamentServerEvent>(event: N, props: EventProps<N>, distinctId: string): Promise<void> {
  return captureMany([{ event, props, distinctId }]);
}

/** Several tournament server events (e.g. `tournament_finished` per participant) in one flush. */
export function captureTournamentEvents(events: readonly { event: TournamentServerEvent; props: unknown; distinctId: string }[]): Promise<void> {
  return captureMany(events);
}

/** `admin_action` (every ADM write and a host's or admin's start/end). */
export function captureAdminAction(props: EventProps<"admin_action">, distinctId: string): Promise<void> {
  return captureMany([{ event: "admin_action", props, distinctId }]);
}

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type DomainRefusal =
  | { code: "not_found" }
  | { code: "forbidden"; reason: string }
  | { code: "conflict"; reason: string };

/** A domain refusal (join, leave, lifecycle) as the contract's ApiError (`details.reason`). */
export function refusalError(r: DomainRefusal): ApiError {
  if (r.code === "not_found") return new ApiError("not_found");
  return new ApiError(r.code, { details: { reason: r.reason } });
}

/**
 * A response whose `data` is an object (TOU-1 `{ counts?, items }`, TOU-6 `{ version, total, rows }`) with the page
 * cursor in `meta.nextCursor` (the envelope's meta; `paged()` would make `data` the array).
 */
export function withNextCursor<T>(data: T, nextCursor: string | null) {
  return respondWith(data, { legacyMirror: { meta: { nextCursor } } });
}
