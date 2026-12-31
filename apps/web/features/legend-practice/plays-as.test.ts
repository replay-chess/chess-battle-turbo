import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { legendPlaysAs } from "./plays-as";

const KT = { heroName: "Kasparov", opponentName: "Topalov", heroSide: "w" as const };
const BF = { heroName: "Fischer", opponentName: "Byrne", heroSide: "b" as const };

describe("legendPlaysAs (the bars' 'as <name>' chips)", () => {
  it("game 1: the member has the hero's side", () => {
    assert.deepEqual(legendPlaysAs(KT, "w"), { me: "Kasparov", opp: "Topalov" });
    assert.deepEqual(legendPlaysAs(BF, "b"), { me: "Fischer", opp: "Byrne" });
  });
  it("a rematch flips the member's colour, so the member plays as the opponent", () => {
    assert.deepEqual(legendPlaysAs(KT, "b"), { me: "Topalov", opp: "Kasparov" });
    assert.deepEqual(legendPlaysAs(BF, "w"), { me: "Byrne", opp: "Fischer" });
  });
  it("no colour (spectator): the hero's side", () => {
    assert.deepEqual(legendPlaysAs(KT, undefined), { me: "Kasparov", opp: "Topalov" });
  });
});
