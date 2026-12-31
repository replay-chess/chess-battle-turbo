import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { P09_PERSONA_NAMES, P09_PERSONA_STATES, getP09PersonaState, isP09PersonaName } from "./p09-persona-states";
import { P05_PERSONA_STATES } from "./p05-persona-states";
import { P04_PERSONA_STATES } from "./p04-persona-states";

describe("P9 persona states (phase-09 plan 6.8)", () => {
  it("registers exactly the three lease-pool personas of the plan", () => {
    assert.deepEqual([...P09_PERSONA_NAMES], ["challenge-cap", "ratings-fresh", "share-cap"]);
    assert.deepEqual(Object.keys(P09_PERSONA_STATES).sort(), [...P09_PERSONA_NAMES].sort());
    for (const name of P09_PERSONA_NAMES) assert.equal(P09_PERSONA_STATES[name].name, name);
  });

  it("every state is exact for every P9 table; only ratings-fresh clears the member's games", () => {
    for (const s of Object.values(P09_PERSONA_STATES)) {
      assert.deepEqual(s.clear, { challenges: true, ratings: true, positionShares: true }, s.name);
      assert.ok(s.description.length > 20);
      assert.ok(s.states.length > 0);
    }
    assert.deepEqual(
      Object.values(P09_PERSONA_STATES).filter((s) => s.clearGames).map((s) => s.name),
      ["ratings-fresh"],
    );
  });

  it("names never clash with P4 or P5 persona names; lookups refuse unknown names", () => {
    for (const name of P09_PERSONA_NAMES) {
      assert.equal(name in P04_PERSONA_STATES, false, name);
      assert.equal(name in P05_PERSONA_STATES, false, name);
    }
    assert.equal(isP09PersonaName("ratings-fresh"), true);
    assert.equal(isP09PersonaName("member"), false);
    assert.throws(() => getP09PersonaState("bank-member"), /unknown P9 persona/);
  });
});
