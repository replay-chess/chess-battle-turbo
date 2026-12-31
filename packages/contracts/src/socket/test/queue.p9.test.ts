// P9 matchmaking protocol (phase-09 plan §7.3, §8.2, §9.4; interface check §0.12): the two queue commands in the one
// command table, their payloads and acks, the four queue events and where they are routed, the widened game protocol
// (`stakes`, `provisional`, rated `game:result`, the no-show abort), and that a P2-era payload still parses.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSocketErrorCode } from "../codes";
import { AckError, COMMANDS, parseCommand } from "../commands";
import { GAME_EVENTS, GameResultEvent, RatingChange } from "../events";
import { queueEventFixtures, queueJoinOkFixture, QUEUE_GAME_REF } from "../fixtures/queue";
import { AbortedBy, GameState, PlayerView } from "../game";
import {
  PoolKey,
  QUEUE_EVENTS,
  QUEUE_JOIN_MIN_INTERVAL_MS,
  QUEUE_SINCE_MAX_MS,
  QueueJoinCommand,
  QueueMatchedEvent,
  queueSub,
} from "../queue";
import { emitEventFor, EMIT_EVENTS, QUEUE_EVENT_SPECS, SERVER_EVENTS } from "../registry";
import { eventFixtures, gameStateFixture, T0 } from "./fixtures";

describe("queue commands", () => {
  it("are rows of the single command table, with the plan's errors and a 1-per-2 s join window", () => {
    assert.deepEqual(COMMANDS["queue:join"].errors, ["not_member", "already_in_game", "draining", "invalid", "not_allowed"]);
    for (const code of COMMANDS["queue:join"].errors) assert.ok(isSocketErrorCode(code), code);
    assert.deepEqual(COMMANDS["queue:join"].rate, { limit: 1, windowMs: QUEUE_JOIN_MIN_INTERVAL_MS });
    assert.equal(QUEUE_JOIN_MIN_INTERVAL_MS, 2_000);
    assert.deepEqual(COMMANDS["queue:leave"].errors, []);
    assert.equal(COMMANDS["queue:leave"].rate, null);
    // fix-r25: the search runs 120 s (was 60 s); a resume is honoured for that + 10 s.
    assert.equal(QUEUE_SINCE_MAX_MS, 130_000);
  });

  it("queue:join accepts every preset × start × colour and refuses anything else", () => {
    for (const tc of ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"]) {
      for (const position of ["legend", "start"]) {
        for (const color of ["w", "b", "random"]) {
          assert.equal(parseCommand("queue:join", { tc, position, color }).success, true, `${tc} ${position} ${color}`);
        }
      }
    }
    const ok = { tc: "5+3", position: "legend", color: "random", since: T0 };
    assert.equal(QueueJoinCommand.safeParse(ok).success, true);
    for (const [key, bad] of [
      ["tc", "4+2"],
      ["tc", "5|3"],
      ["position", "opening"],
      ["color", "white"],
      ["since", -1],
      ["since", 1.5],
    ] as const) {
      assert.equal(QueueJoinCommand.safeParse({ ...ok, [key]: bad }).success, false, `${key}=${String(bad)}`);
    }
    assert.equal(parseCommand("queue:join", {}).success, false);
    // fix-r25: Online is always a random colour. The colour is optional and ignored by the server; an older client's
    // "w" / "b" is still accepted (above), and a wrong spelling is still refused.
    const noColour = parseCommand("queue:join", { tc: "5+3", position: "start" });
    assert.equal(noColour.success, true);
    assert.equal(noColour.success && noColour.data.color, undefined);
    // A client one release ahead may send fields this server does not know: stripped, not refused.
    const ahead = parseCommand("queue:join", { ...ok, mode: "arena" });
    assert.equal(ahead.success, true);
    assert.equal(ahead.success && "mode" in ahead.data, false);
  });

  it("queue:leave takes an empty object", () => {
    assert.equal(parseCommand("queue:leave", {}).success, true);
    assert.equal(parseCommand("queue:leave", null).success, false);
    assert.deepEqual(COMMANDS["queue:leave"].ack.safeParse({ ok: true }).success, true);
  });

  it("the join ack parses for both starts; a negative ack carries gameRef for already_in_game and retryAfterMs for a cooldown", () => {
    const ack = COMMANDS["queue:join"].ack;
    assert.equal(ack.safeParse(queueJoinOkFixture()).success, true);
    assert.equal(ack.safeParse(queueJoinOkFixture({ position: "start" })).success, true);
    assert.equal(ack.safeParse({ ...queueJoinOkFixture(), studySeconds: 15 }).success, false);
    assert.equal(ack.safeParse({ ...queueJoinOkFixture(), pool: "classical" }).success, false);
    assert.equal(ack.safeParse({ ...queueJoinOkFixture(), mergeAt: null }).success, true, "merging switched off (D20)");
    const inGame = { ok: false, code: "already_in_game", gameRef: QUEUE_GAME_REF };
    const parsed = ack.safeParse(inGame);
    assert.equal(parsed.success, true);
    assert.equal(AckError.parse(inGame).gameRef, QUEUE_GAME_REF);
    assert.equal(ack.safeParse({ ok: false, code: "rate_limited", retryAfterMs: 240_000 }).success, true);
    assert.equal(ack.safeParse({ ok: false, code: "already_queued" }).success, false, "api-design's already_queued is not used");
  });
});

describe("queue events", () => {
  it("route status, timeout and moved to the joining socket and matched to both user rooms, without seq", () => {
    assert.deepEqual(Object.keys(QUEUE_EVENTS), ["queue:status", "queue:matched", "queue:timeout", "queue:moved", "queue:held"]);
    assert.deepEqual([...QUEUE_EVENT_SPECS["queue:held"].to], ["sender"]);
    assert.deepEqual([...QUEUE_EVENT_SPECS["queue:status"].to], ["sender"]);
    assert.deepEqual([...QUEUE_EVENT_SPECS["queue:timeout"].to], ["sender"]);
    assert.deepEqual([...QUEUE_EVENT_SPECS["queue:moved"].to], ["sender"]);
    assert.deepEqual([...QUEUE_EVENT_SPECS["queue:matched"].to], ["user"]);
    for (const [name, spec] of Object.entries(QUEUE_EVENT_SPECS)) {
      assert.equal(spec.seq, false, name);
      assert.equal(spec.schema, QUEUE_EVENTS[name as keyof typeof QUEUE_EVENTS], name);
      assert.ok(name in SERVER_EVENTS, name);
    }
  });

  it("are never injectable over /internal/emit", () => {
    for (const name of Object.keys(QUEUE_EVENTS)) {
      assert.equal(name in EMIT_EVENTS, false, name);
      assert.deepEqual(emitEventFor(name, "dev"), { ok: false, reason: "unknown" }, name);
    }
  });

  it("the typical and worst fixtures parse", () => {
    for (const worst of [false, true]) {
      const fixtures = queueEventFixtures({ worst }) as Record<string, unknown>;
      for (const [name, schema] of Object.entries(QUEUE_EVENTS)) {
        const r = schema.safeParse(fixtures[name]);
        assert.equal(r.success, true, `${name} worst=${worst}: ${r.success ? "" : r.error.message}`);
      }
    }
  });

  it("queue:matched names the opponent, never another user's private data, and refuses a bad colour or preset", () => {
    const m = queueEventFixtures({ worst: true })["queue:matched"];
    assert.deepEqual(Object.keys(m.opponent).sort(), ["avatarUrl", "displayName", "initials", "provisional", "rating", "ref"]);
    assert.equal(QueueMatchedEvent.safeParse({ ...m, you: "white" }).success, false);
    assert.equal(QueueMatchedEvent.safeParse({ ...m, preset: "4+2" }).success, false);
    assert.equal(QueueMatchedEvent.safeParse({ ...m, opponent: { ...m.opponent, displayName: "x".repeat(41) } }).success, false);
  });

  it("queue:status is the widened window only", () => {
    const s = queueEventFixtures()["queue:status"];
    assert.equal(QUEUE_EVENTS["queue:status"].safeParse({ ...s, widened: false }).success, false);
    assert.equal(QUEUE_EVENTS["queue:status"].safeParse({ ...s, group: "classical" }).success, false);
  });

  it("fix-r25: the range may say `any` (unlimited), in queue:status and in the join ack; nothing else is allowed there", () => {
    const s = queueEventFixtures()["queue:status"];
    const any = { min: 684, max: 1_684, plusMinus: 500, any: true };
    const parsed = QUEUE_EVENTS["queue:status"].safeParse({ ...s, range: any });
    assert.equal(parsed.success && parsed.data.range.any, true);
    assert.equal(QUEUE_EVENTS["queue:status"].safeParse({ ...s, range: { ...any, any: false } }).success, false);
    assert.equal(QUEUE_EVENTS["queue:status"].safeParse(s).success, true, "a server that never sends `any` is still valid");
    assert.equal(COMMANDS["queue:join"].ack.safeParse({ ...queueJoinOkFixture(), range: any }).success, true);
    // The window stays inside the rating bounds (the server clamps it).
    assert.equal(QUEUE_EVENTS["queue:status"].safeParse({ ...s, range: { min: -100, max: 900, plusMinus: 500 } }).success, false);
  });

  it("pool keys: the bucket format, with or without the test-only e2eRun prefix; queueSub names the client subscription", () => {
    for (const key of ["blitz:std", "bullet:legend:morphy-vs-duke-karl", "e2e-run-7f3a9c1d2b4e6f80:rapid:std"]) {
      assert.equal(PoolKey.safeParse(key).success, true, key);
    }
    for (const key of ["", "blitz std", "blitz/std", "x".repeat(161)]) assert.equal(PoolKey.safeParse(key).success, false, key);
    assert.equal(queueSub("blitz:std"), "queue:blitz:std");
  });
});

describe("game protocol additions (additive; GameState.v stays 2)", () => {
  it("GameState: stakes and provisional are optional, so a P2 snapshot parses unchanged", () => {
    const p2 = gameStateFixture();
    assert.equal(GameState.safeParse(p2).success, true);
    assert.equal("stakes" in p2, false);
    const rated = { ...p2, rated: true, stakes: { win: 8, draw: -1, loss: -9 } };
    assert.equal(GameState.safeParse(rated).success, true);
    assert.equal(GameState.safeParse({ ...p2, stakes: null }).success, true, "casual games may say null");
    assert.equal(GameState.safeParse({ ...p2, stakes: { win: 8.5, draw: 0, loss: -8 } }).success, false);
    assert.equal(PlayerView.safeParse({ ...p2.players.w, provisional: true }).success, true);
    assert.equal(PlayerView.safeParse({ ...p2.players.w, provisional: "yes" }).success, false);
  });

  it("game:result: ratings is null (casual, RATINGS_APPLY off, P2 servers) or the pair of rating changes", () => {
    const casual = eventFixtures()["game:result"];
    assert.equal(GameResultEvent.safeParse(casual).success, true);
    const change = { pool: "blitz", before: 1_184, after: 1_192, delta: 8, provisional: false };
    const rated = { ...casual, ratings: { w: change, b: { ...change, before: 1_207, after: 1_199, delta: -8 } } };
    assert.equal(GameResultEvent.safeParse(rated).success, true);
    assert.equal(GameResultEvent.safeParse({ ...casual, ratings: { w: change } }).success, false, "both sides");
    assert.equal(RatingChange.safeParse({ ...change, pool: "classical" }).success, false, "rated pools only");
    assert.equal(RatingChange.safeParse({ ...change, delta: 7.5 }).success, false);
  });

  it("the no-show abort: AbortedBy gains no_show, game:ended gains abortReason", () => {
    assert.equal(AbortedBy.safeParse("no_show").success, true);
    for (const old of ["w", "b", "timeout", "stale"]) assert.equal(AbortedBy.safeParse(old).success, true, old);
    const ended = eventFixtures()["game:ended"];
    const noShow = { ...ended, winner: null, method: "aborted", abortedBy: "no_show", abortReason: "no_show" };
    assert.equal(GAME_EVENTS["game:ended"].safeParse(noShow).success, true);
    assert.equal(GAME_EVENTS["game:ended"].safeParse({ ...noShow, abortReason: "timeout" }).success, false);
    assert.equal(GAME_EVENTS["game:ended"].safeParse(ended).success, true, "a P2 game:ended without the field");
  });
});
