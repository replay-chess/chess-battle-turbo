// The page snapshot keeps P9's `meta.source` (2026-12-15 staging: the first paint of a capped friend game read
// "FRIEND GAME · 5+3" for one player until the socket's state said "CASUAL": looseMeta dropped `source`, so the
// header fell back to the P2 copy). With it, the snapshot's header says rated or casual from the first paint, as the
// socket's does.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { snapshotOf } from "@repo/game-core/snapshot";
import { looseMeta } from "./snapshot.server";

describe("looseMeta: P9 source", () => {
  it("keeps queue / challenge and nothing else", () => {
    assert.equal(looseMeta({ source: "challenge", rev: 2 })?.source, "challenge");
    assert.equal(looseMeta({ source: "queue" })?.source, "queue");
    assert.equal(looseMeta({ source: "import" })?.source, undefined);
    assert.equal(looseMeta({})?.source, undefined);
  });

  it("the first paint of a casual friend game and of a rated rematch name their stakes", () => {
    const base = {
      referenceId: "cmgame000000000000000000",
      status: "IN_PROGRESS",
      mode: "FRIEND",
      rated: false,
      timeClass: "BLITZ",
      startingFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      startPly: 0,
      studySeconds: 0,
      moves: "",
      moveClocksMs: [],
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      whiteTimeMs: 300_000,
      blackTimeMs: 300_000,
      clockRunning: false,
      phase: "WAITING",
      phaseEndsAt: null,
      lastMoveAt: null,
      endMethod: null,
      outcome: null,
      completedAt: null,
      updatedAt: 0,
      botElo: null,
      rematchOfRef: null,
      white: { ref: "cmw00000000000000000000a", name: "A", avatarUrl: null, rating: 2679 },
      black: { ref: "cmb00000000000000000000b", name: "B", avatarUrl: null, rating: 2721 },
    } as const;
    const friend = snapshotOf({ ...base, meta: looseMeta({ source: "challenge", rev: 0 }) } as never, { role: "player", color: "b" }, 0);
    assert.equal(friend.header.right, "Blitz 5+3 · casual");
    const rematch = snapshotOf(
      { ...base, mode: "ONLINE", rated: true, rematchOfRef: "cmparent00000000000000000", meta: looseMeta({ source: "queue" }) } as never,
      { role: "player", color: "w" },
      0,
    );
    assert.equal(rematch.header.right, "Rematch · Blitz 5+3 · rated");
  });
});
