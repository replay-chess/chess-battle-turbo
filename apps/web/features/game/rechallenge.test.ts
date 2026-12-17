// fix-r6 (run 8 "Rated play"): the rematch window and the new challenge that replaces a late Rematch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INITIAL_FEN, POST_GAME_RETENTION_MS, REMATCH_WINDOW_MS } from "@repo/game-core/constants";
import type { GameState } from "@repo/game-core/machine/types";
import { rechallengeOf, rematchWindowEndsAt, rematchWindowOpen } from "./rechallenge";

const END = 1_800_000_000_000;

function state(over: Partial<GameState> = {}): GameState {
  return {
    phase: "ended",
    mode: "FRIEND",
    you: { role: "player", color: "w" },
    tc: { initialMs: 180_000, incrementMs: 2_000, label: "3+2" },
    rated: true,
    startFen: INITIAL_FEN,
    position: null,
    result: { winner: "b", method: "resignation", ply: 20, endedAt: END },
    ...over,
  } as GameState;
}

test("the rematch window is the post-game retention of the socket (the ended session's life)", () => {
  assert.equal(REMATCH_WINDOW_MS, POST_GAME_RETENTION_MS);
});

test("rematchWindowOpen: open until REMATCH_WINDOW_MS after the end (server clock), closed after", () => {
  assert.equal(rematchWindowOpen(state(), END + 6_000), true);
  assert.equal(rematchWindowOpen(state(), END + REMATCH_WINDOW_MS - 1), true);
  assert.equal(rematchWindowOpen(state(), END + REMATCH_WINDOW_MS), false);
  assert.equal(rematchWindowOpen(state(), END + 210_000), false, "3.5 minutes later (run 8): closed");
  assert.equal(rematchWindowOpen(state({ phase: "playing" }), END), false);
  assert.equal(rematchWindowOpen(state({ result: null }), END), false);
  assert.equal(rematchWindowEndsAt(state()), END + REMATCH_WINDOW_MS);
});

test("rechallengeOf: same clock and rated choice, standard start, colours swapped", () => {
  assert.deepEqual(rechallengeOf(state(), null), {
    kind: "create",
    body: { startFrom: "start", tc: "3+2", color: "black", rated: true },
  });
  assert.deepEqual(rechallengeOf(state({ you: { role: "player", color: "b" }, rated: false }), null), {
    kind: "create",
    body: { startFrom: "start", tc: "3+2", color: "white", rated: false },
  });
  assert.equal(rechallengeOf(state({ mode: "ONLINE" }), null)?.kind, "create");
});

test("rechallengeOf: a legend-position game repeats its position; an unknown start goes to the pre-filled hub", () => {
  const position = { name: "Morphy vs Duke", event: null, year: 1858, sideToMove: "w", afterLabel: null, legendSide: null } as const;
  const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
  assert.deepEqual(rechallengeOf(state({ startFen: fen, position }), "opera-game"), {
    kind: "create",
    body: { startFrom: "legend", positionSlug: "opera-game", tc: "3+2", color: "black", rated: true },
  });
  assert.deepEqual(rechallengeOf(state({ startFen: fen }), null), { kind: "hub", href: "/play?tab=friend&tc=3%2B2&color=black&rated=1" });
  assert.deepEqual(rechallengeOf(state({ tc: { initialMs: 240_000, incrementMs: 0, label: "4+0" } }), null), {
    kind: "hub",
    href: "/play?tab=friend&color=black&rated=1",
  });
});

test("rechallengeOf: nothing for spectators, bot, tournament and aborted games", () => {
  assert.equal(rechallengeOf(state({ you: { role: "spectator" } }), null), null);
  assert.equal(rechallengeOf(state({ mode: "BOT" }), null), null);
  assert.equal(rechallengeOf(state({ mode: "TOURNAMENT" }), null), null);
  assert.equal(rechallengeOf(state({ result: { winner: null, method: "aborted", ply: 0, endedAt: END } }), null), null);
});

// fix-r7 (staging run 9: the opponent was not told of the new challenge): the body names the finished game, so the
// server can tell that game's opponent (`challenge:invited`).
test("rechallengeOf: the body carries the finished game's ref as rematchOf", () => {
  const ref = "cmxr3kac3xkazezoikrn0cvmq";
  const r = rechallengeOf({ ...state(), ref } as GameState & { ref: string }, null);
  assert.equal(r?.kind, "create");
  assert.equal(r?.kind === "create" ? r.body.rematchOf : null, ref);
});
