// POST /api/games/[ref]/complete: finish a bot game (phase-02 plan §6.6.7, §7.1.4, §8.16).
//
// The browser runs bot games, so the server adjudicates the claim (fixes "bot games trust the browser", SEC-07):
// every move must replay, no position before the last may be terminal, a board-verifiable ending must hold on the
// board, and resignation / timeout / agreement / abort are accepted only within §8.16's limits. A forged result is a
// 422 illegal_moves {details.reason: claim_mismatch}.
//
// The write is the socket's own one-statement finish CTE (`@repo/db/live` finishGame: game + the human's
// game_players row + the human's user_stats + gamesVersion; the bot has no game_players row, so its hot stats row is
// never touched, data-model D2) or abortGame for an abort. Both are idempotent on `status = 'IN_PROGRESS'`, so a
// retried complete returns the stored result (`replayed`), which the route answers with `Idempotent-Replayed: true`.
//
// P3 (complete-analysis.server.ts): the finish statement also enqueues the analysis job; the response carries the
// game-over seed `analysis: {status, etaSec}` and the legend block `comparison`, and `followUps` holds the route's
// `after()` work (worker kick, `analysis:queued`, `games:changed`).
import type { CompleteBody, CompleteResponse } from "@repo/contracts/http/games";
import { abortGame, finishGame } from "@repo/db/live";
import { adjudicate } from "@repo/game-core/adjudicate";
import { endMethodFromDb } from "@repo/game-core/snapshot";
import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { warnSafe } from "./access.server";
import { assertBotPlayer, lastClocks } from "./checkpoint.server";
import { pgnSiteOrigin } from "./site-origin";
import { freshCompleteAnalysis, storedCompleteAnalysis, type CompleteFollowUps } from "./complete-analysis.server";
import { readGameRow, type GameRow, type GamesDb } from "./snapshot.server";

/** `completed`: the props of the `bot_game_completed` event (plan §10.1), set only when this call finished the game. */
export type CompleteOutcome = {
  response: CompleteResponse;
  replayed: boolean;
  completed?: { result: "win" | "loss" | "draw" | "aborted"; method: string; plies: number; hints: number; undos: number };
  /** P3: the route's `after()` work (worker kick, user-room events); set only when this call ended the game. */
  followUps?: CompleteFollowUps;
};

const NONE_ANALYSIS = { status: "none", etaSec: null } as const;

/** The stored end of a finished game as the complete response, or null when it cannot be expressed. */
export function storedResult(row: Pick<GameRow, "status" | "outcome" | "endMethod">): CompleteResponse | null {
  if (row.status === "ABORTED") return { status: "ABORTED", outcome: "NONE", method: "aborted", analysis: NONE_ANALYSIS, comparison: null };
  if (row.status !== "COMPLETED") return null;
  const method = endMethodFromDb(row.endMethod);
  if (!method || !row.outcome) return null;
  return { status: "COMPLETED", outcome: row.outcome, method, analysis: NONE_ANALYSIS, comparison: null };
}

function displayName(row: GameRow, side: "w" | "b"): string {
  const name = side === "w" ? (row.wName ?? row.whiteName) : (row.bName ?? row.blackName);
  return name || (row.botElo != null ? `Engine ${row.botElo}` : "?");
}

/**
 * A side's clock as the game ended (fix-r5 F8): the client's final value when it is a plausible one (the clock only
 * runs down after that side's last move: never above its last clock, never below 0), else the last clock.
 */
export function finalClock(claimed: number | undefined, last: number | null): number | null {
  if (claimed === undefined || last === null || !Number.isFinite(claimed) || claimed < 0 || claimed > last) return last;
  return Math.round(claimed);
}

export async function completeBotGame(
  db: GamesDb,
  ref: string,
  viewerId: bigint,
  body: CompleteBody,
  now: Date,
): Promise<CompleteOutcome> {
  const { row, side } = assertBotPlayer(await readGameRow(db, ref), viewerId);
  if (row.status !== "IN_PROGRESS") {
    const stored = storedResult(row);
    if (!stored) throw new ApiError("conflict", { details: { reason: "already_completed" } });
    return { response: await legendPart(row, side, splitUci(row.moves), await withStoredAnalysis(db, ref, viewerId, stored, now), now), replayed: true };
  }

  const untimed = row.timeClass === "UNTIMED";
  const siteOrigin = pgnSiteOrigin();
  const verdict = adjudicate({
    startFen: row.startingFen,
    moves: body.moves,
    clocksMs: body.clocksMs,
    initialMs: untimed ? null : row.initialTimeSeconds * 1000,
    incMs: untimed ? 0 : row.incrementSeconds * 1000,
    humanSide: side,
    // Wall time since the start, measured here: a claim that the bot flagged must fit in it (plan 8.16, FIX-A).
    elapsedMs: Math.max(0, now.getTime() - (row.startedAt ?? row.createdAt).getTime()),
    claim: { result: body.result, method: body.method },
    pgn: {
      ref: row.referenceId,
      mode: "BOT",
      date: (row.startedAt ?? row.createdAt).getTime(),
      white: displayName(row, "w"),
      black: displayName(row, "b"),
      ...(siteOrigin ? { siteOrigin } : {}),
    },
  });
  if (!verdict.ok) {
    warnSafe("bot complete refused", { ref: row.referenceId, code: verdict.code, reason: verdict.reason, ply: verdict.ply });
    // phase-08 §10.2: a refused legend-practice end is a warning, keyed by a hash of the ref (never the ref itself).
    if (row.mode === "LEGEND_BOT") {
      getRouteDeps().telemetry.captureMessage("legend.complete_rejected", {
        level: "warning",
        tags: { gameRefHash: refHash(row.referenceId), code: verdict.code },
      });
    }
    throw new ApiError("illegal_moves", {
      details: verdict.code === "claim_mismatch" ? { reason: "claim_mismatch", why: verdict.reason } : { why: verdict.reason, ply: verdict.ply },
    });
  }

  const moves = body.moves.join(" ");
  const clocks = lastClocks(row.startingFen, body.clocksMs);
  const initialMs = untimed ? null : row.initialTimeSeconds * 1000;
  const whiteTimeMs = finalClock(body.finalClocksMs?.w, clocks.w ?? row.whiteTimeMs ?? initialMs);
  const blackTimeMs = finalClock(body.finalClocksMs?.b, clocks.b ?? row.blackTimeMs ?? initialMs);

  if (verdict.method === "aborted") {
    const res = await abortGame(db, {
      gameId: row.id,
      abortedBy: side,
      endedAt: now,
      moves,
      clocksMs: body.clocksMs,
      plyCount: verdict.plies,
      fen: verdict.finalFen,
      whiteTimeMs,
      blackTimeMs,
    });
    if (!res.aborted) return replayStored(db, ref, viewerId, now);
    return {
      response: { status: "ABORTED", outcome: "NONE", method: "aborted", analysis: { status: "skipped", etaSec: null }, comparison: null },
      replayed: false,
      completed: { result: "aborted", method: "aborted", plies: verdict.plies, ...body.assists },
      followUps: { kick: false, queued: null, memberRef: side === "w" ? row.wRef : row.bRef, gameRef: row.referenceId },
    };
  }

  const res = await finishGame(db, {
    gameId: row.id,
    moves,
    clocksMs: body.clocksMs,
    plyCount: verdict.plies,
    fen: verdict.finalFen,
    whiteTimeMs,
    blackTimeMs,
    method: verdict.method,
    winner: verdict.winner,
    pgn: verdict.pgn,
    endedAt: now,
    metaPatch: { rev: Math.max(body.rev, 0), assists: body.assists },
  });
  if (!res.finished) return replayStored(db, ref, viewerId, now);
  const result = verdict.winner === null ? "draw" : verdict.winner === side ? "win" : "loss";
  const p3 = await freshCompleteAnalysis({
    db,
    viewerId,
    viewerRef: side === "w" ? row.wRef : row.bRef,
    ref: row.referenceId,
    finish: res,
    plies: verdict.plies,
    isLegend: row.chessPositionId !== null,
    nowMs: now.getTime(),
  });
  const fresh = { result, method: verdict.method, plies: verdict.plies, ...body.assists } as const;
  return {
    response: await legendPart(row, side, body.moves, { status: "COMPLETED", outcome: verdict.outcome, method: verdict.method, ...p3.part }, now, fresh),
    replayed: false,
    completed: { result, method: verdict.method, plies: verdict.plies, ...body.assists },
    followUps: p3.followUps,
  };
}

const splitUci = (moves: string | null | undefined): string[] => (moves ?? "").split(/\s+/).filter(Boolean);

/** P8 (phase-08 §7.3 PLAY-4): a `LEGEND_BOT` game's response gains `legend` (the reveal); other games are untouched. */
async function legendPart(
  row: GameRow,
  side: "w" | "b",
  moves: readonly string[],
  response: CompleteResponse,
  now: Date,
  fresh?: { result: "win" | "loss" | "draw" | "aborted"; method: string; plies: number; hints: number; undos: number },
): Promise<CompleteResponse> {
  if (row.mode !== "LEGEND_BOT") return response;
  const { withLegendComplete } = await import("./legend.server");
  return withLegendComplete(response, { row, memberSide: side, memberRef: side === "w" ? row.wRef : row.bRef, moves, now, ...(fresh ? { fresh } : {}) });
}

/** P3: a replay answers the game's current analysis state and legend block (`storedResult` stays pure). */
async function withStoredAnalysis(db: GamesDb, ref: string, viewerId: bigint, stored: CompleteResponse, now: Date): Promise<CompleteResponse> {
  return { ...stored, ...(await storedCompleteAnalysis({ db, viewerId, ref, aborted: stored.status === "ABORTED", nowMs: now.getTime() })) };
}

/** A concurrent complete won the race: answer what it stored. */
async function replayStored(db: GamesDb, ref: string, viewerId: bigint, now: Date): Promise<CompleteOutcome> {
  const row = await readGameRow(db, ref);
  const stored = row ? storedResult(row) : null;
  if (!stored) throw new ApiError("conflict", { details: { reason: "already_completed" } });
  const response = await withStoredAnalysis(db, ref, viewerId, stored, now);
  return { response: row!.whitePlayerId === viewerId || row!.blackPlayerId === viewerId ? await legendPart(row!, row!.whitePlayerId === viewerId ? "w" : "b", splitUci(row!.moves), response, now) : response, replayed: true };
}

/** The first 12 hex characters of sha256(ref): enough to group reports, never the ref itself. */
export function refHash(ref: string): string {
  return createHash("sha256").update(ref).digest("hex").slice(0, 12);
}
