// P9 lights-up of the game screen copy (phase-09 plan 4.9, 8.8): resign stakes / casual copy, the result card's rating
// line, the provisional mark and the game-over New Game targets of the v3 Play hub.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GameState } from "@repo/game-core/machine/types";
import { replayTranscript } from "@repo/game-core/testing/harness";
import { buildTranscript } from "@repo/game-core/testing/scenarios";
import { copyCtx, hubTimeControl, newGameHref, ratingChangeLine, ratingDeltaText, ratingValue, resignBody } from "./copy";

const state: GameState = replayTranscript(buildTranscript("your_move")).store.state;
const ctx = copyCtx(state); // viewer White (knightowl_88), opponent martin_k

test("resign body: today's copy without stakes, the casual line, the stake from GameState.stakes", () => {
  assert.equal(resignBody(ctx), "Resign this game? martin_k wins.");
  assert.equal(resignBody(ctx, undefined), "Resign this game? martin_k wins.");
  assert.equal(resignBody(ctx, null), "Resign this game? This game isn’t rated. The coach will still review it.");
  assert.equal(
    resignBody(ctx, { win: 8, draw: 0, loss: -8 }),
    "Resign this game? martin_k wins and you lose about 8 rating points. The coach will still review it.",
  );
  assert.equal(
    resignBody(ctx, { win: 1, draw: 0, loss: -1 }),
    "Resign this game? martin_k wins and you lose about 1 rating point. The coach will still review it.",
  );
  assert.equal(
    resignBody(ctx, { win: 0, draw: 0, loss: 0 }),
    "Resign this game? martin_k wins and your rating stays the same. The coach will still review it.",
  );
  // Bot games never carry stakes; the engine copy wins over anything.
  assert.equal(resignBody({ ...ctx, bot: true }, null), "Resign this game? The engine wins.");
});

test("rating values: rounded, '?' while provisional; deltas with U+2212 and (0)", () => {
  assert.equal(ratingValue(1184), "1184");
  assert.equal(ratingValue(1183.6, true), "1184?");
  assert.equal(ratingDeltaText(8), "(+8)");
  assert.equal(ratingDeltaText(-8), "(−8)");
  assert.equal(ratingDeltaText(0), "(0)");
});

test("the result card's rating line matches the V3Game board", () => {
  assert.equal(ratingChangeLine({ pool: "blitz", before: 1184, after: 1192, delta: 8, provisional: false }), "Blitz 1184 → 1192 (+8)");
  assert.equal(ratingChangeLine({ pool: "blitz", before: 1184, after: 1176, delta: -8, provisional: false }), "Blitz 1184 → 1176 (−8)");
  assert.equal(ratingChangeLine({ pool: "blitz", before: 1184, after: 1184, delta: 0, provisional: false }), "Blitz 1184 → 1184 (0)");
  assert.equal(ratingChangeLine({ pool: "bullet", before: 1500, after: 1662, delta: 162, provisional: true }), "Bullet 1500 → 1662? (+162)");
  assert.equal(ratingChangeLine({ pool: "rapid", before: 1420, after: 1411, delta: -9, provisional: false }), "Rapid 1420 → 1411 (−9)");
});

test("hub time controls: only the hub's list", () => {
  assert.equal(hubTimeControl({ initialMs: 300_000, incrementMs: 3_000, label: "5+3" }), "5+3");
  assert.equal(hubTimeControl({ initialMs: 900_000, incrementMs: 10_000, label: "15+10" }), "15+10");
  assert.equal(hubTimeControl({ initialMs: 420_000, incrementMs: 0, label: "7+0" }), null);
  assert.equal(hubTimeControl(null), null);
});

test("New Game target: today's link with the flag off; the v3 hub's tab or the queue with it on", () => {
  const base = { ref: "cabc123", tc: { initialMs: 300_000, incrementMs: 3_000, label: "5+3" }, position: null };
  const legend = { name: "Opera Game", event: null, year: 1858, sideToMove: "w" as const, afterLabel: null, legendSide: "w" as const };
  for (const mode of ["ONLINE", "FRIEND", "BOT", "TOURNAMENT"] as const) {
    assert.equal(newGameHref({ ...base, mode }, false), "/play?again=cabc123");
  }
  assert.equal(newGameHref({ ...base, mode: "ONLINE" }, true), "/play/online?tc=5%2B3&pos=start&color=random");
  assert.equal(newGameHref({ ...base, mode: "ONLINE", position: legend }, true), "/play/online?tc=5%2B3&pos=legend&color=random");
  assert.equal(newGameHref({ ...base, mode: "ONLINE", tc: null }, true), "/play?tab=online&pos=start&src=game_over");
  assert.equal(newGameHref({ ...base, mode: "FRIEND" }, true), "/play?tab=friend&src=game_over");
  assert.equal(newGameHref({ ...base, mode: "BOT" }, true), "/play?tab=bot&src=game_over");
  assert.equal(newGameHref({ ...base, mode: "BOT", position: legend }, true), "/play?tab=legend&src=game_over");
  assert.equal(newGameHref({ ...base, mode: "BOT", position: { ...legend, legendSide: null } }, true), "/play?tab=bot&src=game_over");
  assert.equal(newGameHref({ ...base, mode: "TOURNAMENT" }, true), "/play?src=game_over");
});
