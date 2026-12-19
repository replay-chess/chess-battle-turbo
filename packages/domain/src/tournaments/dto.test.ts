// DTO mappers (phase-12 plan §12.1 `dto.test.ts`): every DTO parses with its zod schema from fixture rows; a deleted
// user is `{ ref: null, displayName: "Deleted player" }`; no public DTO carries the invite code. Pure fixtures (the
// DB-backed reads run in WEB/test/api/tournaments.contract.int.test.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PersonLite, StandingRow, TopBoardView, TournamentCard, TournamentDetail } from "@repo/contracts/http/tournaments";
import {
  cardRowOf,
  hasForbiddenKey,
  initialsOf,
  lastMoveOf,
  personLite,
  sideToMoveOf,
  standingRow,
  topBoardView,
  tournamentCard,
  tournamentDetail,
  type PersonSource,
} from "./dto";
import { DELETED_PLAYER_NAME } from "./limits";

const REF = "cuser0000000000000000000001";
const live: PersonSource = {
  ref: REF,
  username: "vera_b",
  udn: "Vera B",
  name: "Vera Brown",
  snap: "Vera",
  avatar: "https://media.example.test/a.jpg",
  picture: null,
  rating: 1484.6,
};
const deleted: PersonSource = { ref: null, username: null, udn: null, name: null, snap: null, avatar: null, picture: null, rating: 1300 };
const FEN = "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 0 17";

function rawCard(overrides: Record<string, unknown> = {}) {
  const start = Date.parse("2026-12-10T19:00:00Z");
  return {
    id: 7n,
    ref: "ctour00000000000000000000001",
    slug: "sunday-fischer-cup-7q2",
    name: "Sunday Fischer Cup",
    description: "Three positions from Fischer's games.",
    status: "LOBBY",
    visibility: "PUBLIC",
    initialSeconds: 300,
    incrementSeconds: 3,
    durationMinutes: 60,
    cap: 32,
    players: 18,
    startsAtMs: start,
    lobbyOpensAtMs: start - 3_600_000,
    endsAtMs: null,
    lateJoinUntilMs: start + 50 * 60_000,
    completedAtMs: null,
    startedAtMs: null,
    scoring: { v: 1, win: 2, draw: 1, fire: true, earlyDrawPly: 20 },
    liveGames: 0,
    positionsCount: 3,
    p0Order: 0,
    p0Fen: FEN,
    p0Label: "Byrne vs Fischer, New York 1956",
    p0Note: "Black to move after 16.Bc5.",
    topAvatars: [
      { ref: REF, username: "vera_b", udn: null, name: "Vera Brown", snap: "Vera", avatar: null, picture: "https://img.clerk.test/x.png", rating: 1480 },
      { ref: null, username: null, udn: null, name: null, snap: "Gone Player", avatar: null, picture: null, rating: null },
    ],
    ...overrides,
  };
}

describe("people", () => {
  it("a live account: P10 display name, username, uploaded avatar, rounded rating", () => {
    const p = PersonLite.parse(personLite(live));
    assert.deepEqual(p, { ref: REF, username: "vera_b", displayName: "Vera B", initials: "VB", avatarUrl: "https://media.example.test/a.jpg", rating: 1485 });
  });
  it("a deleted account: ref null, the snapshot or Deleted player, no username or avatar", () => {
    const p = PersonLite.parse(personLite(deleted));
    assert.equal(p.ref, null);
    assert.equal(p.displayName, DELETED_PLAYER_NAME);
    assert.equal(p.username, null);
    assert.equal(p.avatarUrl, null);
    assert.equal(personLite({ ...deleted, snap: "Old Name" }).displayName, "Old Name");
  });
  it("initials and clipping", () => {
    assert.equal(initialsOf("vera_b"), "VB");
    assert.equal(initialsOf("Magnus Carlsen"), "MC");
    assert.equal(initialsOf("x"), "X");
    assert.equal(initialsOf("!!"), "?");
    assert.equal(personLite({ ...live, udn: "a".repeat(60) }).displayName.length, 40);
  });
  it("a non-URL avatar and a bad username are dropped, not sent", () => {
    const p = personLite({ ...live, avatar: "javascript:alert(1)", picture: null, username: "no spaces allowed" });
    assert.equal(p.avatarUrl, null);
    assert.equal(p.username, null);
  });
});

describe("cards and details", () => {
  const now = Date.parse("2026-12-10T18:30:00Z");
  it("TournamentCard parses, derives the phase from the times and never carries the invite code", () => {
    const card = TournamentCard.parse(tournamentCard(cardRowOf(rawCard({ inviteCode: "7Q2KX9MD" })), now));
    assert.equal(card.phase, "lobby");
    assert.equal(card.clock.label, "Blitz 5+3");
    assert.equal(card.clock.pool, "blitz");
    assert.equal(card.topAvatars[1]!.displayName, "Gone Player");
    assert.equal(card.topAvatars[1]!.ref, null);
    assert.equal(hasForbiddenKey(card), false);
    assert.equal(card.source.sideToMove, "b");
    assert.equal(tournamentCard(cardRowOf(rawCard()), Date.parse("2026-12-10T17:00:00Z")).phase, "upcoming");
  });
  it("TournamentDetail with a deleted host", () => {
    const d = TournamentDetail.parse(
      tournamentDetail(cardRowOf(rawCard()), { host: deleted, positions: [{ order: 0, fen: FEN, label: "Round 1", note: null }], cancelledReason: null }, now),
    );
    assert.equal(d.host!.ref, null);
    assert.equal(d.positions.length, 1);
  });
  it("hasForbiddenKey finds the invite code at any depth", () => {
    assert.equal(hasForbiddenKey({ a: [{ b: { inviteCode: "X" } }] }), true);
  });
});

describe("standings and top board", () => {
  it("StandingRow parses with a deleted player", () => {
    const row = StandingRow.parse(standingRow({ rank: 3, games: 4, score: 6, w: 2, d: 2, l: 0, streak: 0, fire: false, person: deleted }));
    assert.equal(row.player.displayName, DELETED_PLAYER_NAME);
    assert.equal(row.prevRank, null);
  });
  it("TopBoardView: move number from the start ply, the last move, clocks", () => {
    const side = { rank: 1, games: 2, score: 4, w: 2, d: 0, l: 0, streak: 2, fire: true, person: live, rankOrNull: 1 };
    const v = TopBoardView.parse(
      topBoardView({
        gameRef: "cgame0000000000000000000001",
        fen: FEN,
        tail: "c5e3 b6b5",
        plyCount: 3,
        startPly: 33,
        whiteTimeMs: 280_000,
        blackTimeMs: 290_000,
        clockRunning: "w",
        lastMoveAtMs: 1_700_000_000_000,
        white: side,
        black: { ...side, rankOrNull: null, person: deleted },
      }),
    );
    assert.equal(v.moveNo, 19);
    assert.deepEqual(v.lastMove, ["b6", "b5"]);
    assert.equal(v.black.rank, null);
    assert.equal(lastMoveOf(""), null);
    assert.deepEqual(lastMoveOf("e7e8q"), ["e7", "e8"]);
    assert.equal(lastMoveOf("8 b"), null);
    assert.equal(sideToMoveOf("8/8/8/8/8/8/8/8 w - - 0 1"), "w");
  });
});
