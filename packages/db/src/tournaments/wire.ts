// INT-10's `LiveGameRecord` on the wire (phase-12 plan §7.4, §8.3; CT/internal/tournaments.ts LiveGameRecordWire): the
// web serialises the record of each game it created for a pairing, the socket revives it and opens the session with
// no read. JSON has no bigint and no Date: ids travel as decimal strings, times as ISO-8601 UTC. Both directions live
// here so the web (P12-C2) and the socket (P12-D) cannot drift; `wire.test.ts` round-trips a real record.
//
// The tournament block travels as `{ id, ref, name }` (the wire is strict); the socket adds the slug it paired in.
import type { LiveGameRecordWire } from "@repo/contracts/internal/tournaments";
import { parseGameMeta } from "../json/game-meta";
import type { LiveGameRecord, LivePlayerRecord, LivePoolRating } from "../live/loadLiveGame";
import type { GameEndMethod } from "../live/types";

const iso = (d: Date): string => d.toISOString();
const isoOrNull = (d: Date | null): string | null => (d ? d.toISOString() : null);
const idOrNull = (v: bigint | null): string | null => (v == null ? null : v.toString());

function sideToWire(p: LivePlayerRecord | null): LiveGameRecordWire["white"] {
  if (!p) return null;
  return {
    userId: p.userId.toString(),
    ref: p.ref,
    name: p.name.slice(0, 100),
    rating: p.rating == null ? null : Math.round(p.rating),
    title: p.title,
    avatarUrl: p.avatarUrl,
  };
}

function sideFromWire(p: LiveGameRecordWire["white"]): LivePlayerRecord | null {
  if (!p) return null;
  return { userId: BigInt(p.userId), ref: p.ref, name: p.name, rating: p.rating, title: p.title, avatarUrl: p.avatarUrl };
}

type PoolWire = NonNullable<NonNullable<LiveGameRecordWire["ratings"]>["w"]>;

function poolToWire(r: LivePoolRating | null): PoolWire | null {
  if (!r) return null;
  return {
    rating: r.rating,
    rd: r.rd,
    volatility: r.volatility,
    games: r.games,
    peak: r.peak,
    peakAt: isoOrNull(r.peakAt),
    seededFrom: r.seededFrom,
    seedRating: r.seedRating,
    seedRd: r.seedRd,
    updatedAt: iso(r.updatedAt),
  };
}

function poolFromWire(r: PoolWire | null): LivePoolRating | null {
  if (!r) return null;
  return {
    rating: r.rating,
    rd: r.rd,
    volatility: r.volatility,
    games: r.games,
    peak: r.peak,
    peakAt: r.peakAt ? new Date(r.peakAt) : null,
    seededFrom: r.seededFrom,
    seedRating: r.seedRating,
    seedRd: r.seedRd,
    updatedAt: new Date(r.updatedAt),
  };
}

/** The record as INT-10 sends it (validate with `LiveGameRecordWire` before sending). */
export function liveGameRecordToWire(r: LiveGameRecord): LiveGameRecordWire {
  return {
    id: r.id.toString(),
    ref: r.ref,
    status: r.status,
    mode: r.mode,
    rated: r.rated,
    timeClass: r.timeClass,
    startingFen: r.startingFen,
    startPly: r.startPly,
    studySeconds: r.studySeconds,
    initialTimeSeconds: r.initialTimeSeconds,
    incrementSeconds: r.incrementSeconds,
    moves: r.moves,
    moveClocksMs: [...r.moveClocksMs],
    plyCount: r.plyCount,
    fen: r.fen,
    whiteTimeMs: r.whiteTimeMs,
    blackTimeMs: r.blackTimeMs,
    clockRunning: r.clockRunning,
    phase: r.phase,
    phaseEndsAt: isoOrNull(r.phaseEndsAt),
    lastMoveAt: isoOrNull(r.lastMoveAt),
    startedAt: isoOrNull(r.startedAt),
    completedAt: isoOrNull(r.completedAt),
    createdAt: iso(r.createdAt),
    expiresAt: iso(r.expiresAt),
    endMethod: r.endMethod,
    outcome: r.outcome,
    botElo: r.botElo,
    creatorId: idOrNull(r.creatorId),
    opponentId: idOrNull(r.opponentId),
    rematchOfId: idOrNull(r.rematchOfId),
    rematchOfRef: r.rematchOfRef,
    chessPositionId: idOrNull(r.chessPositionId),
    openingId: idOrNull(r.openingId),
    tournament: r.tournament ? { id: r.tournament.id.toString(), ref: r.tournament.ref, name: r.tournament.name.slice(0, 100) } : null,
    meta: r.meta ? (JSON.parse(JSON.stringify(r.meta)) as Record<string, unknown>) : null,
    white: sideToWire(r.white),
    black: sideToWire(r.black),
    whiteName: r.whiteName,
    blackName: r.blackName,
    whiteRating: r.whiteRating,
    blackRating: r.blackRating,
    ratings: r.ratings ? { pool: r.ratings.pool, w: poolToWire(r.ratings.w), b: poolToWire(r.ratings.b) } : null,
  };
}

/** The socket side: the record INT-10 returned, ready for `buildServerGame`. `slug` is the arena the pairer paired in. */
export function liveGameRecordFromWire(w: LiveGameRecordWire, slug: string | null = null): LiveGameRecord {
  const big = (v: string | null): bigint | null => (v == null ? null : BigInt(v));
  const date = (v: string | null): Date | null => (v == null ? null : new Date(v));
  return {
    id: BigInt(w.id),
    ref: w.ref,
    status: w.status,
    mode: w.mode,
    rated: w.rated,
    timeClass: w.timeClass,
    startingFen: w.startingFen,
    startPly: w.startPly,
    studySeconds: w.studySeconds,
    initialTimeSeconds: w.initialTimeSeconds,
    incrementSeconds: w.incrementSeconds,
    moves: w.moves,
    moveClocksMs: [...w.moveClocksMs],
    plyCount: w.plyCount,
    fen: w.fen,
    whiteTimeMs: w.whiteTimeMs,
    blackTimeMs: w.blackTimeMs,
    clockRunning: w.clockRunning,
    phase: w.phase,
    phaseEndsAt: date(w.phaseEndsAt),
    lastMoveAt: date(w.lastMoveAt),
    startedAt: date(w.startedAt),
    completedAt: date(w.completedAt),
    createdAt: new Date(w.createdAt),
    expiresAt: new Date(w.expiresAt),
    endMethod: w.endMethod as GameEndMethod | null,
    outcome: w.outcome,
    botElo: w.botElo,
    creatorId: big(w.creatorId),
    opponentId: big(w.opponentId),
    rematchOfId: big(w.rematchOfId),
    rematchOfRef: w.rematchOfRef,
    chessPositionId: big(w.chessPositionId),
    openingId: big(w.openingId),
    tournament: w.tournament ? { id: BigInt(w.tournament.id), ref: w.tournament.ref, name: w.tournament.name, slug } : null,
    meta: parseGameMeta(w.meta),
    white: sideFromWire(w.white),
    black: sideFromWire(w.black),
    whiteName: w.whiteName,
    blackName: w.blackName,
    whiteRating: w.whiteRating,
    blackRating: w.blackRating,
    ratings: w.ratings ? { pool: w.ratings.pool, w: poolFromWire(w.ratings.w), b: poolFromWire(w.ratings.b) } : null,
  };
}
