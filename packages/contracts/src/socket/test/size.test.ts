// Payload budgets (phase-02 plan §7.4.6, §9.4) with realistic fixtures: 25-character refs, real FENs, 3-digit plies,
// 20-character names, epoch-ms times and the longest seeded legend prefix (the Opera Game, 18 plies).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COMMANDS } from "../commands";
import { GAME_EVENTS } from "../events";
import {
  DEFAULT_EVENT_BUDGET,
  eventBudget,
  GAME_STATE_BUDGET,
  MOVE_ACK_BUDGET,
  MOVE_APPLIED_BUDGET,
} from "../limits";
import { GAME_EVENT_SPECS } from "../registry";
import { QUEUE_EVENTS } from "../queue";
import { queueEventFixtures, queueJoinOkFixture } from "../fixtures/queue";
import { QUEUE_JOIN_ACK_BUDGET } from "../limits";
import { QUEUE_EVENT_SPECS, SERVER_EVENTS } from "../registry";
import { CLOCKS, eventFixtures, gameStateFixture } from "./fixtures";
import {
  TOURNAMENT_LONG_SLUG,
  TOURNAMENT_T0,
  tournamentEventFixtures,
  tournamentWatchAckFixture,
} from "../fixtures/tournament";
import {
  ALL_TOURNAMENT_EVENTS,
  type AnyTournamentEventName,
  TOURNAMENT_EVENT_BUDGETS,
  TOURNAMENT_EVENT_PLAN_BUDGETS,
  TOURNAMENT_GAME_RESULT_BUDGET,
  TOURNAMENT_WATCH_ACK_BUDGET,
} from "../tournament";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

describe("payload budgets", () => {
  it(`GameState ≤ ${GAME_STATE_BUDGET} B at 80 plies from the initial position`, () => {
    const state = gameStateFixture();
    assert.equal(state.moves.split(" ").length, 80);
    const size = bytes(state);
    assert.ok(size <= GAME_STATE_BUDGET, `GameState is ${size} B`);
  });

  it(`GameState ≤ ${GAME_STATE_BUDGET} B with the longest legend prefix and 80 plies after it`, () => {
    const state = gameStateFixture({ start: "opera" });
    assert.equal(state.prefix.sans.split(" ").length, 18);
    const size = bytes(state);
    assert.ok(size <= GAME_STATE_BUDGET, `GameState is ${size} B`);
  });

  it(`GameState stays ≤ ${GAME_STATE_BUDGET} B as a spectator (no offers)`, () => {
    const state = { ...gameStateFixture({ start: "opera" }), you: { role: "spectator" as const } };
    assert.ok(bytes(state) <= GAME_STATE_BUDGET);
  });

  it(`move:applied ≤ ${MOVE_APPLIED_BUDGET} B with every optional flag set`, () => {
    const event = eventFixtures()["move:applied"];
    assert.ok(event.ply >= 100, "3-digit ply");
    const size = bytes(event);
    assert.ok(size <= MOVE_APPLIED_BUDGET, `move:applied is ${size} B`);
  });

  it(`MoveAck ≤ ${MOVE_ACK_BUDGET} B including the ack's ok: true and a 16-character clientMoveId`, () => {
    const ack = { ok: true, seq: 187, ply: 123, san: "exd8=Q+", clocks: CLOCKS, clientMoveId: "m7k2x9q4w1z8p3r5" };
    assert.equal(COMMANDS["game:move"].ack.safeParse(ack).success, true);
    const size = bytes(ack);
    assert.ok(size <= MOVE_ACK_BUDGET, `MoveAck is ${size} B`);
  });

  it(`every other event ≤ its budget (default ${DEFAULT_EVENT_BUDGET} B)`, () => {
    const fixtures = eventFixtures() as Record<string, unknown>;
    const report: string[] = [];
    for (const name of Object.keys(GAME_EVENTS)) {
      const size = bytes(fixtures[name]);
      const budget = eventBudget(name);
      assert.equal(GAME_EVENT_SPECS[name as keyof typeof GAME_EVENT_SPECS].budget, budget);
      if (size > budget) report.push(`${name}: ${size} B > ${budget} B`);
    }
    assert.deepEqual(report, []);
  });

  it("game:ended stays within its budget for an aborted game (abortedBy set)", () => {
    const event = { ...eventFixtures()["game:ended"], winner: null, method: "aborted" as const, abortedBy: "timeout" as const };
    assert.equal(GAME_EVENTS["game:ended"].safeParse(event).success, true);
    const size = bytes(event);
    assert.ok(size <= eventBudget("game:ended"), `aborted payload is ${size} B`);
  });

  it("only the events the plan's fields cannot fit get a budget above the default", () => {
    const above = Object.keys(GAME_EVENTS).filter((n) => eventBudget(n) > DEFAULT_EVENT_BUDGET).sort();
    assert.deepEqual(above, [
      "clock:sync", "game:ended", "game:error", "game:phase", "game:result", "game:snapshot", "move:applied", "rematch:started",
    ]);
  });
});

// P9 (phase-09 plan §7.3, §9.4): the two named exceptions (the `queue:join` ack and `queue:matched`), the rated
// `game:result`, and every other queue event within P2's default. Budgets are measured with the worst realistic
// fixtures (fixtures/queue.ts) and kept tight (≥ 90 % used), so a payload that grows fails here.
describe("P9 payload budgets", () => {
  it(`queue:join ack ≤ ${QUEUE_JOIN_ACK_BUDGET} B with the longest legend start (Opera Game name, FEN, P8 slug) and the e2e key prefix`, () => {
    const worst = queueJoinOkFixture({ e2eRun: "e2e-run-7f3a9c1d2b4e6f80" });
    assert.equal(COMMANDS["queue:join"].ack.safeParse(worst).success, true);
    const size = bytes(worst);
    assert.ok(size <= QUEUE_JOIN_ACK_BUDGET, `queue:join ack is ${size} B`);
    assert.ok(size >= QUEUE_JOIN_ACK_BUDGET * 0.9, `the ${QUEUE_JOIN_ACK_BUDGET} B ceiling is loose for ${size} B`);
    // The plan's 400 B holds for the standard start.
    const start = queueJoinOkFixture({ position: "start" });
    assert.equal(COMMANDS["queue:join"].ack.safeParse(start).success, true);
    assert.ok(bytes(start) <= 400, `standard-start ack is ${bytes(start)} B`);
  });

  it("queue:matched within its budget with a 40-character name and a Clerk avatar URL", () => {
    const worst = queueEventFixtures({ worst: true })["queue:matched"];
    assert.equal(worst.opponent.displayName.length, 40);
    assert.equal(QUEUE_EVENTS["queue:matched"].safeParse(worst).success, true);
    const size = bytes(worst);
    const budget = eventBudget("queue:matched");
    assert.equal(QUEUE_EVENT_SPECS["queue:matched"].budget, budget);
    assert.ok(size <= budget, `queue:matched is ${size} B > ${budget} B`);
    assert.ok(size >= budget * 0.9, `the ${budget} B ceiling is loose for ${size} B`);
    // Without an avatar the plan's 300 B holds.
    const typical = queueEventFixtures()["queue:matched"];
    assert.ok(bytes(typical) <= 300, `typical queue:matched is ${bytes(typical)} B`);
  });

  it(`every other queue event ≤ ${DEFAULT_EVENT_BUDGET} B (production keys, no e2e prefix)`, () => {
    const fixtures = queueEventFixtures() as Record<string, unknown>;
    for (const name of ["queue:status", "queue:timeout", "queue:moved", "queue:held"] as const) {
      assert.equal(eventBudget(name), DEFAULT_EVENT_BUDGET, name);
      assert.equal(QUEUE_EVENT_SPECS[name].budget, DEFAULT_EVENT_BUDGET, name);
      assert.ok(bytes(fixtures[name]) <= DEFAULT_EVENT_BUDGET, `${name} is ${bytes(fixtures[name])} B`);
    }
  });

  it("a rated game:result (both rating changes) fits its budget; a casual one is unchanged", () => {
    const rated = {
      ...eventFixtures()["game:result"],
      ratings: {
        w: { pool: "bullet" as const, before: 2_847, after: 2_803, delta: -44, provisional: true },
        b: { pool: "bullet" as const, before: 2_312, after: 2_356, delta: 44, provisional: true },
      },
      review: { status: "queued" as const, etaSec: 1_234 },
    };
    assert.equal(GAME_EVENTS["game:result"].safeParse(rated).success, true);
    const size = bytes(rated);
    assert.ok(size <= eventBudget("game:result"), `rated game:result is ${size} B`);
    assert.ok(size >= eventBudget("game:result") * 0.9, `the game:result ceiling is loose for ${size} B`);
  });

  it(`GameState with stakes and provisional flags stays ≤ ${GAME_STATE_BUDGET} B (Opera start, 80 plies)`, () => {
    const state = gameStateFixture({ start: "opera" });
    const rated = {
      ...state,
      mode: "ONLINE" as const,
      rated: true,
      header: { ...state.header, right: "Blitz 5+3 · rated" },
      players: { w: { ...state.players.w, provisional: true }, b: { ...state.players.b, provisional: false } },
      stakes: { win: 8, draw: -1, loss: -9 },
    };
    assert.equal(GAME_EVENTS["game:snapshot"].safeParse(rated).success, true);
    assert.ok(bytes(rated) <= GAME_STATE_BUDGET, `GameState is ${bytes(rated)} B`);
  });

  it("game:ended for a no-show abort stays within its budget", () => {
    const event = { ...eventFixtures()["game:ended"], winner: null, method: "aborted" as const, abortedBy: "no_show" as const, abortReason: "no_show" as const };
    assert.equal(GAME_EVENTS["game:ended"].safeParse(event).success, true);
    assert.ok(bytes(event) <= eventBudget("game:ended"), `${bytes(event)} B`);
  });

  it("only the two named queue exceptions and the rated game:result are new above-default budgets", () => {
    const above = Object.keys(SERVER_EVENTS)
      .filter((n) => !(n in GAME_EVENTS) && SERVER_EVENTS[n as keyof typeof SERVER_EVENTS].budget > DEFAULT_EVENT_BUDGET)
      .filter((n) => n.startsWith("queue:") || n.startsWith("challenge:") || n.startsWith("prefs:"));
    assert.deepEqual(above, ["queue:matched"]);
    assert.ok(QUEUE_JOIN_ACK_BUDGET > 400, "the ack is a named exception (a command ack, not an event)");
  });
});

// P12 (phase-12 plan §7.7, §9.4): every arena event within its measured ceiling with the worst realistic fixtures and
// ≥ 90 % used (fixtures/tournament.ts), the boards' typical payloads within the plan's numbers except the four named
// exceptions, the watch ack, a scored tournament game:result and a GameState with its tournament strip.
describe("P12 payload budgets", () => {
  it("every tournament event ≤ its ceiling with the worst fixtures, and the ceiling is tight", () => {
    const worst = tournamentEventFixtures({ worst: true }) as Record<string, unknown>;
    const report: string[] = [];
    for (const name of Object.keys(ALL_TOURNAMENT_EVENTS) as AnyTournamentEventName[]) {
      assert.equal(ALL_TOURNAMENT_EVENTS[name].safeParse(worst[name]).success, true, name);
      const size = bytes(worst[name]);
      const budget = TOURNAMENT_EVENT_BUDGETS[name];
      assert.equal((SERVER_EVENTS as Record<string, { budget: number }>)[name]?.budget, budget, `${name} registry budget`);
      if (size > budget) report.push(`${name}: ${size} B > ${budget} B`);
      if (size < budget * 0.9) report.push(`${name}: the ${budget} B ceiling is loose for ${size} B`);
    }
    assert.deepEqual(report, []);
  });

  it("the boards' typical payloads meet the plan's §7.7 budgets, except the four measured exceptions", () => {
    const typical = tournamentEventFixtures() as Record<string, unknown>;
    const over = (Object.keys(ALL_TOURNAMENT_EVENTS) as AnyTournamentEventName[])
      .filter((name) => bytes(typical[name]) > TOURNAMENT_EVENT_PLAN_BUDGETS[name])
      .sort();
    assert.deepEqual(over, ["tournament:game_started", "tournament:paired", "tournament:standings_delta", "tournament:top_board"]);
  });

  it(`tournament:watch ack ≤ ${TOURNAMENT_WATCH_ACK_BUDGET} B with two avatar URLs on the top board`, () => {
    const worst = tournamentWatchAckFixture({ worst: true });
    assert.equal(COMMANDS["tournament:watch"].ack.safeParse(worst).success, true);
    const size = bytes(worst);
    assert.ok(size <= TOURNAMENT_WATCH_ACK_BUDGET, `watch ack is ${size} B`);
    assert.ok(size >= TOURNAMENT_WATCH_ACK_BUDGET * 0.9, `the ${TOURNAMENT_WATCH_ACK_BUDGET} B ceiling is loose for ${size} B`);
    // Without a live top game the plan's 600 B holds.
    const idle = { ...tournamentWatchAckFixture(), topBoard: null };
    assert.ok(bytes(idle) <= 600, `idle watch ack is ${bytes(idle)} B`);
  });

  it(`a scored, rated tournament game:result ≤ ${TOURNAMENT_GAME_RESULT_BUDGET} B; every other game keeps P2's budget`, () => {
    const scored = {
      ...eventFixtures()["game:result"],
      ratings: {
        w: { pool: "blitz" as const, before: 2_847, after: 2_803, delta: -44, provisional: true },
        b: { pool: "blitz" as const, before: 2_312, after: 2_356, delta: 44, provisional: true },
      },
      tournament: {
        sides: { w: { points: 4, fire: true, rank: 112 }, b: { points: 0, fire: false, rank: 107 } },
        of: 256,
        endsAt: TOURNAMENT_T0 + 3_600_000,
        arenaClosed: false,
      },
      review: { status: "queued" as const, etaSec: 1_234 },
    };
    assert.equal(GAME_EVENTS["game:result"].safeParse(scored).success, true);
    const size = bytes(scored);
    assert.ok(size <= TOURNAMENT_GAME_RESULT_BUDGET, `tournament game:result is ${size} B`);
    assert.ok(size >= TOURNAMENT_GAME_RESULT_BUDGET * 0.9, `the ${TOURNAMENT_GAME_RESULT_BUDGET} B ceiling is loose for ${size} B`);
    assert.equal(eventBudget("game:result"), 288, "P2/P9's budget for every non-tournament game is unchanged");
  });

  it(`GameState with the tournament strip stays ≤ ${GAME_STATE_BUDGET} B (Opera start, 80 plies, rated)`, () => {
    const state = gameStateFixture({ start: "opera" });
    const arena = {
      ...state,
      mode: "TOURNAMENT" as const,
      rated: true,
      stakes: { win: 8, draw: -1, loss: -9 },
      tournament: {
        slug: TOURNAMENT_LONG_SLUG,
        name: "Spring Legends Weekend Arena for Club Members and Guests",
        endsAt: TOURNAMENT_T0 + 3_600_000,
        arenaClosed: false,
        place: 112,
        of: 256,
        points: 23,
        fire: true,
      },
    };
    assert.equal(GAME_EVENTS["game:snapshot"].safeParse(arena).success, true);
    assert.ok(bytes(arena) <= GAME_STATE_BUDGET, `GameState is ${bytes(arena)} B`);
  });
});
