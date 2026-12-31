// INT-9 / WS-7 schedule items (lib/realtime/tournament-schedule.ts): a legacy tournament's clock outside the three
// presets is armed with `preset: null` (verify-2 correctness 3), a preset clock keeps its key, a row with no clock time
// or no position is not armed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ScheduleItem } from "@repo/contracts/internal/tournaments";
import { scheduleItemOf } from "./tournament-schedule";

const row = (over: Record<string, unknown> = {}) =>
  ({
    id: "41",
    slug: "legacy-five-0-abc",
    ref: "clegacyfive00000000000001",
    status: "LOBBY",
    name: "Legacy Five Zero",
    startsAtMs: 1_800_000_000_000,
    endsAtMs: null,
    lobbyOpensAtMs: 1_799_996_400_000,
    lateJoinUntilMs: 1_800_002_400_000,
    durationMinutes: 60,
    initialSeconds: 300,
    incrementSeconds: 0,
    startDelays: 0,
    participantCount: 3,
    maxParticipants: null,
    positions: [{ order: 0, fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", label: "Standard start" }],
    ...over,
  }) as Parameters<typeof scheduleItemOf>[0];

describe("scheduleItemOf", () => {
  it("a non-preset legacy clock (5+0) is armed with preset null and its seconds; the contract accepts it", () => {
    const item = scheduleItemOf(row());
    assert.ok(item);
    assert.deepEqual(item.clock, { preset: null, initialSeconds: 300, incrementSeconds: 0 });
    assert.equal(item.pool, "blitz");
    assert.ok(item.maxGameSec > 0);
    assert.equal(ScheduleItem.safeParse(item).success, true);
  });

  it("a preset clock keeps its key", () => {
    assert.deepEqual(scheduleItemOf(row({ initialSeconds: 300, incrementSeconds: 3 }))!.clock, { preset: "5+3", initialSeconds: 300, incrementSeconds: 3 });
  });

  it("no clock time or no position: not armed", () => {
    assert.equal(scheduleItemOf(row({ initialSeconds: 0 })), null);
    assert.equal(scheduleItemOf(row({ positions: [] })), null);
  });
});
