// ECO categories (phase-08 plan S9/S10): today's copy, letters and parsing.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ECO_CATEGORIES, ECO_LETTERS, ecoCategory, ecoLetter, isEco } from "./eco";

describe("eco", () => {
  it("keeps the five categories of the legacy opening page", () => {
    assert.deepEqual([...ECO_LETTERS], ["A", "B", "C", "D", "E"]);
    assert.equal(ECO_CATEGORIES.C.name, "Open Games & French Defense");
    assert.equal(ECO_CATEGORIES.E.name, "Indian Defences");
  });
  it("parses codes and refuses anything else", () => {
    assert.equal(isEco("c50"), true);
    assert.equal(isEco("F10"), false);
    assert.equal(ecoLetter(" B20 "), "B");
    assert.equal(ecoLetter("italian"), null);
    assert.equal(ecoCategory("D35")?.name, "Closed & Semi-Closed Games");
    assert.equal(ecoCategory(null), null);
  });
});
