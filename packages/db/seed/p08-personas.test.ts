// The P8 persona states and the writer's pure helpers (phase-08 plan 6.6): five states with their design states, the
// Opera lesson in progress at ply 22, the Italian card due an hour ago, KT four plies in, and the caught-up state with
// fork as the focus theme; the continuation comes from the score after the position; run ids are deterministic.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getP08PersonaState, P08_PERSONA_STATES } from "./p08-persona-states";
import { continuationUcis, p08SeededUuid } from "./p08-personas";
import { KASPAROV_TOPALOV_PGN } from "../prisma/fixtures/design-legend-positions";

describe("P08_PERSONA_STATES", () => {
  it("has the five plan 6.6 personas, each reaching at least one design state", () => {
    assert.deepEqual(Object.keys(P08_PERSONA_STATES), ["learn-fresh", "learn-lesson-progress", "learn-opening-due", "learn-legend-unfinished", "learn-caughtup-fork"]);
    for (const s of Object.values(P08_PERSONA_STATES)) assert.ok(s.states.length > 0, s.name);
    assert.throws(() => getP08PersonaState("nope"));
  });
  it("learn-fresh has nothing; the others carry exactly their one piece of state", () => {
    const f = getP08PersonaState("learn-fresh");
    assert.deepEqual([f.lessons.length, f.openingCards.length, f.legendGame], [0, 0, null]);
    const l = getP08PersonaState("learn-lesson-progress").lessons[0]!;
    assert.deepEqual([l.lesson, l.status, l.lastPly, l.checkpoints], ["morphy-opera-game", "IN_PROGRESS", 22, {}]);
    const c = getP08PersonaState("learn-opening-due").openingCards[0]!;
    assert.deepEqual([c.opening, c.dueOffsetMs], ["italian-game", -3_600_000]);
    assert.deepEqual(getP08PersonaState("learn-legend-unfinished").legendGame, { position: "kasparov-topalov-1999", plies: 4 });
    const k = getP08PersonaState("learn-caughtup-fork");
    assert.equal(k.p05, "bank-caughtup");
    assert.ok(k.masteryEwma!.fork! < 0.18, "fork below P5's lowest (pin 0.18), so it is the focus theme");
  });
});

describe("writer helpers", () => {
  it("continuationUcis: the four plies after KT's position are the game's (24.Rxd4 cxd4 25.Re7+ Kb6)", () => {
    assert.deepEqual(continuationUcis(KASPAROV_TOPALOV_PGN, 46, 4), ["d1d4", "c5d4", "e1e7", "a7b6"]);
    assert.throws(() => continuationUcis(KASPAROV_TOPALOV_PGN, 86, 4), /only 1 plies/);
  });
  it("p08SeededUuid is a stable v4-shaped id per key", () => {
    const a = p08SeededUuid("x");
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(p08SeededUuid("x"), a);
    assert.notEqual(p08SeededUuid("y"), a);
  });
});
