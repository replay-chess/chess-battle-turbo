// Inactivity (phase-09 plan 8.6 step 0, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { glicko2, GLICKO_SCALE } from "./glicko2";
import { idlePeriods, inflateForIdle } from "./inactivity";
import { GAME } from "./presets";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);

describe("inflateForIdle", () => {
  it("7 idle days are one empty rating period (the same RD as glicko2 with no games)", () => {
    assert.equal(idlePeriods(T0, T0 + 7 * DAY), 1);
    const s = { rd: 80, vol: 0.06, games: 12 };
    const once = inflateForIdle(s, T0, T0 + 7 * DAY);
    const empty = glicko2({ r: 1500, rd: 80, vol: 0.06 }, [], { ...GAME, rdFloor: 0 });
    assert.ok(Math.abs(once.rd - empty.rd) < 1e-9, `${once.rd} vs ${empty.rd}`);
  });

  it("RD 45 comes back at ≈ 88 after 52 weeks and ≈ 138 after three years", () => {
    const s = { rd: 45, vol: 0.06, games: 40 };
    assert.equal(Math.round(inflateForIdle(s, T0, T0 + 52 * 7 * DAY).rd), 88);
    assert.equal(Math.round(inflateForIdle(s, T0, T0 + 3 * 365 * DAY).rd), 138);
  });

  it("is capped at 350", () => {
    const s = { rd: 300, vol: 0.1, games: 3 };
    assert.equal(inflateForIdle(s, T0, T0 + 10 * 365 * DAY).rd, (350 / GLICKO_SCALE) * GLICKO_SCALE);
    assert.ok(Math.abs(inflateForIdle(s, T0, T0 + 10 * 365 * DAY).rd - 350) < 1e-9);
  });

  it("never inflates a seed row (games = 0), nor goes back in time", () => {
    const seed = { rd: 250, vol: 0.06, games: 0 };
    assert.equal(inflateForIdle(seed, T0, T0 + 400 * DAY), seed);
    const s = { rd: 60, vol: 0.06, games: 9 };
    assert.equal(inflateForIdle(s, T0, T0 - DAY), s);
    assert.equal(inflateForIdle(s, T0, T0), s);
  });

  it("keeps the other fields of the state", () => {
    const out = inflateForIdle({ rating: 1184, rd: 60, vol: 0.06, games: 9, peak: 1201 }, T0, T0 + 30 * DAY);
    assert.equal(out.rating, 1184);
    assert.equal(out.peak, 1201);
    assert.ok(out.rd > 60);
  });
});
