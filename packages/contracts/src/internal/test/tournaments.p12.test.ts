// P12 internal contracts (phase-12 plan §7.4 INT-9/10/11, §7.5 WS-7, §9.4): versioned bodies, the schedule item the
// socket arms its timers from, the INT-10 batch and its per-pair results, and the start / finalize outcomes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INTERNAL_BODY_MAX_BYTES } from "../../socket/limits";
import { INTERNAL_PATHS, kidMayCall } from "../auth";
import {
  InternalFinalizeBody,
  InternalStartData,
  LiveGameRecordWire,
  PairingsBody,
  PairingsData,
  ScheduleData,
  ScheduleItem,
  ScheduleUpsertBody,
  TOURNAMENT_INTERNAL_PATHS,
  TOURNAMENT_PAIR_BATCH_MAX,
} from "../tournaments";

const REF = "cm4t0urn10001slzarenacup1";
const W = "cm1a7s3c10003ls8dh2m7q5yt";
const B = "cm2b8t4d20004mt9ei3n8r6zu";
const OPERA = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10";

function item(over: Partial<Record<string, unknown>> = {}) {
  return {
    v: 1,
    slug: "sunday-fischer-cup-7q2",
    ref: REF,
    id: "1842",
    status: "lobby",
    name: "Sunday Fischer Cup",
    startsAt: "2026-11-02T19:00:00.000Z",
    endsAt: null,
    lobbyOpensAt: "2026-11-02T18:00:00.000Z",
    lateJoinUntil: null,
    durationMinutes: 60,
    positions: Array.from({ length: 10 }, (_, order) => ({ order, fen: OPERA, label: "Morphy vs Duke Karl, Paris 1858" })),
    clock: { preset: "5+3", initialSeconds: 300, incrementSeconds: 3 },
    pool: "blitz",
    maxGameSec: 1_110,
    startDelays: 0,
    participantCount: 31,
    maxParticipants: 64,
    ...over,
  };
}

function record(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "90211",
    ref: "cm3p9q7m10005slzparena7kq",
    status: "IN_PROGRESS",
    mode: "TOURNAMENT",
    rated: true,
    timeClass: "BLITZ",
    startingFen: OPERA,
    startPly: 18,
    studySeconds: 30,
    initialTimeSeconds: 300,
    incrementSeconds: 3,
    moves: "",
    moveClocksMs: [],
    plyCount: 0,
    fen: OPERA,
    whiteTimeMs: 300_000,
    blackTimeMs: 300_000,
    clockRunning: null,
    phase: "STUDY",
    phaseEndsAt: "2026-11-02T19:12:35.000Z",
    lastMoveAt: null,
    startedAt: null,
    completedAt: null,
    createdAt: "2026-11-02T19:12:00.000Z",
    expiresAt: "2026-11-02T21:12:00.000Z",
    endMethod: null,
    outcome: null,
    botElo: null,
    creatorId: null,
    opponentId: null,
    rematchOfId: null,
    rematchOfRef: null,
    chessPositionId: "3301",
    openingId: null,
    tournament: { id: "1842", ref: REF, name: "Sunday Fischer Cup" },
    meta: { v: 1, clientPairId: "p-7f3a9c1d" },
    white: { userId: "17", ref: W, name: "Vera Bogdanova", rating: 1_847, title: null, avatarUrl: null },
    black: { userId: "23", ref: B, name: "Martin K", rating: 1_812, title: null, avatarUrl: null },
    whiteName: null,
    blackName: null,
    whiteRating: 1_847,
    blackRating: 1_812,
    ratings: { pool: "BLITZ", w: null, b: null },
    ...over,
  };
}

describe("P12 internal contracts", () => {
  it("INT-9 / WS-7 schedule items: v 1, ids as decimal strings, ≤ 10 positions; payload sizes (§9.4)", () => {
    assert.equal(ScheduleItem.safeParse(item()).success, true);
    assert.equal(ScheduleItem.safeParse(item({ v: 2 })).success, false);
    assert.equal(ScheduleItem.safeParse(item({ id: 1842 })).success, false, "bigint ids travel as strings");
    assert.equal(ScheduleItem.safeParse(item({ status: "completed" })).success, false, "only lobby and active are scheduled");
    assert.equal(ScheduleItem.safeParse(item({ startDelays: 2 })).success, false, "one delay at most");
    // §9.4's 20 KB holds for a realistic week (10 tournaments × 5 positions). Its "30 × 10" worst case does not: every
    // position carries a full FEN and its label (≈ 52 KB measured, plan clarification); it still fits the socket's
    // 64 KB internal body cap, and so does the largest WS-7 push (20 items × 10 positions).
    const week = { items: Array.from({ length: 10 }, (_, i) => item({ slug: `sunday-fischer-cup-${i}`, positions: item().positions.slice(0, 5) })) };
    assert.equal(ScheduleData.safeParse(week).success, true);
    assert.ok(JSON.stringify(week).length <= 20 * 1_024, `week: ${JSON.stringify(week).length} B`);
    const thirty = { items: Array.from({ length: 30 }, (_, i) => item({ slug: `sunday-fischer-cup-${i}` })) };
    assert.equal(ScheduleData.safeParse(thirty).success, true);
    assert.ok(JSON.stringify(thirty).length <= INTERNAL_BODY_MAX_BYTES, `30 × 10: ${JSON.stringify(thirty).length} B`);
    const push = { v: 1, items: Array.from({ length: 20 }, (_, i) => item({ slug: `sunday-fischer-cup-${i}` })) };
    assert.equal(ScheduleUpsertBody.safeParse(push).success, true);
    assert.ok(JSON.stringify(push).length <= INTERNAL_BODY_MAX_BYTES, `WS-7 push: ${JSON.stringify(push).length} B`);
  });

  it("WS-7: items and removals, never empty, ≤ 20 items; the web alone may call it", () => {
    assert.equal(ScheduleUpsertBody.safeParse({ v: 1, items: [item()] }).success, true);
    assert.equal(ScheduleUpsertBody.safeParse({ v: 1, items: [], removed: [{ slug: "sunday-fischer-cup-7q2", reason: "cancelled" }] }).success, true);
    assert.equal(ScheduleUpsertBody.safeParse({ v: 1, items: [] }).success, false);
    assert.equal(ScheduleUpsertBody.safeParse({ v: 1, items: Array.from({ length: 21 }, () => item()) }).success, false);
    assert.equal(TOURNAMENT_INTERNAL_PATHS.socketSchedule, "/internal/tournaments/schedule");
    assert.ok((INTERNAL_PATHS as readonly string[]).includes(TOURNAMENT_INTERNAL_PATHS.socketSchedule));
    assert.equal(kidMayCall("web", TOURNAMENT_INTERNAL_PATHS.socketSchedule), true);
    assert.equal(kidMayCall("wk", TOURNAMENT_INTERNAL_PATHS.socketSchedule), false);
  });

  it("INT-10: 1-8 pairs with a client pair id; per-pair results carry the live game record or a refusal code", () => {
    const pair = { whiteRef: W, blackRef: B, clientPairId: "p-7f3a9c1d" };
    assert.equal(PairingsBody.safeParse({ v: 1, pairs: [pair] }).success, true);
    assert.equal(PairingsBody.safeParse({ v: 1, pairs: [] }).success, false);
    assert.equal(PairingsBody.safeParse({ v: 1, pairs: Array.from({ length: TOURNAMENT_PAIR_BATCH_MAX + 1 }, () => pair) }).success, false);
    assert.equal(PairingsBody.safeParse({ v: 1, pairs: [{ ...pair, clientPairId: "x" }] }).success, false);
    const data = {
      results: [
        { clientPairId: "p-7f3a9c1d", ok: true, game: record() },
        { clientPairId: "p-0c2e8b4a", ok: false, code: "in_game" },
      ],
    };
    assert.equal(PairingsData.safeParse(data).success, true);
    assert.equal(PairingsData.safeParse({ results: [{ clientPairId: "p-0c2e8b4a", ok: false, code: "already_queued" }] }).success, false);
    assert.equal(LiveGameRecordWire.safeParse(record({ id: 90211 })).success, false, "bigints are decimal strings");
    assert.equal(LiveGameRecordWire.safeParse(record({ createdAt: new Date() })).success, false, "dates are ISO strings");
    assert.equal(LiveGameRecordWire.safeParse(record({ ratings: undefined })).success, true, "P9's ratings stay optional");
  });

  it("INT-11a outcomes and INT-11b bodies", () => {
    for (const ok of [
      { outcome: "started", startedAt: "2026-11-02T19:00:00.000Z", endsAt: "2026-11-02T20:00:00.000Z", lateJoinUntil: "2026-11-02T19:50:00.000Z" },
      { outcome: "delayed", startsAt: "2026-11-02T19:10:00.000Z" },
      { outcome: "cancelled", reason: "not_enough_players" },
      { outcome: "noop", status: "active" },
    ]) {
      assert.equal(InternalStartData.safeParse(ok).success, true, ok.outcome);
    }
    assert.equal(InternalStartData.safeParse({ outcome: "cancelled", reason: "admin" }).success, false);
    assert.equal(InternalFinalizeBody.safeParse({ v: 1, at: "2026-11-02T20:18:30.000Z", forced: true }).success, true);
    assert.equal(InternalFinalizeBody.safeParse({ v: 1, at: "2026-11-02T20:18:30.000Z" }).success, false);
  });
});
