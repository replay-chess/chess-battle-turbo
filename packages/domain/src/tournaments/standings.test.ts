// Pure parts of the standings and results reads (verify-1 security finding 2, UI finding 10); the statements run on
// Postgres in apps/web/test/api/tournaments.contract.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bestGameHeadline, participantsPageSql, readMyResults } from "./standings";

describe("participants search (TOU-3 q)", () => {
  it("matches the shown name (display name, else account name, else the snapshot) and the username only", () => {
    const sql = participantsPageSql("friday-opera-arena-txc", 0, 50, "Bergstrom");
    const text = sql.strings.join("?").replace(/\s+/g, " ");
    assert.match(text, /COALESCE\(NULLIF\(btrim\(s\."plUdn"\), ''\), NULLIF\(btrim\(s\."plName"\), ''\), NULLIF\(btrim\(s\."plSnap"\), ''\)\) ILIKE \?/);
    assert.match(text, /OR s\."plUsername" ILIKE \?/);
    assert.doesNotMatch(text, /s\."plName" ILIKE/, "the account name is never matched on its own");
    assert.doesNotMatch(text, /s\."plSnap" ILIKE/, "nor the join snapshot behind a display name");
    assert.deepEqual(sql.values.filter((v) => typeof v === "string" && v.startsWith("%")), ["%Bergstrom%", "%Bergstrom%"]);
  });
  it("escapes the LIKE wildcards", () => {
    const sql = participantsPageSql("x", 0, 50, "50%_off\\");
    assert.ok(sql.values.includes("%50\\%\\_off\\\\%"));
  });
});

describe("best game headline (TOU-11m)", () => {
  it("keeps a note that praises the game", () => {
    assert.equal(bestGameHeadline("Clean game", 91.2), "Clean game");
    assert.equal(bestGameHeadline("Played like Kasparov", 88), "Played like Kasparov");
  });
  it("never quotes a mistake as the best game: the accuracy instead", () => {
    assert.equal(bestGameHeadline("Missed Qxf4 · move 24", 93.6), "94% accuracy");
    assert.equal(bestGameHeadline("Blunder · move 12", 80), "80% accuracy");
    assert.equal(bestGameHeadline(null, 77.4), "77% accuracy");
  });
});

describe("my results' coach line (TOU-11m; verify-1-cycle-2 UI 6)", () => {
  const game = (over: Record<string, unknown>) => ({
    gameRef: "cmxgame000000000000000001",
    result: "LOSS",
    points: 0,
    fire: false,
    headline: null,
    accuracy: null,
    momentsCount: null,
    ratingDelta: null,
    endedAtMs: 1_700_000_000_000,
    opponentName: "TestPlayerB E2E",
    opponentRating: 1500,
    oppRef: "cmxuser000000000000000002",
    oppUsername: "player_b",
    oppUdn: null,
    oppName: "TestPlayerB E2E",
    oppAvatar: null,
    oppPicture: null,
    analysisStatus: null,
    ...over,
  });
  const me = { rank: 6, finalRank: 6, score: 0, gamesPlayed: 1, wins: 0, draws: 0, losses: 1 };
  const read = (games: Record<string, unknown>[]) =>
    readMyResults({ $queryRaw: async () => [{ me, cnt: 6, participantCount: 6, games }] } as never, "endgame-evening-bh3-240", 1n);

  it("a game too short to review (SKIPPED) claims no moments and promises no notes", async () => {
    const r = (await read([game({ analysisStatus: "SKIPPED", momentsCount: 0 })]))!;
    assert.equal(r.pendingAnalyses, 0, "no note is on its way");
    assert.equal(r.coachMoments, null, "never 'flagged 0 moments' over a game nobody reviewed");
  });
  it("reviewed games sum their moments; a skipped one beside them adds nothing", async () => {
    const r = (await read([game({ analysisStatus: "DONE", accuracy: 81.5, momentsCount: 3 }), game({ gameRef: "cmxgame000000000000000002", analysisStatus: "SKIPPED", momentsCount: 0 })]))!;
    assert.equal(r.coachMoments, 3);
  });
  it("a game still being analysed keeps the line pending", async () => {
    const r = (await read([game({ analysisStatus: "RUNNING" })]))!;
    assert.deepEqual([r.pendingAnalyses, r.coachMoments], [1, null]);
  });
});
