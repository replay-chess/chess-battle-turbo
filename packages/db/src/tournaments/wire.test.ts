import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveGameRecordWire } from "@repo/contracts/internal/tournaments";
import type { LiveGameRecord } from "../live/loadLiveGame";
import { liveGameRecordFromWire, liveGameRecordToWire } from "./wire";

// The shape loadLiveGame returns for a freshly paired, rated tournament game (pure fixture; the socket integration
// test round-trips a record read from Postgres).
const record: LiveGameRecord = {
  id: 9_007_199_254_740_993n,
  ref: "cmgame0000000000000000001",
  status: "IN_PROGRESS",
  mode: "TOURNAMENT",
  rated: true,
  timeClass: "BLITZ",
  startingFen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
  startPly: 4,
  studySeconds: 30,
  initialTimeSeconds: 300,
  incrementSeconds: 3,
  moves: "",
  moveClocksMs: [],
  plyCount: 0,
  fen: null,
  whiteTimeMs: 300_000,
  blackTimeMs: 300_000,
  clockRunning: null,
  phase: "WAITING",
  phaseEndsAt: null,
  lastMoveAt: null,
  startedAt: null,
  completedAt: null,
  createdAt: new Date("2026-12-03T19:00:01.250Z"),
  expiresAt: new Date("2026-12-03T20:30:00.000Z"),
  endMethod: null,
  outcome: null,
  botElo: null,
  creatorId: 41n,
  opponentId: 42n,
  rematchOfId: null,
  rematchOfRef: null,
  chessPositionId: 7n,
  openingId: null,
  tournament: { id: 12n, ref: "cmtourn000000000000000001", name: "Sunday Fischer Cup", slug: "sunday-fischer-cup-7q2" },
  meta: { v: 1, header: "Round 1 position", prefix: [] } as unknown as LiveGameRecord["meta"],
  white: { userId: 41n, ref: "cmuser00000000000000000w1", name: "vera_b", rating: 1184, title: null, avatarUrl: null },
  black: { userId: 42n, ref: "cmuser00000000000000000b1", name: "knightowl_88", rating: 1202, title: "CM", avatarUrl: "https://img.example/a.png" },
  whiteName: "vera_b",
  blackName: "knightowl_88",
  whiteRating: 1184,
  blackRating: 1202,
  ratings: {
    pool: "BLITZ",
    w: { rating: 1184.4, rd: 80.2, volatility: 0.06, games: 12, peak: 1210, peakAt: new Date("2026-11-30T10:00:00.000Z"), seededFrom: "self", seedRating: 1100, seedRd: 200, updatedAt: new Date("2026-12-01T09:00:00.000Z") },
    b: null,
  },
};

describe("INT-10 LiveGameRecord wire (plan §7.4)", () => {
  it("serialises to the strict wire schema and back to an equal record (bigints and dates exact)", () => {
    const wire = liveGameRecordToWire(record);
    const parsed = LiveGameRecordWire.parse(JSON.parse(JSON.stringify(wire)));
    assert.equal(parsed.id, "9007199254740993", "bigint ids travel as exact decimal strings");
    const back = liveGameRecordFromWire(parsed, "sunday-fischer-cup-7q2");
    assert.equal(back.id, record.id);
    assert.deepEqual(back.tournament, record.tournament);
    assert.deepEqual(back.ratings, record.ratings);
    assert.deepEqual(back.white, record.white);
    assert.deepEqual(back.black, record.black);
    assert.deepEqual(back.createdAt, record.createdAt);
    assert.equal(back.chessPositionId, 7n);
    const { meta: _m1, ...rest } = back;
    const { meta: _m2, ...expected } = record;
    void _m1;
    void _m2;
    assert.deepEqual(rest, expected);
  });

  it("the wire's tournament block is { id, ref, name } (the slug is the socket's to add)", () => {
    const wire = liveGameRecordToWire(record);
    assert.deepEqual(wire.tournament, { id: "12", ref: record.tournament!.ref, name: "Sunday Fischer Cup" });
    assert.equal(liveGameRecordFromWire(LiveGameRecordWire.parse(wire)).tournament!.slug, null);
  });
});
