import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ADMIN_PHASES,
  JOIN_STATES,
  LIST_TABS,
  TOURNAMENT_PHASES,
  adminPhase,
  canJoin,
  derivePhase,
  joinStateOf,
  listTab,
  toMs,
  type JoinStateInput,
} from "./phase";

const MIN = 60_000;
// A 19:00–20:00 arena (plan §8.7: lobby at 18:00, late entries until 19:50).
const startsAt = new Date("2026-11-01T19:00:00Z");
const lobbyOpensAt = new Date("2026-11-01T18:00:00Z");
const endsAt = new Date("2026-11-01T20:00:00Z");
const lateJoinUntil = new Date("2026-11-01T19:50:00Z");
const at = (d: Date, deltaMs: number) => new Date(d.getTime() + deltaMs);

const lobby: JoinStateInput = {
  status: "LOBBY",
  startsAt,
  lobbyOpensAt,
  endsAt: null,
  lateJoinUntil: null,
  participantCount: 4,
  maxParticipants: 24,
};
const active: JoinStateInput = { ...lobby, status: "ACTIVE", endsAt, lateJoinUntil };

describe("derivePhase (plan §8.4)", () => {
  it("upcoming until lobbyOpensAt, lobby from it (−1 ms / +0)", () => {
    assert.equal(derivePhase(lobby, at(lobbyOpensAt, -1)), "upcoming");
    assert.equal(derivePhase(lobby, lobbyOpensAt), "lobby");
    assert.equal(derivePhase(lobby, at(startsAt, 5 * MIN)), "lobby"); // waiting for the start call
  });

  it("live until endsAt, finishing from it (−1 ms / +0)", () => {
    assert.equal(derivePhase(active, at(endsAt, -1)), "live");
    assert.equal(derivePhase(active, endsAt), "finishing");
    assert.equal(derivePhase({ ...active, endsAt: null }, at(endsAt, 60 * MIN)), "live");
  });

  it("COMPLETED → finished, CANCELLED → cancelled, whatever the time", () => {
    assert.equal(derivePhase({ ...active, status: "COMPLETED" }, at(lobbyOpensAt, -1)), "finished");
    assert.equal(derivePhase({ ...lobby, status: "CANCELLED" }, at(endsAt, 1)), "cancelled");
  });

  it("accepts epoch ms and ISO strings (socket and client)", () => {
    assert.equal(derivePhase({ ...lobby, lobbyOpensAt: lobbyOpensAt.toISOString() }, lobbyOpensAt.getTime() - 1), "upcoming");
    assert.equal(derivePhase(active, endsAt.toISOString()), "finishing");
    assert.throws(() => derivePhase(lobby, "not a date"), RangeError);
    assert.equal(toMs("2026-11-01T19:00:00Z"), startsAt.getTime());
  });

  it("a legacy row without lobbyOpensAt opens 60 min before startsAt", () => {
    const legacy = { ...lobby, lobbyOpensAt: null };
    assert.equal(derivePhase(legacy, at(lobbyOpensAt, -1)), "upcoming");
    assert.equal(derivePhase(legacy, lobbyOpensAt), "lobby");
    assert.equal(derivePhase({ status: "LOBBY", lobbyOpensAt: null, endsAt: null }, startsAt), "lobby");
  });
});

describe("joinStateOf (plan §8.4)", () => {
  it("open more than 10 min before the start", () => {
    assert.equal(joinStateOf(lobby, at(startsAt, -10 * MIN - 1)), "open");
    assert.equal(joinStateOf(lobby, at(lobbyOpensAt, -MIN)), "open"); // upcoming
  });

  it("starting soon at 9:59 before, still open at 10:00 before", () => {
    assert.equal(joinStateOf(lobby, at(startsAt, -10 * MIN)), "open");
    assert.equal(joinStateOf(lobby, at(startsAt, -(9 * MIN + 59_000))), "starting_soon");
    assert.equal(joinStateOf(lobby, at(startsAt, 3 * MIN)), "starting_soon"); // start call pending
  });

  it("late entry while live before lateJoinUntil, closed at it", () => {
    assert.equal(joinStateOf(active, at(lateJoinUntil, -1)), "late_entry");
    assert.equal(joinStateOf(active, lateJoinUntil), "closed");
  });

  it("closed while finishing and when finished", () => {
    assert.equal(joinStateOf(active, endsAt), "closed");
    assert.equal(joinStateOf({ ...active, status: "COMPLETED" }, at(endsAt, MIN)), "closed");
  });

  it("a live row without lateJoinUntil closes 10 min before endsAt", () => {
    const row = { ...active, lateJoinUntil: null };
    assert.equal(joinStateOf(row, at(endsAt, -10 * MIN - 1)), "late_entry");
    assert.equal(joinStateOf(row, at(endsAt, -10 * MIN)), "closed");
  });

  it("full when participantCount reaches maxParticipants; no cap is never full", () => {
    assert.equal(joinStateOf({ ...lobby, participantCount: 24 }, at(startsAt, -30 * MIN)), "full");
    assert.equal(joinStateOf({ ...active, participantCount: 25 }, at(startsAt, 5 * MIN)), "full");
    assert.equal(joinStateOf({ ...lobby, participantCount: 23 }, at(startsAt, -30 * MIN)), "open");
    assert.equal(joinStateOf({ ...lobby, participantCount: 500, maxParticipants: null }, at(startsAt, -30 * MIN)), "open");
  });

  it("cancelled first, even when full", () => {
    assert.equal(joinStateOf({ ...lobby, status: "CANCELLED", participantCount: 24 }, startsAt), "cancelled");
  });

  it("canJoin only in open, starting_soon and late_entry", () => {
    assert.deepEqual(
      JOIN_STATES.filter(canJoin),
      ["open", "starting_soon", "late_entry"],
    );
  });
});

describe("adminPhase and listTab", () => {
  it("map every phase", () => {
    assert.deepEqual(
      TOURNAMENT_PHASES.map((p) => [p, adminPhase(p), listTab(p)]),
      [
        ["upcoming", "scheduled", "upcoming"],
        ["lobby", "lobby", "upcoming"],
        ["live", "live", "live"],
        ["finishing", "live", "live"],
        ["finished", "completed", "finished"],
        ["cancelled", "cancelled", null],
      ],
    );
  });

  it("the unions list the contract's enum values in the contract's order", () => {
    assert.deepEqual([...TOURNAMENT_PHASES], ["upcoming", "lobby", "live", "finishing", "finished", "cancelled"]);
    assert.deepEqual([...ADMIN_PHASES], ["scheduled", "lobby", "live", "completed", "cancelled"]);
    assert.deepEqual([...JOIN_STATES], ["open", "starting_soon", "late_entry", "closed", "full", "cancelled"]);
    assert.deepEqual([...LIST_TABS], ["live", "upcoming", "finished"]);
  });
});
