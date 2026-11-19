// Bot fallback and the strength steps (phase-09 plan 8.11).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { LADDER } from "../bot/strength";
import {
  BOT_PERSONAS,
  fallbackBot,
  HUB_BOT_STEPS,
  nearestLadderStep,
  personaLine,
  STRENGTH_CAPTIONS,
  strengthCaption,
} from "./fallback";

describe("bot fallback", () => {
  it("the nearest hub step; ties go to the lower step", () => {
    assert.equal(nearestLadderStep(1184), 1200);
    assert.equal(nearestLadderStep(1000), 800);
    assert.equal(nearestLadderStep(1001), 1200);
    assert.equal(nearestLadderStep(1400), 1200);
    assert.equal(nearestLadderStep(100), 400);
    assert.equal(nearestLadderStep(2900), 2000);
    assert.equal(nearestLadderStep(1800), 1600);
  });

  it("every hub step is a row of P2's ladder", () => {
    const ladder = new Set(LADDER.map((r) => r.elo));
    for (const step of HUB_BOT_STEPS) assert.ok(ladder.has(step), String(step));
  });

  it("captions add “Close to your rating.” within 200 points", () => {
    assert.equal(strengthCaption(1200, 1184), "Knows tactics, slips under pressure. Close to your rating.");
    assert.equal(strengthCaption(1200, 1500), "Knows tactics, slips under pressure.");
    assert.equal(strengthCaption(400, null), STRENGTH_CAPTIONS[400]);
    assert.equal(strengthCaption(2000, 1800), `${STRENGTH_CAPTIONS[2000]} Close to your rating.`);
    assert.equal(personaLine(1200), "Club bot · “I know my tactics. I get nervous when you attack.”");
    assert.equal(Object.keys(BOT_PERSONAS).length, HUB_BOT_STEPS.length);
  });

  it("keeps the preset and the start; resolves a random colour with the given source", () => {
    assert.deepEqual(fallbackBot({ rating: 1184, color: "w", preset: "5+3", legendSlug: null, random: () => 0.9 }), {
      botElo: 1200,
      color: "w",
      preset: "5+3",
      start: { kind: "initial" },
    });
    const legend = fallbackBot({ rating: 1650, color: "random", preset: "10+0", legendSlug: "opera-game", random: () => 0.9 });
    assert.deepEqual(legend, { botElo: 1600, color: "b", preset: "10+0", start: { kind: "legend", slug: "opera-game" } });
    assert.equal(fallbackBot({ rating: 1650, color: "random", preset: "10+0", legendSlug: null, random: () => 0.1 }).color, "w");
  });
});
