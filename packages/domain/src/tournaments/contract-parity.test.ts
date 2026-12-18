// The pure rules agree with the M12 JSON registry (P12-A, `@repo/db/json` ScoringV1) and the contracts' plain
// constants (P12-B, `@repo/contracts/http/tournaments.plain`), so the zod enums, the DB documents and these unions
// cannot drift apart. Test-only imports: the modules themselves import neither package.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SCORING as DB_DEFAULT_SCORING, ScoringV1 } from "@repo/db/json";
import * as plain from "@repo/contracts/http/tournaments.plain";
import { CROCKFORD, INVITE_CODE_LENGTH, INVITE_CODE_RE, inviterTag, newInviteCode } from "./invite";
import {
  DEFAULT_MAX_PLAYERS,
  DESCRIPTION_MAX,
  DURATION_MINUTES,
  HARD_MAX_PLAYERS,
  LATE_JOIN_CLOSES_BEFORE_END_MS,
  LOBBY_OPENS_BEFORE_MS,
  MIN_PLAYERS,
  NAME_MAX,
  POSITIONS_MAX,
  STARTING_SOON_MS,
  START_MAX_LEAD_MS,
  START_MIN_LEAD_MS,
  TOURNAMENT_CLOCK_KEYS,
  clockSpecOf,
  TOURNAMENT_CLOCKS,
} from "./limits";
import { ADMIN_PHASES, JOIN_STATES, LIST_TABS, TOURNAMENT_PHASES } from "./phase";
import { DEFAULT_SCORING, type Outcome, type ScoringRules } from "./scoring";

// Compile-time: ScoringRules and ScoringV1 are assignable both ways.
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const scoringEqual: Equal<ScoringRules, ScoringV1> = true;
const outcomeEqual: Equal<Outcome, (typeof plain.TOURNAMENT_GAME_RESULTS)[number]> = true;

describe("parity with the M12 JSON registry", () => {
  it("ScoringRules ≡ ScoringV1 and the defaults are the same document", () => {
    assert.ok(scoringEqual && outcomeEqual);
    assert.deepEqual({ ...DEFAULT_SCORING }, { ...DB_DEFAULT_SCORING });
    assert.deepEqual(ScoringV1.parse({ ...DEFAULT_SCORING }), { ...DEFAULT_SCORING });
    assert.equal(plain.TOURNAMENT_SCORING.win, DEFAULT_SCORING.win);
    assert.equal(plain.TOURNAMENT_SCORING.draw, DEFAULT_SCORING.draw);
    assert.equal(plain.TOURNAMENT_SCORING.fire, DEFAULT_SCORING.fire);
  });
});

describe("parity with the contracts' plain constants", () => {
  it("phase, admin phase, join state and list tab unions", () => {
    assert.deepEqual([...TOURNAMENT_PHASES], [...plain.TOURNAMENT_PHASES]);
    assert.deepEqual([...ADMIN_PHASES], [...plain.ADMIN_TOURNAMENT_PHASES]);
    assert.deepEqual([...JOIN_STATES], [...plain.TOURNAMENT_JOIN_STATES]);
    assert.deepEqual([...LIST_TABS], [...plain.TOURNAMENT_LIST_TABS]);
  });

  it("clocks, durations, pools and limits", () => {
    assert.deepEqual(TOURNAMENT_CLOCK_KEYS, [...plain.TOURNAMENT_CLOCKS]);
    assert.deepEqual([...DURATION_MINUTES], [...plain.TOURNAMENT_DURATIONS]);
    for (const k of TOURNAMENT_CLOCK_KEYS) assert.ok(plain.TOURNAMENT_POOLS.includes(clockSpecOf(TOURNAMENT_CLOCKS[k]).pool));
    assert.equal(DEFAULT_MAX_PLAYERS, plain.TOURNAMENT_MAX_PLAYERS_DEFAULT);
    assert.equal(HARD_MAX_PLAYERS, plain.TOURNAMENT_MAX_PLAYERS_CEILING);
    assert.equal(MIN_PLAYERS, plain.TOURNAMENT_MIN_PLAYERS);
    assert.equal(POSITIONS_MAX, plain.TOURNAMENT_POSITIONS_MAX);
    assert.equal(NAME_MAX, plain.TOURNAMENT_NAME_MAX);
    assert.equal(DESCRIPTION_MAX, plain.TOURNAMENT_DESCRIPTION_MAX);
    assert.equal(START_MIN_LEAD_MS, plain.TOURNAMENT_START_MIN_LEAD_MS);
    assert.equal(START_MAX_LEAD_MS, plain.TOURNAMENT_START_MAX_LEAD_MS);
    assert.equal(LOBBY_OPENS_BEFORE_MS, plain.TOURNAMENT_LOBBY_LEAD_MS);
    assert.equal(LATE_JOIN_CLOSES_BEFORE_END_MS, plain.TOURNAMENT_LATE_JOIN_CLOSE_MS);
    assert.equal(STARTING_SOON_MS, plain.TOURNAMENT_STARTING_SOON_MS);
  });

  it("invite code alphabet, length and pattern; tags fit the contract's limit", () => {
    assert.equal(CROCKFORD, plain.INVITE_CODE_ALPHABET);
    assert.equal(INVITE_CODE_LENGTH, plain.INVITE_CODE_LENGTH);
    assert.equal(INVITE_CODE_RE.source, plain.INVITE_CODE_RE.source);
    assert.match(newInviteCode(), plain.INVITE_CODE_RE);
    assert.ok(inviterTag(1n, Number.MAX_SAFE_INTEGER, "k".repeat(32)).length <= plain.INVITER_TAG_MAX);
  });
});
