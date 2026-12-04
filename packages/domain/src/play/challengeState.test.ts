// The challenge lifecycle rules (phase-09 plan §4.4, §4.5, §8.4, §8.9, §12.1 `challengeState.test.ts`): (row, viewer)
// → accept page state for every combination of §4.5 (including the accepter's replay and a lapsed creator), the share
// page state, the public status derivation, colours, and the pure parts of the use cases (the refusal map after an
// accept that matched nothing, the daily-cap Retry-After, unique-violation detection, the DTO parts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHALLENGE_PUBLIC_STATUSES, ChallengeTc, PositionPreview } from "@repo/contracts/http/challenges";
import { CONFLICT_REASONS, GONE_REASONS, RATE_LIMIT_REASONS } from "@repo/contracts/http/codes";
import { TC_PRESET_KEYS, presetSeconds } from "@repo/game-core/rules/timeClass";
import { refusalOf } from "./acceptChallenge";
import {
  ACCEPT_PAGE_STATES,
  CHALLENGE_STATUSES,
  acceptPageState,
  creatorSide,
  inviteeColorText,
  publicStatusOf,
  sharePageStateOf,
  startToWire,
  type AcceptViewer,
} from "./challengeState";
import { dailyCapError, isUniqueViolation } from "./createChallenge";
import { ChallengeError } from "./errors";
import { challengeTcOf, displayNameOf, initialsOf, sharedPreview } from "./getChallengePublic";

const CREATOR = "101";
const ACCEPTER = "202";
const OTHER = "303";
const member = (id: string): AcceptViewer => ({ id, member: true });
const lapsed = (id: string): AcceptViewer => ({ id, member: false });
const row = (publicStatus: (typeof CHALLENGE_PUBLIC_STATUSES)[number], acceptedById: string | null = null, gameRef: string | null = null) => ({
  publicStatus,
  creatorId: CREATOR,
  acceptedById,
  gameRef,
});
const GAME = "cm3gameref00000000000000a";

describe("publicStatusOf", () => {
  it("derives expired from the clock and unavailable from a lapsed creator; closed rows keep their status", () => {
    assert.equal(publicStatusOf({ status: "OPEN", expired: false, creatorPlays: true }), "open");
    assert.equal(publicStatusOf({ status: "OPEN", expired: true, creatorPlays: true }), "expired");
    assert.equal(publicStatusOf({ status: "OPEN", expired: true, creatorPlays: false }), "expired", "expiry first: no reason leaks");
    assert.equal(publicStatusOf({ status: "OPEN", expired: false, creatorPlays: false }), "unavailable");
    assert.equal(publicStatusOf({ status: "ACCEPTED", expired: true, creatorPlays: false }), "accepted");
    assert.equal(publicStatusOf({ status: "EXPIRED", expired: true, creatorPlays: true }), "expired");
    assert.equal(publicStatusOf({ status: "CANCELLED", expired: false, creatorPlays: true }), "cancelled");
    assert.equal(publicStatusOf({ status: "DECLINED", expired: false, creatorPlays: true }), "declined");
    for (const status of CHALLENGE_STATUSES) {
      for (const expired of [true, false]) {
        for (const creatorPlays of [true, false]) {
          assert.ok((CHALLENGE_PUBLIC_STATUSES as readonly string[]).includes(publicStatusOf({ status, expired, creatorPlays })));
        }
      }
    }
  });
});

describe("acceptPageState (§4.5 × §11.1)", () => {
  it("an open link: member → default, never-subscribed or lapsed → paywalled, signed out → logged_out, creator → own_link", () => {
    assert.deepEqual(acceptPageState(row("open"), member(ACCEPTER)), { kind: "state", state: "default" });
    assert.deepEqual(acceptPageState(row("open"), lapsed(ACCEPTER)), { kind: "state", state: "paywalled" });
    assert.deepEqual(acceptPageState(row("open"), null), { kind: "state", state: "logged_out" });
    assert.deepEqual(acceptPageState(row("open"), member(CREATOR)), { kind: "state", state: "own_link" });
    assert.deepEqual(acceptPageState(row("open"), lapsed(CREATOR)), { kind: "state", state: "own_link" });
  });

  it("an accepted link: the two players go to the game (the accepter's replay too); anyone else sees already_started", () => {
    const accepted = row("accepted", ACCEPTER, GAME);
    assert.deepEqual(acceptPageState(accepted, member(ACCEPTER)), { kind: "game", gameRef: GAME });
    assert.deepEqual(acceptPageState(accepted, lapsed(ACCEPTER)), { kind: "game", gameRef: GAME }, "a player whose trial ended still opens the game");
    assert.deepEqual(acceptPageState(accepted, member(CREATOR)), { kind: "game", gameRef: GAME });
    assert.deepEqual(acceptPageState(accepted, member(OTHER)), { kind: "state", state: "already_started" });
    assert.deepEqual(acceptPageState(accepted, lapsed(OTHER)), { kind: "state", state: "already_started" });
    assert.deepEqual(acceptPageState(accepted, null), { kind: "state", state: "already_started" }, "guests: Sign In instead of Watch");
  });

  it("closed, expired, unknown and lapsed-creator links are unavailable for everyone but the creator", () => {
    for (const s of ["expired", "cancelled", "declined", "unavailable"] as const) {
      for (const v of [member(ACCEPTER), lapsed(ACCEPTER), null]) {
        assert.deepEqual(acceptPageState(row(s), v), { kind: "state", state: "unavailable" }, `${s} for ${v?.id ?? "guest"}`);
      }
    }
    // fix-r3: a lapsed creator's open link is still theirs; a dead link is dead for its creator too (no "Share This Link").
    assert.deepEqual(acceptPageState(row("unavailable"), member(CREATOR)), { kind: "state", state: "own_link" });
    for (const s of ["expired", "cancelled", "declined"] as const) {
      assert.deepEqual(acceptPageState(row(s), member(CREATOR)), { kind: "state", state: "unavailable" }, `${s} for its creator`);
    }
    assert.deepEqual(acceptPageState(null, member(ACCEPTER)), { kind: "state", state: "unavailable" });
    assert.deepEqual(acceptPageState(null, null), { kind: "state", state: "unavailable" });
  });

  it("every decided state is one of the board's enum", () => {
    for (const s of CHALLENGE_PUBLIC_STATUSES) {
      for (const v of [member(ACCEPTER), lapsed(ACCEPTER), member(CREATOR), null]) {
        const d = acceptPageState(row(s, s === "accepted" ? OTHER : null, s === "accepted" ? GAME : null), v);
        if (d.kind === "state") assert.ok((ACCEPT_PAGE_STATES as readonly string[]).includes(d.state));
      }
    }
  });
});

describe("sharePageStateOf (§4.4)", () => {
  it("maps the public status to the creator's page", () => {
    assert.equal(sharePageStateOf("open"), "waiting");
    assert.equal(sharePageStateOf("unavailable"), "waiting");
    assert.equal(sharePageStateOf("accepted"), "joined");
    assert.equal(sharePageStateOf("expired"), "expired");
    assert.equal(sharePageStateOf("cancelled"), "cancelled");
    assert.equal(sharePageStateOf("declined"), "cancelled");
  });
});

describe("colours (§8.4)", () => {
  it("white and black are honoured; random follows the coin", () => {
    assert.equal(creatorSide("white", 1), "w");
    assert.equal(creatorSide("black", 0), "b");
    assert.equal(creatorSide("random", 0), "w");
    assert.equal(creatorSide("random", 1), "b");
    assert.equal(inviteeColorText("white"), "You play Black");
    assert.equal(inviteeColorText("black"), "You play White");
    assert.equal(inviteeColorText("random"), "Random, decided when you accept");
    assert.equal(startToWire("LEGEND"), "legend");
    assert.equal(startToWire("SHARED"), "shared");
    assert.equal(startToWire("START"), "start");
  });
});

describe("refusalOf (accept matched nothing)", () => {
  const base = {
    status: "OPEN" as const,
    expired: false,
    creatorId: 101n,
    acceptedById: null as bigint | null,
    startFrom: "START",
    createdAt: new Date("2026-11-18T09:00:00Z"),
    dbNow: new Date("2026-11-18T09:05:00Z"),
    creatorRef: "cm3creator000000000000000",
    initialSeconds: 300,
    incrementSeconds: 3,
    gameRef: null as string | null,
    whitePlayerId: null as bigint | null,
    gameRated: null as boolean | null,
  };
  const reasonOf = (out: unknown) => (out instanceof ChallengeError ? [out.code, out.details?.reason ?? null, out.details?.gameRef ?? null] : out);

  it("maps every case to a registered reason, and the accepter's repeat to the stored game", () => {
    assert.deepEqual(reasonOf(refusalOf(undefined, 202n)), ["not_found", null, null]);
    assert.deepEqual(reasonOf(refusalOf(base, 101n)), ["conflict", "own_link", null]);
    assert.deepEqual(reasonOf(refusalOf({ ...base, status: "ACCEPTED", acceptedById: 303n, gameRef: GAME }, 202n)), ["conflict", "already_started", GAME]);
    assert.deepEqual(reasonOf(refusalOf({ ...base, status: "CANCELLED" }, 202n)), ["gone", "cancelled", null]);
    assert.deepEqual(reasonOf(refusalOf({ ...base, status: "DECLINED" }, 202n)), ["gone", "declined", null]);
    assert.deepEqual(reasonOf(refusalOf({ ...base, status: "EXPIRED" }, 202n)), ["gone", "expired", null]);
    assert.deepEqual(reasonOf(refusalOf({ ...base, expired: true }, 202n)), ["gone", "expired", null]);
    const replay = refusalOf({ ...base, status: "ACCEPTED", acceptedById: 202n, gameRef: GAME, whitePlayerId: 101n, gameRated: true }, 202n);
    assert.ok(!(replay instanceof ChallengeError));
    assert.equal(replay.gameRef, GAME);
    assert.equal(replay.you, "b");
    assert.equal(replay.rated, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.msSinceCreated, 300_000);
    assert.equal(replay.pool, "BLITZ");
    for (const out of [refusalOf(base, 101n), refusalOf({ ...base, status: "ACCEPTED", acceptedById: 9n, gameRef: GAME }, 202n)]) {
      assert.ok(out instanceof ChallengeError && (CONFLICT_REASONS as readonly string[]).includes(String(out.details?.reason)));
    }
    for (const s of ["CANCELLED", "DECLINED", "EXPIRED"] as const) {
      const out = refusalOf({ ...base, status: s }, 202n);
      assert.ok(out instanceof ChallengeError && (GONE_REASONS as readonly string[]).includes(String(out.details?.reason)));
    }
  });
});

describe("create helpers", () => {
  it("the daily cap is 429 window day with a registered reason; Retry-After is when the oldest link leaves the 24 h window", () => {
    const err = dailyCapError({ oldest: new Date("2026-11-18T08:00:00Z"), dbNow: new Date("2026-11-19T07:00:00Z") });
    assert.equal(err.code, "rate_limited");
    assert.deepEqual(err.details, { window: "day", reason: "challenge_daily_limit" });
    assert.ok((RATE_LIMIT_REASONS as readonly string[]).includes("challenge_daily_limit"));
    assert.equal(err.retryAfterSec, 3600);
    assert.equal(dailyCapError({ oldest: new Date("2026-11-18T08:00:00Z"), dbNow: new Date("2026-11-19T07:59:59.500Z") }).retryAfterSec, 1);
  });

  it("recognises a unique violation however Prisma reports it", () => {
    assert.equal(isUniqueViolation({ code: "P2010", meta: { code: "23505" } }), true);
    assert.equal(isUniqueViolation({ code: "P2002" }), true);
    assert.equal(isUniqueViolation(new Error('Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint "challenges_code_key"`')), true);
    assert.equal(isUniqueViolation(new Error("Code: `40001`")), false);
    assert.equal(isUniqueViolation(null), false);
  });
});

describe("DTO parts", () => {
  it("the nine presets give a contract-valid tc with the long label and the pool", () => {
    for (const p of TC_PRESET_KEYS) {
      const s = presetSeconds(p);
      const tc = challengeTcOf(s.initialSeconds, s.incrementSeconds);
      ChallengeTc.parse(tc);
      assert.equal(tc.preset, p);
    }
    assert.deepEqual(challengeTcOf(300, 3), { preset: "5+3", initialSeconds: 300, incrementSeconds: 3, label: "5+3", long: "5 min + 3 s per move", group: "blitz" });
    assert.equal(challengeTcOf(1800, 0).group, "rapid", "30+0 is stored CLASSICAL and rated in Rapid");
    assert.equal(challengeTcOf(60, 0).long, "1 min per side");
    assert.throws(() => challengeTcOf(420, 5), /not a hub preset/);
  });

  it("names, initials and the shared-position card never expose an email or an empty name", () => {
    assert.equal(initialsOf("Martin Kowalski"), "MK");
    assert.equal(initialsOf("knightowl_88"), "KN");
    assert.equal(initialsOf("martin_k"), "MK");
    assert.equal(displayNameOf("someone@example.com"), "A Replay Chess player");
    assert.equal(displayNameOf("   "), "A Replay Chess player");
    assert.equal(displayNameOf("x".repeat(60)).length, 40);
    const p = sharedPreview("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 3 3", "Find what I missed", null);
    PositionPreview.parse(p);
    assert.deepEqual([p.slug, p.name, p.sideToMove, p.afterLabel], [null, "Find what I missed", "b", null]);
    assert.equal(sharedPreview("8/8/8/8/8/8/8/K6k w - - 0 1", null, null).name, "Shared position");
  });
});
