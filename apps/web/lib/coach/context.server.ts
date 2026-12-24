// The coach context (phase-07 plan D12, D15, D20, §5.1-§5.2, §5.4, §6.3, §9.2): CO-1 and the coach pages' RSC loader.
//
//   getCoachContext(viewer, {scope, gameRef?, ply?, explain?}, opts)  → CoachContext | null   (null → 404)
//   getCoachPage(viewer, {scope, gameRef?, ply?, explain?}, opts)     → {context, plyView} | null
//
// The context is ply-free (D20: `qk.coach.context({scope, gameRef})`): the thread with page 0, the quota, the game and
// its analysis status. The per-ply view (`PlyView`: position, explain card, starter, chips, engine line) is built by
// `buildPlyView()` from the same rows and handed to `CoachScreen` as an RSC prop; CO-1 adds it only when the request
// names `ply` (tests, /dev), and only for an analysed game.
//
// Statements (§9.2, ≤ 4; the viewer itself is route()'s / the page's one statement):
//   game     RT1  games by referenceId ⋈ the VIEWER's game_players row (a non-player, admins included, gets 404:
//                 no peeking into private coaching) ⋈ game_analyses ⋈ player_reviews ⋈ legend_comparisons
//            RT2  (Promise.all) the thread by (userId, kind, subjectKey) with its newest 21 messages (LATERAL on
//                 coach_messages_threadId_createdAt_idx) ‖ the usage range (coach_usage_days_pkey)
//   general  RT1  the newest analysed game on game_players_userId_endedAt_gameId_idx (+ "a great move this week";
//                 the ask pipeline's general facts read 5 with `loadRecentGames`)
//            RT2  thread + tail ‖ usage
// A live game (no `endedAt` on the member's row) opens in `not_ready` with its analysis `none` (D12: the coach never
// helps during play; plan §12.5 coach-live-game-guard), and CO-3 answers 409 for it.
//
// Phase 6 (Weakness Profile, merged): the general scope's RT2 also reads the member's latest snapshot through P6's own
// Q-W1 (lib/coach/weakness.server.ts `hasCoachWeakness`, only with the `weakness` flag on): a READY profile with rows or
// a preliminary one shows "What should I study this week?" (§4.3). The general facts read the profile in the ask
// pipeline (ask.server.ts `loadContext`).
import { gameOpponentName } from "@/lib/games/legend-opponent";
import type { CoachContext, CoachMessageView, PlyView } from "@repo/contracts/http/coach";
import { COACH_CONTEXT_MESSAGES_MAX } from "@repo/contracts/http/coach";
import { COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";
import { buildPlyView, defaultPly } from "@repo/chess-analysis/coach/ply-view";
import type { CoachGameInput, FinishedGameInput, RecentGameInput } from "@repo/chess-analysis/coach/facts";
import { generalSuggestions } from "@repo/chess-analysis/coach/suggest";
import type { Color } from "@repo/chess-analysis/codec";
import { Prisma } from "@repo/db";
import { parseLines, parseReviewContent, parseReviewProgress, type ReviewContentV1 } from "@repo/db/json";
import { cache } from "react";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import { openingOfGame } from "@repo/chess-import/opening-name";
import type { PoolRatings } from "@/lib/games/displayed-rating";
import { ratingPoolOf, type TimeClass } from "@repo/game-core/rules/timeClass";
import { isProvisional } from "@repo/game-core/rating/game";
import { getFlags, type FlagValues } from "@/lib/flags";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { effectiveAnalysisStatusSql } from "@/lib/services/analysis/status-sql";
import { asDate, at, num } from "@/lib/train/db.server";
import { loadQuota, type QuotaResult } from "./quota.server";
import { pageOf, tailSql, type TailRow } from "./threads.server";
import { hasCoachWeakness } from "./weakness.server";

type Db = Pick<GamesDb, "$queryRaw">;

export type CoachScopeName = "game" | "general";
export type CoachPageQuery = { scope: CoachScopeName; gameRef?: string; ply?: number; explain?: boolean };
/** What the page needs beyond the context: the RSC always wants the per-ply view; CO-1 with `ply` or `view=1` only. */
export type CoachPageParts = { plyView: boolean };
export type CoachLoadOptions = {
  /** The request clock (ctx.now, or requestNow() in an RSC). */
  now: Date;
  db?: Db;
  /** The viewer's flags when the caller already has them (getFlags is per-request cached either way). */
  flags?: FlagValues;
};

// ── The `coach` flag (every coach route 404s while it is off for the viewer) ─────────────────────────────────────
export async function coachEnabled(viewer: Viewer, flags?: FlagValues): Promise<boolean> {
  return (flags ?? (await getFlags(viewer))).coach === true;
}

/** Throws 404 `not_found` when the `coach` flag is off for the viewer. */
export async function assertCoachEnabled(viewer: Viewer, flags?: FlagValues): Promise<FlagValues> {
  const values = flags ?? (await getFlags(viewer));
  if (values.coach !== true) throw new ApiError("not_found");
  return values;
}

// ── The game (RT1) ───────────────────────────────────────────────────────────────────────────────────────────────
type AnalysisStatusName = CoachContext["analysis"]["status"];

export type CoachGameRow = {
  positionTitle?: string | null;
  botElo?: number | null;
  gameId: bigint;
  ref: string;
  analysisStatus: string;
  startingFen: string;
  startPly: unknown;
  moves: string;
  endMethod: string | null;
  timeClass: string | null;
  ecoCode: string | null;
  openingName: string | null;
  color: string;
  result: string | null;
  endedAt: unknown;
  opponentName: string;
  /** FIX-C (m6): an imported game's own handle, or null. */
  playerHandle?: string | null;
  ratingBefore: unknown;
  opponentRating: unknown;
  mode?: string | null;
  accuracy: unknown;
  gradedPlies: unknown;
  totalPlies: unknown;
  evals: number[] | null;
  best: number[] | null;
  judgements: number[] | null;
  lines: unknown;
  middlegamePly: unknown;
  endgamePly: unknown;
  content: unknown;
  progress: unknown;
  legendName: string | null;
  /** Round 7: the openings library's authored notes for the game's opening (or its family), when it has any. */
  openingNotesName?: string | null;
  openingNotes?: unknown;
};

const GAME_COLUMNS = Prisma.sql`
  g.id AS "gameId", g."referenceId" AS ref, ${effectiveAnalysisStatusSql()} AS "analysisStatus",
  g."startingFen", g."startPly", g.moves, g."endMethod"::text AS "endMethod", g."timeClass"::text AS "timeClass",
  g."ecoCode", g."openingName", g.mode::text AS mode, g.meta->'position'->>'name' AS "positionTitle", g."botElo",
  gp.color, gp.result::text AS result, gp."endedAt", gp."opponentName", gp."ratingBefore", gp."opponentRating", gp.accuracy,
  CASE WHEN g.source <> 'REPLAY' THEN NULLIF(CASE gp.color WHEN 'w' THEN g."whiteName" ELSE g."blackName" END, '') END AS "playerHandle",
  a."gradedPlies", a."totalPlies", a.evals, a.best, a.judgements, a.lines, a."middlegamePly", a."endgamePly",
  pr.content, pr.progress`;

/** RT1 (game scope): one statement by the game's unique ref, the viewer's own player row only. */
export function coachGameSql(viewerId: bigint, ref: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${GAME_COLUMNS}, lc.facts->>'historicalName' AS "legendName",
           notes.name AS "openingNotesName", notes."moveNotes" AS "openingNotes"
      FROM games g
      JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${viewerId}
      LEFT JOIN game_analyses a ON a."gameId" = g.id
      LEFT JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
      LEFT JOIN legend_comparisons lc ON lc."gameId" = g.id AND lc."userId" = gp."userId"
      -- Round 7: the openings library's authored notes (Phase 8 J8, openings."moveNotes") for this opening: the same
      -- name first, then its family (the name before ":"), then the same ECO code; mainline rows only.
      LEFT JOIN LATERAL (
        SELECT o.name, o."moveNotes"
          FROM openings o
         WHERE o."moveNotes" IS NOT NULL AND o."isActive" AND o."isMainline"
           AND (o.name = g."openingName" OR o.name = split_part(g."openingName", ':', 1) OR o.eco = g."ecoCode")
         ORDER BY (o.name = g."openingName") DESC, (o.name = split_part(g."openingName", ':', 1)) DESC, o."moveCount"
         LIMIT 1) notes ON true
     WHERE g."referenceId" = ${ref}
     LIMIT 1`;
}

/** The newest analysed games (general scope) and whether the member played a BRILLIANT or GREAT move this week. */
export function recentGamesSql(viewerId: bigint, now: Date, limit: number, weekLimit = 0): Prisma.Sql {
  // fix-r13 item 5: round 11's week games (`weekGamesSql`) ride in this statement as a JSON column, so the general
  // pre-stream stays within its §9.2 budget of 6 statements (a seventh statement had pushed it to 7).
  const week =
    weekLimit > 0
      ? Prisma.sql`(SELECT COALESCE(json_agg(row_to_json(wk)), '[]'::json) FROM (${weekGamesSql(viewerId, now, weekLimit)}) wk) AS "week",`
      : Prisma.empty;
  return Prisma.sql`
    SELECT ${GAME_COLUMNS}, NULL::text AS "legendName", COALESCE(a."completedAt", a."updatedAt") AS "analysedAt", ${week}
           EXISTS (SELECT 1 FROM game_players w
                    WHERE w."userId" = ${viewerId} AND w."endedAt" >= ${at(now)} - interval '7 days'
                      AND (w.counts[2] > 0 OR w.counts[3] > 0)) AS "bestThisWeek",
           -- Round 9 item G: the newest finished games, analysed or not, in the same statement (the §9.2 budget).
           (SELECT COALESCE(json_agg(row_to_json(fg)), '[]'::json) FROM (${finishedGamesSql(viewerId, limit)}) fg) AS "finished"
      FROM game_players gp
      JOIN games g ON g.id = gp."gameId"
      JOIN game_analyses a ON a."gameId" = gp."gameId"
      LEFT JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
     WHERE gp."userId" = ${viewerId} AND gp."endedAt" IS NOT NULL AND g."analysisStatus" = 'DONE'::"AnalysisStatus"
     ORDER BY gp."endedAt" DESC, gp."gameId" DESC
     LIMIT ${limit}::int`;
}

/**
 * Round 11 (judge run 10, finding 2: "None of your analysed games from this week has a standout move" while the review of
 * a game of that week named its finest move): every analysed game the viewer finished in the last 7 days, newest first,
 * for "my best move this week" (the five newest analysed games are not the week when more were played since).
 */
export function weekGamesSql(viewerId: bigint, now: Date, limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT ${GAME_COLUMNS}, NULL::text AS "legendName"
      FROM game_players gp
      JOIN games g ON g.id = gp."gameId"
      JOIN game_analyses a ON a."gameId" = gp."gameId"
      LEFT JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
     WHERE gp."userId" = ${viewerId} AND gp."endedAt" IS NOT NULL AND gp."endedAt" >= ${at(now)} - interval '7 days'
       AND g."analysisStatus" = 'DONE'::"AnalysisStatus"
     ORDER BY gp."endedAt" DESC, gp."gameId" DESC
     LIMIT ${limit}::int`;
}

const RESULTS: Readonly<Record<string, "win" | "loss" | "draw">> = { WIN: "win", LOSS: "loss", DRAW: "draw" };

function analysisStatusOf(status: string, hasAnalysis: boolean): AnalysisStatusName {
  if (status === "DONE") return hasAnalysis ? "done" : "none";
  if (status === "QUEUED" || status === "RUNNING") return "running";
  if (status === "FAILED") return "failed";
  return "none";
}

/** A loaded game: the facts input (no names, D15) plus what the screen shows. */
export type CoachGame = {
  gameId: bigint;
  ref: string;
  input: CoachGameInput;
  /** UI only: rendered from the database, never sent to the model (D15). "" → "your opponent". */
  opponentName: string;
  /** FIX-C (m6), UI only: an imported game's own handle (the review's "you" name), else null (the account name). */
  userName: string | null;
  /** UI only (the player bars): the ratings both sides played at, when known. */
  userRating: number | null;
  opponentRating: number | null;
  /** UI only: a bot or legend-bot opponent (its rating is shown "≈800", as the review's bar does). */
  opponentIsBot: boolean;
  /** UI only: the game's time class (the pool whose provisional mark the member's rating carries). */
  timeClass: string | null;
  userColor: Color;
  result: "win" | "loss" | "draw" | null;
  openingName: string | null;
  accuracy: number | null;
  analysis: { status: AnalysisStatusName; gradedPlies: number; totalPlies: number };
  /** Plies whose explanation is stored LLM-verified (`content.source = "llm"`, every `why` sentence `v`). */
  explainedPlies: number[];
  legendName: string | null;
  content: ReviewContentV1 | null;
  endedAt: Date | null;
};

const ints = (v: unknown): number[] => (Array.isArray(v) ? v.map((x) => num(x)) : []);
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

/** A game row → the coach's view of it (pure). */
export function coachGameOf(row: CoachGameRow): CoachGame {
  const content = parseReviewContent(row.content);
  const progress = parseReviewProgress(row.progress);
  const userColor: Color = row.color === "b" ? "b" : "w";
  const hasAnalysis = Array.isArray(row.evals) && row.evals.length > 0;
  const explainedPlies =
    content?.source === "llm"
      ? content.moments.filter((m) => m.why.length > 0 && m.why.every((s) => s.v)).map((m) => m.ply)
      : [];
  const input: CoachGameInput = {
    startFen: row.startingFen,
    startPly: num(row.startPly),
    moves: row.moves ? row.moves.split(" ").filter(Boolean) : [],
    evals: ints(row.evals),
    best: ints(row.best),
    judgements: ints(row.judgements),
    lines: parseLines(row.lines),
    userColor,
    result: row.result ? (RESULTS[row.result] ?? null) : null,
    endMethod: row.endMethod,
    timeClass: row.timeClass,
    // The review header's rule (opening-name.ts: a proper stored name without its move tail, else the book's name for
    // the moves), so the coach names the same opening the review shows (run 5 Q9: "B08 Pirc" in the header, no opening
    // claim in the coach).
    opening: (() => {
      const o = openingOfGame({ name: row.openingName, eco: row.ecoCode, startingFen: row.startingFen, moves: row.moves ? row.moves.split(" ").filter(Boolean) : [] });
      return o ? { eco: o.eco ?? null, name: o.name } : null;
    })(),
    userRating: intOrNull(row.ratingBefore),
    ...(() => {
      // The authored notes as the coach quotes them (verbatim, with the opening they belong to).
      const n = row.openingNotes as { notes?: unknown } | null | undefined;
      const list = n && Array.isArray(n.notes) ? n.notes.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.slice(0, 200)) : [];
      return row.openingNotesName && list.length > 0 ? { openingNotes: { opening: row.openingNotesName.slice(0, 120), notes: list.slice(0, 12) } } : {};
    })(),
    moments: (content?.moments ?? []).map((m) => ({ ply: m.ply })),
    bestPly: content?.bestPly ?? null,
    planChips: progress?.planChips ?? null,
    division: hasAnalysis ? { middlegamePly: intOrNull(row.middlegamePly), endgamePly: intOrNull(row.endgamePly) } : null,
  };
  const accuracy = row.accuracy === null || row.accuracy === undefined ? null : Number(row.accuracy);
  return {
    gameId: row.gameId,
    ref: row.ref,
    input,
    // fix-r9 item 4: a legend game names the legend's side (the thread title "Your game vs Topalov", the board bar).
    opponentName: gameOpponentName({ mode: typeof row.mode === "string" ? row.mode : null, positionTitle: typeof row.positionTitle === "string" ? row.positionTitle : null, color: userColor, opponentName: row.opponentName ?? "", botElo: row.botElo ?? null }),
    userName: typeof row.playerHandle === "string" && row.playerHandle.trim() ? row.playerHandle.trim().slice(0, 120) : null,
    userRating: intOrNull(row.ratingBefore),
    opponentRating: intOrNull(row.opponentRating),
    opponentIsBot: row.mode === "BOT" || row.mode === "LEGEND_BOT",
    timeClass: typeof row.timeClass === "string" ? row.timeClass : null,
    userColor,
    result: input.result,
    openingName: row.openingName,
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
    analysis: {
      status: analysisStatusOf(row.analysisStatus, hasAnalysis),
      gradedPlies: num(row.gradedPlies),
      totalPlies: num(row.totalPlies),
    },
    explainedPlies,
    legendName: row.legendName,
    content,
    endedAt: asDate(row.endedAt),
  };
}

/**
 * The player bars' rating labels, by the review bar's rule (lib/games/displayed-rating.ts): a bot opponent "≈800", the
 * member's own rating with the pool's provisional "?" when `play-hub-v3` is on (the review's withOwnReviewProvisional).
 */
export function ratingLabels(game: Pick<CoachGame, "userRating" | "opponentRating" | "opponentIsBot" | "timeClass">, poolRatings: PoolRatings | undefined): { userRatingLabel?: string; opponentRatingLabel?: string } {
  const out: { userRatingLabel?: string; opponentRatingLabel?: string } = {};
  if (game.opponentRating !== null) out.opponentRatingLabel = `${game.opponentIsBot ? "≈" : ""}${game.opponentRating}`;
  if (game.userRating !== null) {
    const pool = game.timeClass ? ratingPoolOf(game.timeClass as TimeClass) : null;
    const r = poolRatings && pool ? poolRatings.find((x) => x.pool === pool) : undefined;
    out.userRatingLabel = `${game.userRating}${r && r.source !== "default" && isProvisional(r.games) ? "?" : ""}`;
  }
  return out;
}

/**
 * The viewer's game by ref (null: unknown or not a player). One statement. A game still in progress comes back with
 * its analysis `none` whatever its rows say: the screen shows `not_ready` and CO-3 answers 409 `analysis_not_done`, so
 * the coach never speaks during a live game (D12) while the member's own URL still opens (plan §12.5
 * coach-live-game-guard: `/review/<live>/coach` → `not_ready`).
 */
export async function loadCoachGame(db: Db, viewer: Pick<Viewer, "id">, gameRef: string): Promise<CoachGame | null> {
  const rows = await db.$queryRaw<CoachGameRow[]>(coachGameSql(viewer.id, gameRef));
  const row = rows[0];
  if (!row) return null;
  return liveGuard(coachGameOf(row), row.endedAt);
}

/**
 * The viewer's coach game on the app's database, once per request render (React cache): the /review/<ref>/coach
 * layout checks it before the segment's loading.tsx streams (an admin who did not play the game passes the review
 * layout's support-read check but must get a real HTTP 404 here, §11.1), and the page's getCoachPage reuses the read.
 */
export const coachGameForRender = cache((viewerId: bigint, gameRef: string): Promise<CoachGame | null> => loadCoachGame(rawDb(prisma), { id: viewerId }, gameRef));

/** A live game (no end yet) is never analysed for the coach (pure; D12). */
export function liveGuard(game: CoachGame, endedAt: unknown): CoachGame {
  if (endedAt !== null && endedAt !== undefined) return game;
  return { ...game, analysis: { status: "none", gradedPlies: 0, totalPlies: 0 }, explainedPlies: [] };
}

/** The newest analysed games of the viewer, newest first (general scope; facts input for the general thread). */
export async function loadRecentGames(
  db: Db,
  viewer: Pick<Viewer, "id">,
  now: Date,
  limit = 5,
  weekLimit = 0,
): Promise<{ games: CoachGame[]; bestThisWeek: boolean; finished: FinishedGameInput[]; analysedAt: (Date | null)[]; week: RecentGameInput[] }> {
  const rows = await db.$queryRaw<(CoachGameRow & { bestThisWeek: boolean; finished: unknown; analysedAt?: unknown; week?: unknown })[]>(recentGamesSql(viewer.id, now, limit, weekLimit));
  const raw = rows[0]?.finished;
  const list = (typeof raw === "string" ? JSON.parse(raw) : raw) as FinishedRow[] | null | undefined;
  const rawWeek = rows[0]?.week;
  const weekRows = (typeof rawWeek === "string" ? JSON.parse(rawWeek) : rawWeek) as CoachGameRow[] | null | undefined;
  return {
    games: rows.map(coachGameOf),
    bestThisWeek: rows.some((r) => r.bestThisWeek === true),
    finished: (Array.isArray(list) ? list : []).map(finishedOf),
    analysedAt: rows.map((r) => asDate(r.analysedAt ?? null)),
    // JSON rows: the ids arrive as numbers (a week game's id is only carried, never compared).
    week: (Array.isArray(weekRows) ? weekRows : []).map((r) => recentGameInput(coachGameOf({ ...r, gameId: BigInt(String(r.gameId)) }))),
  };
}

/** Round 11 (finding 2): the viewer's analysed games of the last 7 days (general scope), newest first. */
export async function loadWeekGames(db: Db, viewer: Pick<Viewer, "id">, now: Date, limit: number): Promise<RecentGameInput[]> {
  const rows = await db.$queryRaw<CoachGameRow[]>(weekGamesSql(viewer.id, now, limit));
  return rows.map(coachGameOf).map(recentGameInput);
}

/**
 * Round 10 (item 1, run 9 #7: three identical "Why did I lose my last game?" on /coach were each answered and counted):
 * the general thread's answers depend on the member's games, so an earlier answer is reused only when no game was
 * finished or analysed after it. The newest of those moments (null: none known).
 */
export function generalContextSince(recent: { finished: readonly FinishedGameInput[]; analysedAt: readonly (Date | null)[] }): Date | null {
  let t = 0;
  for (const f of recent.finished) if (f.endedAt) t = Math.max(t, Date.parse(f.endedAt) || 0);
  for (const a of recent.analysedAt) if (a) t = Math.max(t, a.getTime());
  return t > 0 ? new Date(t) : null;
}

/** A loaded game as the general facts' `RecentGameInput` (no names). */
export function recentGameInput(game: CoachGame): RecentGameInput {
  return { ...game.input, ref: game.ref, accuracy: game.accuracy, endedAt: game.endedAt ? game.endedAt.toISOString() : null };
}

/**
 * Round 9 item G (run 8 #28, #31: "your last game" was the last ANALYSED game, while newer finished games existed): the
 * member's newest finished games, analysed or not (aborted ones aside), newest first. One statement.
 */
export function finishedGamesSql(viewerId: bigint, limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT g."referenceId" AS ref, ${effectiveAnalysisStatusSql()} AS "analysisStatus", g."startingFen", g."startPly", g.moves,
           g."endMethod"::text AS "endMethod", g."ecoCode", g."openingName", gp.color, gp.result::text AS result, gp."endedAt"
      FROM game_players gp
      JOIN games g ON g.id = gp."gameId"
     WHERE gp."userId" = ${viewerId} AND gp."endedAt" IS NOT NULL AND g."endMethod" IS DISTINCT FROM 'ABORTED'::"GameEndMethod"
     ORDER BY gp."endedAt" DESC, gp."gameId" DESC
     LIMIT ${limit}::int`;
}

type FinishedRow = { ref: string; analysisStatus: string; startingFen: string; startPly: unknown; moves: string | null; endMethod: string | null; ecoCode: string | null; openingName: string | null; color: string; result: string | null; endedAt?: unknown };

/** The newest finished games (general scope), analysed or not (one statement; `loadRecentGames` carries them too). */
export async function loadFinishedGames(db: Db, viewer: Pick<Viewer, "id">, limit = 5): Promise<FinishedGameInput[]> {
  const rows = await db.$queryRaw<FinishedRow[]>(finishedGamesSql(viewer.id, limit));
  return rows.map(finishedOf);
}

function finishedOf(row: FinishedRow): FinishedGameInput {
  {
    const moves = row.moves ? row.moves.split(" ").filter(Boolean) : [];
    const o = openingOfGame({ name: row.openingName, eco: row.ecoCode, startingFen: row.startingFen, moves });
    return {
      ref: row.ref,
      analysed: row.analysisStatus === "DONE",
      skipped: row.analysisStatus === "SKIPPED",
      endedAt: asDate(row.endedAt)?.toISOString() ?? null,
      result: row.result ? (RESULTS[row.result] ?? null) : null,
      endMethod: row.endMethod,
      startFen: row.startingFen,
      startPly: num(row.startPly),
      moves,
      userColor: row.color === "b" ? "b" : "w",
      opening: o ? { eco: o.eco ?? null, name: o.name } : null,
    };
  }
}

// ── The thread (RT2) ─────────────────────────────────────────────────────────────────────────────────────────────
export const GENERAL_SUBJECT = "general";

/** One statement: the viewer's thread of (kind, subject) with its newest messages; no row when there is no thread. */
export function threadTailSql(viewerId: bigint, kind: "GAME" | "GENERAL", subjectKey: string, limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT t."referenceId" AS "threadRef", m.*
      FROM coach_threads t ${tailSql(limit, null)}
     WHERE t."userId" = ${viewerId} AND t.kind = ${kind}::"CoachContextKind" AND t."subjectKey" = ${subjectKey}
     ORDER BY m."createdAt" DESC NULLS LAST, m.id DESC NULLS LAST`;
}

type ThreadTail = { ref: string; messages: CoachMessageView[]; nextCursor: string | null } | null;

async function loadThreadTail(db: Db, viewerId: bigint, kind: "GAME" | "GENERAL", subjectKey: string): Promise<ThreadTail> {
  const rows = await db.$queryRaw<TailRow[]>(threadTailSql(viewerId, kind, subjectKey, COACH_CONTEXT_MESSAGES_MAX));
  if (rows.length === 0) return null;
  const page = pageOf(rows, COACH_CONTEXT_MESSAGES_MAX);
  return { ref: rows[0]!.threadRef, messages: page.items, nextCursor: page.nextCursor };
}

// ── Titles and the per-ply view ──────────────────────────────────────────────────────────────────────────────────
const opponentOf = (game: CoachGame) => (game.opponentName.trim() ? game.opponentName.trim() : "your opponent");

/** The thread title: "Your game vs tal_fan_77" | "About your recent games". */
export function threadTitle(game: CoachGame | null): string {
  return (game ? `Your game vs ${opponentOf(game)}` : "About your recent games").slice(0, 120);
}

/** The game thread's per-ply view (null until the analysis is done: the screen shows `not_ready`). */
export function gamePlyView(game: CoachGame, opts: { ply?: number; explain?: boolean; legendChip: boolean }): PlyView | null {
  if (game.analysis.status !== "done") return null;
  const view = buildPlyView({
    ...game.input,
    ply: opts.ply ?? defaultPly(game.input),
    explain: opts.explain === true,
    opponentName: opponentOf(game),
    explainedPlies: game.explainedPlies,
    legendName: opts.legendChip ? game.legendName : null,
  }) as PlyView;
  return withExplainLabel(view);
}

/**
 * Round 7 D3 (staging runs 1, 4, 5: the review showed "After 7.Bh6", the coach "After 6…a5" with "Explain 7.Bh6"):
 * the explain card is about the move PLAYED FROM the board's position (plan T1: the board shows the position after
 * 18…Bg3 with White to move, the card explains 19.Qd2), so the board's label names that move: "Before 7.Bh6 · White to
 * move". Without an explain card the label stays "After <last move> · … to move".
 */
export function withExplainLabel(view: PlyView): PlyView {
  if (!view.explain) return view;
  const rest = view.position.label.includes(" · ") ? view.position.label.slice(view.position.label.indexOf(" · ")) : "";
  return { ...view, position: { ...view.position, label: `Before ${view.explain.san}${rest}`.slice(0, 60) } };
}

/**
 * The general thread's board (§4.3): the position before the first key moment of the newest analysed game, with the
 * general chips and no explain card or game starter. Null when the member has no analysed game (EmptyState).
 */
export function generalPlyView(latest: CoachGame | null, bestThisWeek: boolean, ply?: number, hasWeakness = false): PlyView | null {
  if (!latest) return null;
  const view = buildPlyView({
    ...latest.input,
    ply: ply ?? defaultPly(latest.input),
    explain: false,
    opponentName: opponentOf(latest),
  }) as PlyView;
  return {
    ...view,
    explain: null,
    starter: null,
    suggestions: generalSuggestions({
      lastResult: latest.result,
      hasWeakness,
      lastOpening: latest.openingName,
      bestMoveThisWeek: bestThisWeek,
    }),
  };
}

// ── The context ──────────────────────────────────────────────────────────────────────────────────────────────────
export type CoachPage = {
  context: CoachContext;
  plyView: PlyView | null;
  /** The loaded game (game scope) or the newest analysed game (general scope; the general facts load their 5 games
   *  with `loadRecentGames`). */
  game: CoachGame | null;
  quota: QuotaResult;
};

/** The coach page data (RSC and CO-1): null → 404. */
export async function getCoachPage(
  viewer: Viewer,
  query: CoachPageQuery,
  opts: CoachLoadOptions,
  parts: CoachPageParts = { plyView: true },
): Promise<CoachPage | null> {
  const db = opts.db ?? rawDb(prisma);
  const flags = opts.flags ?? (await getFlags(viewer));
  if (query.scope === "game") {
    if (!query.gameRef) return null;
    const game = opts.db ? await loadCoachGame(db, viewer, query.gameRef) : await coachGameForRender(viewer.id, query.gameRef);
    if (!game) return null;
    const [thread, quota] = await Promise.all([loadThreadTail(db, viewer.id, "GAME", game.ref), loadQuota(db, viewer, opts.now)]);
    const plyView = parts.plyView ? gamePlyView(game, { ply: query.ply, explain: query.explain, legendChip: flags["coach-legend-chip"] === true }) : null;
    return {
      context: {
        scope: "game",
        thread: thread ? { ref: thread.ref, title: threadTitle(game) } : null,
        messages: thread?.messages ?? [],
        nextCursor: thread?.nextCursor ?? null,
        game: {
          ref: game.ref,
          opponentName: opponentOf(game).slice(0, 100),
          ...(game.userName ? { userName: game.userName } : {}),
          userRating: game.userRating,
          opponentRating: game.opponentRating,
          ...ratingLabels(game, flags["play-hub-v3"] ? viewer.ratings : undefined),
          userColor: game.userColor,
          result: game.result ?? "unknown",
          openingName: game.openingName ? game.openingName.slice(0, 120) : null,
        },
        analysis: game.analysis,
        quota: quota.quota,
        limits: { questionMaxChars: COACH_QUESTION_MAX_CHARS },
      },
      plyView,
      game,
      quota,
    };
  }
  const [recent, thread, quota, hasWeakness] = await Promise.all([
    loadRecentGames(db, viewer, opts.now, 1),
    loadThreadTail(db, viewer.id, "GENERAL", GENERAL_SUBJECT),
    loadQuota(db, viewer, opts.now),
    parts.plyView ? hasCoachWeakness(db, viewer) : false,
  ]);
  const latest = recent.games[0] ?? null;
  return {
    context: {
      scope: "general",
      thread: thread ? { ref: thread.ref, title: threadTitle(null) } : null,
      messages: thread?.messages ?? [],
      nextCursor: thread?.nextCursor ?? null,
      game: null,
      latestGame: latest
        ? { opponentName: opponentOf(latest).slice(0, 100), ...(latest.userName ? { userName: latest.userName } : {}), userRating: latest.userRating, opponentRating: latest.opponentRating, ...ratingLabels(latest, flags["play-hub-v3"] ? viewer.ratings : undefined), userColor: latest.userColor }
        : null,
      analysis: latest ? latest.analysis : { status: "none", gradedPlies: 0, totalPlies: 0 },
      quota: quota.quota,
      limits: { questionMaxChars: COACH_QUESTION_MAX_CHARS },
    },
    plyView: parts.plyView ? generalPlyView(latest, recent.bestThisWeek, query.ply, hasWeakness) : null,
    game: latest,
    quota,
  };
}

/**
 * CO-1: the ply-free context; with `ply`, or `view` (the page's default ply), plus `plyView` (an analysed game only).
 * Null → 404.
 */
export async function getCoachContext(viewer: Viewer, query: CoachPageQuery & { view?: boolean }, opts: CoachLoadOptions): Promise<CoachContext | null> {
  const wanted = query.ply !== undefined || query.view === true;
  const page = await getCoachPage(viewer, query, opts, { plyView: wanted });
  if (!page) return null;
  if (!wanted || !page.plyView) return page.context;
  return { ...page.context, plyView: page.plyView };
}
