import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DELETED_PLAYER_NAME as CT_DELETED_PLAYER_NAME } from "@repo/contracts/http/account";
import { ratingPoolOf, timeClassOf } from "@repo/game-core/rules/timeClass";
import { DELETED_PLAYER_NAME as P10_DELETED_PLAYER_NAME } from "../account/deletion-plan";
import {
  DEFAULT_MAX_PLAYERS,
  DELETED_PLAYER_NAME,
  HARD_MAX_PLAYERS,
  TOURNAMENT_CLOCKS,
  TOURNAMENT_CLOCK_KEYS,
  capMessage,
  clockSpecOf,
  endsAtFor,
  forcedFinalizeAt,
  lateJoinUntilFor,
  lobbyOpensAtFor,
  maxGameSec,
  maxParticipantsError,
  playerCap,
  ratingPoolFor,
  startWindow,
  startsAtError,
  tournamentClockKey,
} from "./limits";

const MIN = 60_000;

describe("DELETED_PLAYER_NAME", () => {
  it("equals P10's string (contracts and the deletion plan)", () => {
    assert.equal(DELETED_PLAYER_NAME, "Deleted player");
    assert.equal(DELETED_PLAYER_NAME, CT_DELETED_PLAYER_NAME);
    assert.equal(DELETED_PLAYER_NAME, P10_DELETED_PLAYER_NAME);
  });
});

describe("player cap (D12-18)", () => {
  it("TOURNAMENT_MAX_PLAYERS unset, empty or junk → 64", () => {
    assert.equal(DEFAULT_MAX_PLAYERS, 64);
    for (const raw of [undefined, null, "", "  ", "abc", "64.5", Number.NaN, 12.5]) assert.equal(playerCap(raw), 64, String(raw));
  });

  it("clamps to 2…256", () => {
    assert.equal(playerCap("64"), 64);
    assert.equal(playerCap(" 128 "), 128);
    assert.equal(playerCap("256"), 256);
    assert.equal(playerCap("1000"), HARD_MAX_PLAYERS);
    assert.equal(playerCap(1), 2);
    assert.equal(playerCap("-5"), 2);
  });

  it("maxParticipants refusals (ADM-8b create, ADM-8d edit)", () => {
    assert.equal(maxParticipantsError(24, 64), null);
    assert.equal(maxParticipantsError(64, 64), null);
    assert.equal(maxParticipantsError(65, 64), "above_cap");
    assert.equal(maxParticipantsError(1, 64), "below_min");
    assert.equal(maxParticipantsError(2.5, 64), "not_integer");
    assert.equal(maxParticipantsError(10, 64, 12), "below_participants");
    assert.equal(maxParticipantsError(12, 64, 12), null);
  });

  it("the field copy reads 'Between 2 and {cap}.'", () => {
    assert.equal(capMessage(64), "Between 2 and 64.");
    assert.equal(capMessage(256), "Between 2 and 256.");
  });
});

describe("start window (ADM-8b: ≥ now + 10 min, ≤ now + 60 days)", () => {
  const now = new Date("2026-11-01T12:00:00Z");
  it("inclusive at both ends", () => {
    const w = startWindow(now);
    assert.equal(w.earliest.getTime(), now.getTime() + 10 * MIN);
    assert.equal(w.latest.getTime(), now.getTime() + 60 * 24 * 60 * MIN);
    assert.equal(startsAtError(w.earliest, now), null);
    assert.equal(startsAtError(w.latest, now), null);
    assert.equal(startsAtError(new Date(w.earliest.getTime() - 1), now), "too_soon");
    assert.equal(startsAtError(new Date(w.latest.getTime() + 1), now), "too_far");
    assert.equal(startsAtError(new Date(Number.NaN), now), "invalid");
  });
});

describe("clocks and time classes (plan §8.11)", () => {
  it("the three tournament clocks", () => {
    assert.deepEqual(TOURNAMENT_CLOCK_KEYS, ["3+2", "5+3", "10+0"]);
    assert.equal(tournamentClockKey({ initialSeconds: 300, incrementSeconds: 3 }), "5+3");
    assert.equal(tournamentClockKey({ initialSeconds: 300, incrementSeconds: 0 }), null);
  });

  it("bands: 3+2 → 260 s Blitz, 5+3 → 420 s Blitz, 10+0 → 600 s Rapid; labels 'Blitz 5+3'", () => {
    assert.deepEqual(clockSpecOf(TOURNAMENT_CLOCKS["3+2"]), { initialSeconds: 180, incrementSeconds: 2, label: "Blitz 3+2", pool: "blitz" });
    assert.deepEqual(clockSpecOf(TOURNAMENT_CLOCKS["5+3"]), { initialSeconds: 300, incrementSeconds: 3, label: "Blitz 5+3", pool: "blitz" });
    assert.deepEqual(clockSpecOf(TOURNAMENT_CLOCKS["10+0"]), { initialSeconds: 600, incrementSeconds: 0, label: "Rapid 10+0", pool: "rapid" });
  });

  it("the rating pool equals game-core's ratingPoolOf(timeClassOf(...)) for 3+2, 5+3 and 10+0", () => {
    const expected = { "3+2": "BLITZ", "5+3": "BLITZ", "10+0": "RAPID" } as const;
    for (const k of TOURNAMENT_CLOCK_KEYS) {
      const tc = TOURNAMENT_CLOCKS[k];
      assert.equal(ratingPoolFor(tc), ratingPoolOf(timeClassOf(tc)), k);
      assert.equal(ratingPoolFor(tc), expected[k], k);
      assert.equal(clockSpecOf(tc).pool.toUpperCase(), timeClassOf(tc), k);
    }
  });

  it("the plan's Lichess band edges (< 180 bullet, < 480 blitz, < 1500 rapid, else classical)", () => {
    assert.equal(clockSpecOf({ initialSeconds: 179, incrementSeconds: 0 }).pool, "bullet");
    assert.equal(clockSpecOf({ initialSeconds: 180, incrementSeconds: 0 }).pool, "blitz");
    assert.equal(clockSpecOf({ initialSeconds: 479, incrementSeconds: 0 }).pool, "blitz");
    assert.equal(clockSpecOf({ initialSeconds: 480, incrementSeconds: 0 }).pool, "rapid");
    assert.equal(clockSpecOf({ initialSeconds: 1499, incrementSeconds: 0 }).pool, "rapid");
    assert.equal(clockSpecOf({ initialSeconds: 1500, incrementSeconds: 0 }).pool, "classical");
    assert.equal(ratingPoolFor({ initialSeconds: 1800, incrementSeconds: 0 }), "RAPID");
  });
});

describe("lifecycle times (plan §8.7)", () => {
  it("maxGameSec: 3+2 → 750, 5+3 → 1,110, 10+0 → 1,350", () => {
    assert.equal(maxGameSec(TOURNAMENT_CLOCKS["3+2"]), 750);
    assert.equal(maxGameSec(TOURNAMENT_CLOCKS["5+3"]), 1110);
    assert.equal(maxGameSec(TOURNAMENT_CLOCKS["10+0"]), 1350);
  });

  it("a 19:00–20:00 arena: lobby 18:00, late entries until 19:50, forced finalize at endsAt + maxGameSec", () => {
    const startsAt = new Date("2026-11-01T19:00:00Z");
    assert.equal(lobbyOpensAtFor(startsAt).toISOString(), "2026-11-01T18:00:00.000Z");
    const endsAt = endsAtFor(startsAt, 60);
    assert.equal(endsAt.toISOString(), "2026-11-01T20:00:00.000Z");
    assert.equal(lateJoinUntilFor(endsAt).toISOString(), "2026-11-01T19:50:00.000Z");
    assert.equal(forcedFinalizeAt(endsAt, TOURNAMENT_CLOCKS["5+3"]).toISOString(), "2026-11-01T20:18:30.000Z");
  });
});
