// P12 socket contracts (phase-12 plan §7.6, §7.7, D12-6, D12-16): the four commands, the fourteen events and where
// they go, who may emit what over /internal/emit, the ack error codes, and the two additive game fields.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kidMayEmit } from "../../internal/auth";
import { isSocketErrorCode, SOCKET_ERROR_CODES } from "../codes";
import { AckError, COMMANDS, parseCommand } from "../commands";
import { GAME_EVENTS } from "../events";
import { tournamentEventFixtures, tournamentWatchAckFixture, TOURNAMENT_SLUG } from "../fixtures/tournament";
import { EMIT_EVENTS, emitEventFor, SERVER_EVENTS, TOURNAMENT_EVENT_SPECS } from "../registry";
import { ROOM } from "../rooms";
import { ALL_TOURNAMENT_EVENTS, TOURNAMENT_EMIT_EVENTS, TOURNAMENT_EVENTS } from "../tournament";
import { eventFixtures, gameStateFixture } from "./fixtures";

describe("P12 commands (§7.6)", () => {
  it("watch, unwatch, find_match and cancel_search take a slug only (identity is the token's sub)", () => {
    for (const name of ["tournament:watch", "tournament:unwatch", "tournament:find_match", "tournament:cancel_search"] as const) {
      assert.equal(parseCommand(name, { slug: TOURNAMENT_SLUG }).success, true, name);
      assert.equal(parseCommand(name, { slug: "Not A Slug" }).success, false, name);
      assert.equal(parseCommand(name, {}).success, false, name);
      // A user ref in the payload is stripped, never read.
      const parsed = parseCommand(name, { slug: TOURNAMENT_SLUG, userRef: "cm1a7s3c10003ls8dh2m7q5yt" });
      assert.equal(parsed.success, true);
      if (parsed.success) assert.deepEqual(parsed.data, { slug: TOURNAMENT_SLUG });
    }
  });

  it("the per-command windows and ack errors of the plan's table", () => {
    assert.deepEqual(COMMANDS["tournament:watch"].rate, { limit: 10, windowMs: 10_000 });
    assert.deepEqual(COMMANDS["tournament:find_match"].rate, { limit: 1, windowMs: 2_000 });
    assert.equal(COMMANDS["tournament:unwatch"].rate, null);
    assert.equal(COMMANDS["tournament:cancel_search"].rate, null);
    assert.deepEqual([...COMMANDS["tournament:find_match"].errors].sort(), [
      "already_in_game", "maintenance", "not_found", "not_member", "not_participant", "phase",
    ]);
    assert.deepEqual([...COMMANDS["tournament:watch"].errors], ["not_found"]);
    // D12-16: the newest search wins; `already_queued` does not exist.
    assert.equal(isSocketErrorCode("already_queued"), false);
    assert.equal(SOCKET_ERROR_CODES.at(-1), "not_participant", "appended after P10's watch_limit");
  });

  it("acks: the watch ok, the find_match since, and a not_member refusal carrying the 402 reason", () => {
    assert.equal(COMMANDS["tournament:watch"].ack.safeParse(tournamentWatchAckFixture()).success, true);
    assert.equal(COMMANDS["tournament:watch"].ack.safeParse({ ok: true, standingsVersion: 0, liveCount: 0, topBoard: null, me: null }).success, true);
    assert.equal(COMMANDS["tournament:find_match"].ack.safeParse({ ok: true, since: 1_793_563_200_000 }).success, true);
    const refused = AckError.parse({ ok: false, code: "not_member", reason: "trial_used" });
    assert.equal(refused.reason, "trial_used");
    assert.equal(COMMANDS["tournament:find_match"].ack.safeParse({ ok: false, code: "already_in_game", gameRef: "cm3p9q7m10005slzparena7kq" }).success, true);
  });
});

describe("P12 events (§7.7)", () => {
  it("fourteen events: twelve sent by the socket itself, two emitted by the web after a join or leave", () => {
    assert.equal(Object.keys(ALL_TOURNAMENT_EVENTS).length, 14);
    assert.deepEqual(Object.keys(TOURNAMENT_EVENT_SPECS).sort(), Object.keys(TOURNAMENT_EVENTS).sort());
    for (const name of Object.keys(TOURNAMENT_EMIT_EVENTS)) {
      assert.ok(name in EMIT_EVENTS, name);
      assert.equal(name in TOURNAMENT_EVENT_SPECS, false, `${name} is emitted over HTTP only`);
    }
    for (const name of Object.keys(TOURNAMENT_EVENTS)) {
      assert.equal(name in EMIT_EVENTS, false, `${name} can never be injected over /internal/emit`);
      assert.deepEqual(emitEventFor(name, "dev"), { ok: false, reason: "unknown" });
    }
    for (const name of Object.keys(ALL_TOURNAMENT_EVENTS)) assert.ok(name in SERVER_EVENTS, name);
  });

  it("routes: pairing and search to the players' user rooms, cancellation to both, the rest to the arena room", () => {
    const user = ["tournament:paired", "tournament:search_ended", "tournament:starting_soon"];
    for (const [name, spec] of Object.entries(TOURNAMENT_EVENT_SPECS)) {
      const expected = user.includes(name) ? ["user"] : name === "tournament:cancelled" ? ["tournament", "user"] : ["tournament"];
      assert.deepEqual([...spec.to], expected, name);
      assert.equal(spec.seq, false, name);
    }
    assert.deepEqual([...EMIT_EVENTS["tournament:player_joined"].to], ["tournament"]);
    assert.deepEqual([...EMIT_EVENTS["tournament:player_left"].to], ["tournament"]);
    assert.equal(ROOM.tournament(TOURNAMENT_SLUG), `tournament:${TOURNAMENT_SLUG}`);
  });

  it("only the web may emit the arena events (CA AP-44)", () => {
    assert.equal(kidMayEmit("web", "tournament:player_joined"), true);
    assert.equal(kidMayEmit("web", "tournament:player_left"), true);
    for (const kid of ["wk", "ops", "ws", "evil"]) assert.equal(kidMayEmit(kid, "tournament:player_joined"), false, kid);
  });

  it("every payload carries slug and at; the fixtures parse; extra fields are ignored (not strict)", () => {
    for (const opts of [{}, { worst: true }]) {
      const fx = tournamentEventFixtures(opts) as Record<string, Record<string, unknown>>;
      for (const [name, schema] of Object.entries(ALL_TOURNAMENT_EVENTS)) {
        const payload = fx[name]!;
        assert.equal(typeof payload.slug, "string", name);
        assert.equal(typeof payload.at, "number", name);
        assert.equal(schema.safeParse(payload).success, true, name);
        assert.equal(schema.safeParse({ ...payload, newerField: 1 }).success, true, `${name} must accept unknown fields`);
        const { at: _at, ...noAt } = payload;
        assert.equal(schema.safeParse(noAt).success, false, `${name} requires at`);
      }
    }
  });

  it("the cancel reason is a code, never the admin's free text", () => {
    const schema = ALL_TOURNAMENT_EVENTS["tournament:cancelled"];
    assert.equal(schema.safeParse({ slug: TOURNAMENT_SLUG, reason: "admin", at: 1 }).success, true);
    assert.equal(schema.safeParse({ slug: TOURNAMENT_SLUG, reason: "Venue double-booked, sorry", at: 1 }).success, false);
  });

  it("a standings delta carries one or two rows with the mirror's ranks", () => {
    const delta = tournamentEventFixtures()["tournament:standings_delta"];
    const schema = ALL_TOURNAMENT_EVENTS["tournament:standings_delta"];
    assert.equal(schema.safeParse({ ...delta, rows: [] }).success, false);
    assert.equal(schema.safeParse({ ...delta, rows: [...delta.rows, delta.rows[0]] }).success, false);
    assert.equal(schema.safeParse({ ...delta, version: 0 }).success, false, "versions start at 1");
  });
});

describe("P12 additive game fields (§5.5, §7.7)", () => {
  it("GameState.tournament is optional and nullable: a P2 snapshot still parses", () => {
    const state = gameStateFixture();
    assert.equal(GAME_EVENTS["game:snapshot"].safeParse(state).success, true);
    assert.equal(GAME_EVENTS["game:snapshot"].safeParse({ ...state, tournament: null }).success, true);
    assert.equal(
      GAME_EVENTS["game:snapshot"].safeParse({
        ...state,
        mode: "TOURNAMENT",
        tournament: { slug: TOURNAMENT_SLUG, name: "Sunday Fischer Cup", endsAt: 1, arenaClosed: true, place: null, of: 2, points: null, fire: false },
      }).success,
      true,
    );
  });

  it("game:result.tournament is the scored block or null", () => {
    const result = eventFixtures()["game:result"];
    assert.equal(GAME_EVENTS["game:result"].safeParse({ ...result, tournament: null }).success, true);
    const block = { sides: { w: { points: 2, fire: false, rank: 3 }, b: { points: 0, fire: false, rank: 9 } }, of: 12, endsAt: 1, arenaClosed: false };
    assert.equal(GAME_EVENTS["game:result"].safeParse({ ...result, tournament: block }).success, true);
    assert.equal(GAME_EVENTS["game:result"].safeParse({ ...result, tournament: { ...block, sides: { w: block.sides.w } } }).success, false);
  });
});
