// Colour assignment (phase-09 plan 8.4).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { assignColors, colorBalance, colorsCompatible } from "./colors";
import { fnv1a32 } from "./hash";
import type { ColorPref } from "./types";

const e = (userRef: string, color: ColorPref) => ({ userRef, color });
const even = { balance: () => 0 };

describe("colours", () => {
  it("w+w and b+b never pair", () => {
    const prefs: ColorPref[] = ["w", "b", "random"];
    for (const a of prefs) for (const b of prefs) assert.equal(colorsCompatible(a, b), !(a === b && a !== "random"), `${a}+${b}`);
  });

  it("a fixed preference wins: w+random → the w player is White; b+random → the b player is Black", () => {
    assert.equal(assignColors(e("a", "w"), e("b", "random"), even, "g1").white.userRef, "a");
    assert.equal(assignColors(e("a", "random"), e("b", "w"), even, "g1").white.userRef, "b");
    assert.equal(assignColors(e("a", "b"), e("b", "random"), even, "g1").black.userRef, "a");
    assert.equal(assignColors(e("a", "random"), e("b", "b"), even, "g1").black.userRef, "b");
    assert.equal(assignColors(e("a", "w"), e("b", "b"), even, "g1").white.userRef, "a");
    assert.equal(assignColors(e("a", "b"), e("b", "w"), even, "g1").white.userRef, "b");
  });

  it("random+random: the player with fewer Whites gets White, then the ref's hash decides", () => {
    const hist = { balance: (u: string) => (u === "a" ? 3 : -1) };
    assert.equal(assignColors(e("a", "random"), e("b", "random"), hist, "g1").white.userRef, "b");
    assert.equal(assignColors(e("b", "random"), e("a", "random"), hist, "g1").white.userRef, "b");
    let even0 = "";
    let odd = "";
    for (let i = 0; (!even0 || !odd) && i < 100; i++) {
      const ref = `cgame${i}`;
      if ((fnv1a32(ref) & 1) === 0) even0 ||= ref;
      else odd ||= ref;
    }
    assert.equal(assignColors(e("a", "random"), e("b", "random"), even, even0).white.userRef, "a");
    assert.equal(assignColors(e("a", "random"), e("b", "random"), even, odd).white.userRef, "b");
  });

  it("colorBalance counts whites − blacks over the last 10", () => {
    assert.equal(colorBalance([]), 0);
    assert.equal(colorBalance(["w", "w", "b"]), 1);
    assert.equal(colorBalance([...Array(5).fill("b"), ...Array(10).fill("w")] as ("w" | "b")[]), 10);
  });
});
