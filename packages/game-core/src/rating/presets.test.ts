// The presets (phase-09 plan 12.1): GAME and PUZZLE differ only in the documented fields; each preset's floor holds.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { glicko2 } from "./glicko2";
import { GAME, PUZZLE } from "./presets";

describe("presets", () => {
  it("GAME and PUZZLE differ only in τ, the RD floor and GAME's extras", () => {
    const keys = new Set([...Object.keys(GAME), ...Object.keys(PUZZLE)]);
    const differ = [...keys].filter(
      (k) => JSON.stringify((GAME as Record<string, unknown>)[k]) !== JSON.stringify((PUZZLE as Record<string, unknown>)[k]),
    );
    assert.deepEqual(differ.sort(), ["clamp", "idlePeriodDays", "rdFloor", "tau"]);
    assert.equal(GAME.rdCeil, PUZZLE.rdCeil);
    assert.equal(GAME.sigmaMax, PUZZLE.sigmaMax);
  });

  it("each preset's RD floor is honoured", () => {
    const settled = { r: 1500, rd: 30, vol: 0.02 };
    assert.equal(glicko2(settled, [{ r: 1500, rd: 30, s: 0.5 }], GAME).rd, 45);
    assert.equal(glicko2(settled, [{ r: 1500, rd: 30, s: 0.5 }], PUZZLE).rd, 50);
    assert.equal(glicko2({ r: 1500, rd: 400, vol: 0.06 }, [], GAME).rd, 350);
  });
});
