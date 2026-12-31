// Pure parts of the C2 tournament modules (phase-12 plan §12.1 join, lifecycle, reminders, standings, pairing rows):
// the join refusal order, the reminder rules and copy, the frozen-standings document, the LIKE escape, the rated start
// of a position and the LiveGameRecord wire form. The database paths are proven on Postgres in
// WEB/test/api/{tournaments.contract,internal-tournaments,admin-tournaments,tournament-join-race}.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveGameRecordWire, TOURNAMENT_INTERNAL_V } from "@repo/contracts/internal/tournaments";
import { StandingRow, ADMIN_TOURNAMENT_PHASES, TOURNAMENT_JOIN_STATES, TOURNAMENT_PHASES, TOURNAMENT_LIST_TABS } from "@repo/contracts/http/tournaments";
import { FinalStandingsV1 } from "@repo/db/json";
import type { LiveGameRecord } from "@repo/db/live";
import { INITIAL_FEN } from "@repo/game-core/constants";
import { refusalOf } from "./join";
import { ratedStartOf, toLiveGameWire } from "./pairing";
import { ADMIN_PHASES, JOIN_STATES, LIST_TABS, TOURNAMENT_PHASES as DOM_PHASES } from "./phase";
import { reminderCopy, reminderDedupeKey, reminderRunAt, wantsReminder } from "./reminders";
import { escapeLike, finalStandingsDoc, frozenStandingRow } from "./standings";
import { maxGameSec } from "./limits";
import { overdueActiveSql, staleLobbySql } from "./lifecycle";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
// Compile-time: DOM's string unions equal the contract's (C1 asks C2 to hold this check).
const phasesEqual: Equal<(typeof DOM_PHASES)[number], (typeof TOURNAMENT_PHASES)[number]> = true;
const adminEqual: Equal<(typeof ADMIN_PHASES)[number], (typeof ADMIN_TOURNAMENT_PHASES)[number]> = true;
const joinEqual: Equal<(typeof JOIN_STATES)[number], (typeof TOURNAMENT_JOIN_STATES)[number]> = true;
const tabsEqual: Equal<(typeof LIST_TABS)[number], (typeof TOURNAMENT_LIST_TABS)[number]> = true;

describe("contract parity (compile time and runtime)", () => {
  it("phases, admin phases, join states and tabs are the contract's", () => {
    assert.ok(phasesEqual && adminEqual && joinEqual && tabsEqual);
    assert.deepEqual([...DOM_PHASES], [...TOURNAMENT_PHASES]);
    assert.deepEqual([...ADMIN_PHASES], [...ADMIN_TOURNAMENT_PHASES]);
  });
});

describe("join refusal (the read after a conditional UPDATE that matched nothing)", () => {
  const base = { status: "LOBBY", visibility: "PUBLIC", codeOk: false, cap: 32, players: 10, joined: false };
  it("unknown and cancelled → 404; already in → already (whatever the state)", () => {
    assert.deepEqual(refusalOf(undefined), { kind: "refused", refusal: { code: "not_found" } });
    assert.deepEqual(refusalOf({ ...base, status: "CANCELLED" }), { kind: "refused", refusal: { code: "not_found" } });
    assert.deepEqual(refusalOf({ ...base, status: "COMPLETED", joined: true }), { kind: "already" });
  });
  it("invite-only without the code → 403 before full or closed", () => {
    assert.deepEqual(refusalOf({ ...base, visibility: "INVITE", players: 32 }), {
      kind: "refused",
      refusal: { code: "forbidden", reason: "invite_required" },
    });
  });
  it("full → tournament_full; finished or past late entry → registration_closed", () => {
    assert.deepEqual(refusalOf({ ...base, players: 32 }), {
      kind: "refused",
      refusal: { code: "conflict", reason: "tournament_full" },
    });
    assert.deepEqual(refusalOf({ ...base, status: "ACTIVE" }), { kind: "refused", refusal: { code: "conflict", reason: "registration_closed" } });
    assert.deepEqual(refusalOf({ ...base, status: "COMPLETED", players: 40 }), {
      kind: "refused",
      refusal: { code: "conflict", reason: "registration_closed" },
    });
  });
});

describe("reminders", () => {
  const start = new Date("2026-12-10T19:00:00Z");
  it("runAt = start − 5 min, never before now; a reminder only while the start is more than a minute away", () => {
    assert.equal(reminderRunAt(start, new Date("2026-12-10T12:00:00Z")).toISOString(), "2026-12-10T18:55:00.000Z");
    assert.equal(reminderRunAt(start, new Date("2026-12-10T18:58:00Z")).toISOString(), "2026-12-10T18:58:00.000Z");
    assert.equal(wantsReminder(start, new Date("2026-12-10T18:58:30Z")), true);
    assert.equal(wantsReminder(start, new Date("2026-12-10T18:59:30Z")), false);
  });
  it("dedupe key and copy (sentence case, no exclamation mark, the lobby URL)", () => {
    assert.equal(reminderDedupeKey("ct1", "cu1"), "tstart:ct1:cu1");
    const c = reminderCopy({ slug: "sunday-cup-7q2", name: "Sunday Cup", startsAt: start });
    assert.equal(c.title, "Sunday Cup starts in 5 minutes");
    assert.equal(c.url, "/t/sunday-cup-7q2");
    assert.ok(!/!/.test(c.title + c.body));
  });
});

describe("standings documents", () => {
  const src = (rank: number, score: number, ref: string | null) => ({
    rank,
    games: 4,
    score,
    w: 2,
    d: 0,
    l: 2,
    streak: 1,
    fire: false,
    person: { ref, username: ref ? "vera_b" : null, udn: null, name: ref ? "Vera" : null, snap: ref ? "Vera" : null, avatar: null, picture: null, rating: 1500 },
  });
  it("FinalStandingsV1 from rank-ordered rows, a deleted player kept by snapshot, frozen rows parse as StandingRow", () => {
    const doc = finalStandingsDoc([src(1, 8, "cuser0000000000000000000001"), src(2, 6, null)], new Date("2026-12-10T20:05:00Z"));
    FinalStandingsV1.parse(doc);
    assert.equal(doc.rows[1]!.displayName, "Deleted player");
    const rows = doc.rows.map(frozenStandingRow).map((r) => StandingRow.parse(r));
    assert.deepEqual(rows.map((r) => [r.rank, r.score, r.prevRank]), [[1, 8, null], [2, 6, null]]);
  });
  it("escapes LIKE wildcards", () => {
    assert.equal(escapeLike("50%_x\\"), "50\\%\\_x\\\\");
  });
});

describe("pairing rows", () => {
  it("the standard start is rated-eligible; an arena position outside the LEGEND_POOL is casual", () => {
    assert.deepEqual(ratedStartOf(INITIAL_FEN), { kind: "standard" });
    assert.deepEqual(ratedStartOf("r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 0 17"), { kind: "position" });
  });
  it("LiveGameRecord → LiveGameRecordWire (bigints as strings, dates as ISO) parses", () => {
    const rec: LiveGameRecord = {
      id: 9_007_199_254_740_993n,
      ref: "cgame0000000000000000000001",
      status: "IN_PROGRESS",
      mode: "TOURNAMENT",
      rated: false,
      timeClass: "BLITZ",
      startingFen: INITIAL_FEN,
      startPly: 0,
      studySeconds: 30,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      moves: "",
      moveClocksMs: [],
      plyCount: 0,
      fen: INITIAL_FEN,
      whiteTimeMs: 300_000,
      blackTimeMs: 300_000,
      clockRunning: null,
      phase: "WAITING",
      phaseEndsAt: null,
      lastMoveAt: new Date("2026-12-10T19:00:00Z"),
      startedAt: new Date("2026-12-10T19:00:00Z"),
      completedAt: null,
      createdAt: new Date("2026-12-10T19:00:00Z"),
      expiresAt: new Date("2026-12-11T19:00:00Z"),
      endMethod: null,
      outcome: null,
      botElo: null,
      creatorId: 1n,
      opponentId: 2n,
      rematchOfId: null,
      rematchOfRef: null,
      chessPositionId: 5n,
      openingId: null,
      tournament: { id: 7n, ref: "ctour00000000000000000000001", name: "Sunday Cup" },
      meta: null,
      white: { userId: 1n, ref: "cuser0000000000000000000001", name: "Vera", rating: 1500, title: null, avatarUrl: null },
      black: { userId: 2n, ref: "cuser0000000000000000000002", name: "Bob", rating: 1490, title: null, avatarUrl: null },
      whiteName: "Vera",
      blackName: "Bob",
      whiteRating: 1500,
      blackRating: 1490,
      ratings: null,
    };
    const wire = LiveGameRecordWire.parse(toLiveGameWire(rec));
    assert.equal(wire.id, "9007199254740993");
    assert.equal(wire.tournament!.id, "7");
    assert.equal(wire.createdAt, "2026-12-10T19:00:00.000Z");
    assert.equal(TOURNAMENT_INTERNAL_V, 1);
  });
});

describe("backstop selections", () => {
  it("the overdue window uses the domain maxGameSec formula (base + 2 × (initial + 60 × increment) + 10 min)", () => {
    const sql = overdueActiveSql(new Date("2026-12-10T21:00:00Z"));
    assert.ok(sql.values.includes(maxGameSec({ initialSeconds: 0, incrementSeconds: 0 })));
    assert.ok(sql.values.includes(600));
    assert.match(sql.text, /slug IS NOT NULL AND status = 'ACTIVE'/);
    assert.match(staleLobbySql(new Date()).text, /slug IS NOT NULL AND status = 'LOBBY'/);
  });
});
