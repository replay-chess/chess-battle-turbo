// Standings, participants, the viewer's state and the frozen results (phase-12 plan §7.2 TOU-3, TOU-6, TOU-7, TOU-11,
// TOU-11m, §8.5, §8.7, D12-13). Each read is ONE statement over the rank index
// (`tournament_participants_rank_idx`: score DESC, gamesPlayed, joinOrder) with the rank as a window, so the rank of a
// row is the same in every read and equals the socket mirror's comparator (`compareStanding`, ranking.ts). Every read
// handles a deleted player (participant `userId` NULL, P10 C3) through the person mappers of ./dto.
//
// Seeds (lobby list, TOU-3): rating at join, descending, then join order (plan §4.3 "Player list").
import type { MyResults, MyTournamentState, ParticipantRow, StandingRow } from "@repo/contracts/http/tournaments";
import { Prisma } from "@repo/db";
import type { FinalStandingsRowV1, FinalStandingsV1 } from "@repo/db/json";
import type { SqlClient } from "@repo/db/live";
import {
  epochMs,
  isoOf,
  msOf,
  personColumnsSql,
  personFromRow,
  personLite,
  standingColumnsSql,
  standingRow,
  standingSourceOf,
  type PersonSource,
  type StandingSource,
} from "./dto";
import { rankOrderSql } from "./ranking";

/** `ROW_NUMBER() OVER (…)` order of the rank (D12-13) for participant alias `p`. */
export const RANK_WINDOW = (p = "p") => Prisma.raw(`ROW_NUMBER() OVER (ORDER BY ${rankOrderSql(p)})`);
/** The seed order: rating at join (desc, unknown last), then join order. */
export const SEED_WINDOW = (p = "p") =>
  Prisma.raw(`ROW_NUMBER() OVER (ORDER BY ${p}."ratingAtJoin" DESC NULLS LAST, ${p}."joinOrder" ASC NULLS LAST, ${p}.id ASC)`);

// ── TOU-6 standings page ────────────────────────────────────────────────────────────────────────────────────────────
export interface StandingsPage {
  /** null: no tournament with this slug. */
  found: boolean;
  version: number;
  total: number;
  rows: StandingSource[];
  /** fix-r16 item 1: an invite-only arena's code ("" when it has none), null for a public one. Never in a payload. */
  inviteCode?: string | null;
}

/** fix-r16 item 1: the gate column of the reads below, from the `t` CTE (null for a public arena). */
const INVITE_CODE_SQL = Prisma.raw(`CASE WHEN visibility = 'INVITE' THEN COALESCE("inviteCode", '') END AS "inviteCode"`);
const inviteCodeOf = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** One statement: the version, the active participant count and the ranks `after+1 … after+limit`. */
export function standingsPageSql(slug: string, after: number, limit: number): Prisma.Sql {
  return Prisma.sql`
    WITH t AS (SELECT id, "standingsVersion" AS version, ${INVITE_CODE_SQL} FROM tournaments WHERE slug = ${slug}),
    r AS (
      -- The tournament id as a scalar (an InitPlan, not a join): the window then reads tournament_participants_rank_idx in
      -- rank order with no Sort (QA: standings-rank-index, phase-12 plan §9.2).
      SELECT p.*, ${RANK_WINDOW("p")} AS rank
        FROM tournament_participants p
       WHERE p."tournamentId" = (SELECT id FROM t) AND p."withdrawnAt" IS NULL)
    SELECT t.version, t."inviteCode", (SELECT count(*)::int FROM r) AS total, r.rank::int AS rank, ${standingColumnsSql("r", "u")}
      FROM t
      LEFT JOIN r ON r.rank > ${after} AND r.rank <= ${after + limit}
      LEFT JOIN users u ON u.id = r."userId"
     ORDER BY r.rank`;
}

export async function readStandingsPage(db: SqlClient, slug: string, after: number, limit: number): Promise<StandingsPage> {
  const rows = await db.$queryRaw<Record<string, unknown>[]>(standingsPageSql(slug, after, limit));
  if (!rows.length) return { found: false, version: 0, total: 0, rows: [] };
  return {
    found: true,
    version: Number(rows[0]!.version ?? 0),
    total: Number(rows[0]!.total ?? 0),
    inviteCode: inviteCodeOf(rows[0]!.inviteCode),
    rows: rows.filter((r) => r.rank !== null && r.rank !== undefined).map(standingSourceOf),
  };
}

export function standingsRows(page: StandingsPage): StandingRow[] {
  return page.rows.map((s) => standingRow(s));
}

// ── TOU-3 participants (by seed) ────────────────────────────────────────────────────────────────────────────────────
export interface ParticipantSource {
  seed: number;
  joinedAtMs: number;
  host: boolean;
  person: PersonSource;
}

/** `%`, `_` and `\` escaped for ILIKE (AA F-24). */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * `q` matches what the page shows and nothing else: the shown name (users.displayName, else users.name, else the join
 * snapshot for a deleted member; the same order as `personOut` in dto.ts) or the username. A member who set a display
 * name is never found by the hidden account name or the snapshot taken at join (verify-1 security finding 2: matching
 * `users.name` let anyone confirm a guessed real name behind a display name).
 */
export function participantsPageSql(slug: string, afterSeed: number, limit: number, q: string | null): Prisma.Sql {
  const like = q ? `%${escapeLike(q)}%` : null;
  const filter = like
    ? Prisma.sql`AND (COALESCE(NULLIF(btrim(s."plUdn"), ''), NULLIF(btrim(s."plName"), ''), NULLIF(btrim(s."plSnap"), '')) ILIKE ${like}
                  OR s."plUsername" ILIKE ${like})`
    : Prisma.empty;
  return Prisma.sql`
    WITH t AS (SELECT id, "hostUserId", ${INVITE_CODE_SQL} FROM tournaments WHERE slug = ${slug}),
    s AS (
      SELECT ${SEED_WINDOW("p")} AS seed, ${epochMs('p."joinedAt"')} AS "joinedAtMs",
             (p."userId" IS NOT NULL AND p."userId" = t."hostUserId") AS host, ${personColumnsSql("u", "p", "pl")}
        FROM tournament_participants p JOIN t ON p."tournamentId" = t.id
        LEFT JOIN users u ON u.id = p."userId"
       WHERE p."withdrawnAt" IS NULL)
    SELECT true AS found, t."inviteCode", s.* FROM t LEFT JOIN s ON s.seed > ${afterSeed} ${filter}
     ORDER BY s.seed
     LIMIT ${limit + 1}`;
}

export async function readParticipantsPage(
  db: SqlClient,
  slug: string,
  afterSeed: number,
  limit: number,
  q: string | null,
): Promise<{ found: boolean; rows: ParticipantSource[]; more: boolean; inviteCode?: string | null }> {
  const rows = await db.$queryRaw<Record<string, unknown>[]>(participantsPageSql(slug, afterSeed, limit, q));
  if (!rows.length) return { found: false, rows: [], more: false };
  const real = rows.filter((r) => r.seed !== null && r.seed !== undefined);
  return {
    found: true,
    inviteCode: inviteCodeOf(rows[0]!.inviteCode),
    more: real.length > limit,
    rows: real.slice(0, limit).map((r) => ({
      seed: Number(r.seed),
      joinedAtMs: msOf(r.joinedAtMs) ?? 0,
      host: r.host === true,
      person: personFromRow(r, "pl"),
    })),
  };
}

export function participantRow(p: ParticipantSource): ParticipantRow {
  return { player: personLite(p.person), seed: p.seed, joinedAt: isoOf(p.joinedAtMs), tags: p.host ? ["host"] : [] };
}

// ── TOU-7 the viewer's state ────────────────────────────────────────────────────────────────────────────────────────
export interface MyStateRow {
  tournamentId: bigint;
  tournamentRef: string;
  slug: string;
  status: "LOBBY" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  inviteCode: string | null;
  /** fix-r17 F3: an invite-only arena (the reads answer as for an unknown slug to viewers without access). */
  inviteOnly: boolean;
  isHost: boolean;
  participantCount: number;
  participant: boolean;
  seed: number | null;
  of: number;
  standing: StandingSource | null;
  gameRef: string | null;
}

/** One statement: the tournament, the viewer's participant row with its rank and seed, and their live game here. */
export function myStateSql(slug: string, userId: bigint): Prisma.Sql {
  return Prisma.sql`
    WITH t AS (SELECT id, "referenceId", slug, status::text AS status, "inviteCode", "hostUserId", "participantCount", visibility
                 FROM tournaments WHERE slug = ${slug}),
    r AS (
      SELECT p.*, ${RANK_WINDOW("p")} AS rank, ${SEED_WINDOW("p")} AS seed, count(*) OVER () AS cnt
        FROM tournament_participants p JOIN t ON p."tournamentId" = t.id
       WHERE p."withdrawnAt" IS NULL)
    SELECT t.id AS "tournamentId", t."referenceId" AS "tournamentRef", t.slug, t.status, t."inviteCode", (t.visibility = 'INVITE') AS "inviteOnly",
           (t."hostUserId" = ${userId}::bigint) AS "isHost", t."participantCount",
           (r.id IS NOT NULL) AS participant, r.seed::int AS seed, r.cnt::int AS cnt, r.rank::int AS rank,
           ${standingColumnsSql("r", "u")},
           (SELECT g."referenceId" FROM games g
             WHERE g."tournamentId" = t.id AND g.status = 'IN_PROGRESS'
               AND (g."whitePlayerId" = ${userId}::bigint OR g."blackPlayerId" = ${userId}::bigint)
             ORDER BY g."createdAt" DESC LIMIT 1) AS "gameRef"
      FROM t
      LEFT JOIN r ON r."userId" = ${userId}::bigint
      LEFT JOIN users u ON u.id = r."userId"`;
}

export async function readMyState(db: SqlClient, slug: string, userId: bigint): Promise<MyStateRow | null> {
  const rows = await db.$queryRaw<Record<string, unknown>[]>(myStateSql(slug, userId));
  const r = rows[0];
  if (!r) return null;
  const participant = r.participant === true;
  return {
    tournamentId: BigInt(r.tournamentId as bigint),
    tournamentRef: String(r.tournamentRef),
    slug: String(r.slug),
    status: String(r.status) as MyStateRow["status"],
    inviteCode: typeof r.inviteCode === "string" ? r.inviteCode : null,
    inviteOnly: r.inviteOnly === true,
    isHost: r.isHost === true,
    participantCount: Number(r.participantCount ?? 0),
    participant,
    seed: participant ? Number(r.seed) : null,
    of: participant ? Number(r.cnt) : Number(r.participantCount ?? 0),
    standing: participant ? standingSourceOf(r) : null,
    gameRef: typeof r.gameRef === "string" ? r.gameRef : null,
  };
}

/** `MyTournamentState` of a state row; `inviteUrl`, `accessCode` and `entitled` come from the caller (env and viewer). */
export function myTournamentState(
  s: MyStateRow,
  extra: { inviteUrl: string | null; accessCode: string | null; entitled: boolean },
): MyTournamentState {
  const showRow = s.participant && (s.status === "ACTIVE" || s.status === "COMPLETED");
  return {
    participant: s.participant,
    isHost: s.isHost,
    canLeave: s.participant && s.status === "LOBBY",
    seed: s.seed,
    of: s.of,
    row: showRow && s.standing ? standingRow(s.standing) : null,
    state: s.gameRef && s.participant ? "in_game" : s.participant ? "idle" : "not_participant",
    currentGameRef: s.participant ? s.gameRef : null,
    inviteUrl: extra.inviteUrl,
    accessCode: extra.accessCode,
    entitled: extra.entitled,
  };
}

// ── INT-11b frozen standings ────────────────────────────────────────────────────────────────────────────────────────
/** After finalize: every active participant in final-rank order (≤ 256 rows; `tournament_participants_rank_idx`). */
export function finalRowsSql(tournamentId: bigint): Prisma.Sql {
  return Prisma.sql`
    SELECT p."finalRank"::int AS rank, p."userId"::text AS "userId", ${standingColumnsSql("p", "u")}
      FROM tournament_participants p LEFT JOIN users u ON u.id = p."userId"
     WHERE p."tournamentId" = ${tournamentId}::bigint AND p."withdrawnAt" IS NULL AND p."finalRank" IS NOT NULL
     ORDER BY p."finalRank"
     LIMIT 256`;
}

/** FinalStandingsV1 rows of the standings sources (rank order). */
export function finalStandingsDoc(rows: readonly StandingSource[], frozenAt: Date): FinalStandingsV1 {
  const out: FinalStandingsRowV1[] = rows.map((s, i) => {
    const p = personLite(s.person);
    return {
      rank: i + 1,
      userRef: p.ref,
      username: p.username,
      displayName: p.displayName,
      initials: p.initials,
      rating: p.rating === null ? null : Math.max(0, Math.min(4000, p.rating)),
      games: Math.min(32767, Math.max(0, s.games)),
      score: Math.min(32767, Math.max(0, s.score)),
      w: Math.min(32767, Math.max(0, s.w)),
      d: Math.min(32767, Math.max(0, s.d)),
      l: Math.min(32767, Math.max(0, s.l)),
      fire: s.fire,
    };
  });
  return { v: 1, frozenAt: frozenAt.toISOString(), rows: out };
}

/**
 * A frozen row as a `StandingRow`: `prevRank` null, `fire` as at the end. The frozen document keeps no streak, so the
 * results show 0 (the arena is over; the streak line is not shown on the results board).
 */
export function frozenStandingRow(r: FinalStandingsRowV1): StandingRow {
  return {
    rank: r.rank,
    prevRank: null,
    player: {
      ref: r.userRef,
      username: r.username,
      displayName: r.displayName,
      initials: r.initials,
      avatarUrl: null,
      rating: r.rating,
    },
    games: r.games,
    score: r.score,
    w: r.w,
    d: r.d,
    l: r.l,
    streak: 0,
    fire: r.fire,
  };
}

// ── TOU-11m my results ──────────────────────────────────────────────────────────────────────────────────────────────
/** The viewer's participant row (rank = finalRank once frozen, else the live window) and their scored games. */
export function myResultsSql(slug: string, userId: bigint): Prisma.Sql {
  return Prisma.sql`
    WITH t AS (SELECT id, "participantCount", visibility, "inviteCode", "hostUserId" FROM tournaments WHERE slug = ${slug}),
    r AS (
      SELECT p.*, ${RANK_WINDOW("p")} AS rank, count(*) OVER () AS cnt
        FROM tournament_participants p JOIN t ON p."tournamentId" = t.id
       WHERE p."withdrawnAt" IS NULL),
    me AS (SELECT * FROM r WHERE r."userId" = ${userId}::bigint),
    gs AS (
      SELECT g."referenceId" AS "gameRef", gp.result::text AS result, gp."tournamentPoints" AS points,
             gp."tournamentFire" AS fire, gp.headline, gp.accuracy, gp."momentsCount", gp."ratingDelta",
             ${epochMs('gp."endedAt"')} AS "endedAtMs", gp."opponentName", gp."opponentRating",
             ou."referenceId" AS "oppRef", ou.username AS "oppUsername", ou."displayName" AS "oppUdn", ou.name AS "oppName",
             ou."avatarUrl" AS "oppAvatar", ou."profilePictureUrl" AS "oppPicture",
             g."analysisStatus"::text AS "analysisStatus"
        FROM game_players gp JOIN t ON gp."tournamentId" = t.id JOIN games g ON g.id = gp."gameId"
        LEFT JOIN users ou ON ou.id = gp."opponentUserId"
       WHERE gp."userId" = ${userId}::bigint AND gp."tournamentPoints" IS NOT NULL
       ORDER BY gp."endedAt" NULLS LAST, g.id
       LIMIT 200)
    SELECT (SELECT row_to_json(me) FROM me) AS me, (SELECT cnt FROM r LIMIT 1)::int AS cnt,
           (SELECT "participantCount" FROM t) AS "participantCount",
           (SELECT json_agg(gs) FROM gs) AS games,
           -- fix-r17 F3: the gate (an invite-only arena's code, "" without one; null for a public arena) and the host.
           (SELECT CASE WHEN visibility = 'INVITE' THEN COALESCE("inviteCode", '') END FROM t) AS "gateCode",
           (SELECT "hostUserId" = ${userId}::bigint FROM t) AS "isHost"
      FROM t`;
}

type GameJson = {
  gameRef: string;
  result: string | null;
  points: number | null;
  fire: boolean | null;
  headline: string | null;
  accuracy: number | null;
  momentsCount: number | null;
  ratingDelta: number | null;
  endedAtMs: number | null;
  opponentName: string | null;
  opponentRating: number | null;
  oppRef: string | null;
  oppUsername: string | null;
  oppUdn: string | null;
  oppName: string | null;
  oppAvatar: string | null;
  oppPicture: string | null;
  analysisStatus: string | null;
};

/** Analysis states after which no coach note is still on its way (P3's `AnalysisStatus`). */
const ANALYSED = new Set(["DONE", "SKIPPED", "FAILED"]);

/** Builds `MyResults` from the one-statement read (null when the tournament does not exist). */

/**
 * The best game's headline (TOU-11m): P3's archive note when it praises the game ("Clean game", "Played like Tal"),
 * else the accuracy ("94% accuracy"). The note names the worst moment otherwise ("Missed Qxf4 · move 24"), which must
 * not read as the best game (plan §4.8 "Found Rxd4 like Kasparov"; verify-1 UI finding 10).
 */
export function bestGameHeadline(note: string | null, accuracy: number): string {
  if (note && /^(Clean game|Played like )/.test(note)) return note.slice(0, 80);
  return `${Math.round(accuracy)}% accuracy`;
}

export async function readMyResults(db: SqlClient, slug: string, userId: bigint): Promise<MyResults | null> {
  return (await readMyResultsGated(db, slug, userId))?.results ?? null;
}

/**
 * fix-r17 F3: TOU-11m with the gate of the same statement: the invite code of an invite-only arena (null: public) and
 * whether the viewer hosts it or is in it (a row, or games played here).
 */
export async function readMyResultsGated(
  db: SqlClient,
  slug: string,
  userId: bigint,
): Promise<{ results: MyResults; gateCode: string | null; isHost: boolean; member: boolean } | null> {
  const rows = await db.$queryRaw<
    { me: Record<string, unknown> | null; cnt: number | null; participantCount: number; games: GameJson[] | null; gateCode: string | null; isHost: boolean | null }[]
  >(myResultsSql(slug, userId));
  const r = rows[0];
  if (!r) return null;
  return {
    results: myResultsOf(r),
    gateCode: typeof r.gateCode === "string" ? r.gateCode : null,
    isHost: r.isHost === true,
    member: r.me !== null || (r.games ?? []).length > 0,
  };
}

function myResultsOf(r: { me: Record<string, unknown> | null; cnt: number | null; participantCount: number; games: GameJson[] | null }): MyResults {
  const me = r.me;
  const games = r.games ?? [];
  const of = Number(r.cnt ?? r.participantCount ?? 0);
  const rowsOut: MyResults["rows"] = [];
  let ratingDelta: number | null = null;
  let best: { g: GameJson; acc: number; at: number } | null = null;
  let pending = 0;
  let moments = 0;
  let reviewed = 0;
  for (const g of games) {
    const result = g.result === "WIN" ? "win" : g.result === "LOSS" ? "loss" : g.result === "DRAW" ? "draw" : null;
    if (!result) continue;
    const opponent = personLite({
      ref: g.oppRef,
      username: g.oppUsername,
      udn: g.oppUdn,
      name: g.oppName ?? g.opponentName,
      snap: g.opponentName,
      avatar: g.oppAvatar,
      picture: g.oppPicture,
      rating: g.opponentRating,
    });
    const at = msOf(g.endedAtMs) ?? 0;
    rowsOut.push({
      gameRef: g.gameRef,
      result,
      opponent,
      note: g.headline ? g.headline.slice(0, 80) : null,
      points: Math.max(0, Number(g.points ?? 0)),
      fire: g.fire === true,
      playedAt: isoOf(at),
    });
    if (g.ratingDelta !== null && g.ratingDelta !== undefined) ratingDelta = (ratingDelta ?? 0) + Math.round(Number(g.ratingDelta));
    const analysed = g.accuracy !== null || (g.analysisStatus !== null && ANALYSED.has(g.analysisStatus));
    if (!analysed) pending += 1;
    else if (g.accuracy !== null || g.analysisStatus === "DONE") {
      // Only a game the coach really reviewed counts: a SKIPPED (too short) or FAILED one has no notes, and a sum over
      // none of them would read "The coach flagged 0 moments" (verify-1-cycle-2 UI 6).
      reviewed += 1;
      moments += Number(g.momentsCount ?? 0);
    }
    if (result === "win" && g.accuracy !== null) {
      const acc = Number(g.accuracy);
      if (!best || acc > best.acc || (acc === best.acc && at >= best.at)) best = { g, acc, at };
    }
  }
  const rank = me ? (me.finalRank !== null && me.finalRank !== undefined ? Number(me.finalRank) : Number(me.rank)) : null;
  return {
    played: rowsOut.length > 0,
    rank: me ? rank : null,
    of,
    score: me ? Math.max(0, Number(me.score ?? 0)) : 0,
    games: me ? Math.max(0, Number(me.gamesPlayed ?? 0)) : 0,
    w: me ? Math.max(0, Number(me.wins ?? 0)) : 0,
    d: me ? Math.max(0, Number(me.draws ?? 0)) : 0,
    l: me ? Math.max(0, Number(me.losses ?? 0)) : 0,
    ratingDelta,
    bestGame: best
      ? {
          gameRef: best.g.gameRef,
          headline: bestGameHeadline(best.g.headline, best.acc),
          opponent: rowsOut.find((x) => x.gameRef === best!.g.gameRef)!.opponent,
        }
      : null,
    coachMoments: rowsOut.length > 0 && pending === 0 && reviewed > 0 ? moments : null,
    pendingAnalyses: pending,
    rows: rowsOut,
  };
}
