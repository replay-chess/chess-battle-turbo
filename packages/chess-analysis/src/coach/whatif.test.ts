// FIX-C: typed what-ifs are read by code (staging run 1-3 Q6: "what if Black answered 12.Qg5+ with Kf8?").
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stagingScope } from "../../fixtures/coach/staging";
import { illegalReason, typedWhatIf } from "./whatif";

describe("typedWhatIf", () => {
  it("an illegal reply to a numbered engine move: the reason in words (check, the covered square)", () => {
    for (const scope of ["a12", "general"] as const) {
      const r = typedWhatIf("In that line, what if Black answered 12.Qg5+ with Kf8?", stagingScope(scope));
      assert.equal(r.kind, "illegal", scope);
      if (r.kind !== "illegal") continue;
      assert.equal(r.san, "12…Kf8");
      assert.equal(r.anchor, "12.Qg5+");
      assert.equal(r.text, "12…Kf8 is not legal after 12.Qg5+: Black is in check from the queen on g5, and f8 is covered by your bishop on h6.");
    }
  });
  it("a legal what-if in the asked position and after a named move", () => {
    const a = typedWhatIf("What if Nxe4?", stagingScope("a9-after-bxa6"));
    assert.equal(a.kind, "legal");
    if (a.kind === "legal") assert.equal(a.san, "9…Nxe4");
    const b = typedWhatIf("What if Black answered 12.Qg5+ with Kh7?", stagingScope("a12"));
    assert.equal(b.kind, "legal");
    if (b.kind === "legal") assert.deepEqual([b.san, b.anchor], ["12…Kh7", "12.Qg5+"]);
  });
  it("no what-if: a plain question, or no move named", () => {
    assert.equal(typedWhatIf("Why was my move 9.Bxa6 bad?", stagingScope("a9-after-bxa6")).kind, "none");
    assert.equal(typedWhatIf("What if I had attacked instead?", stagingScope("a9-after-bxa6")).kind, "none");
  });
});

describe("illegalReason", () => {
  it("a pinned piece, no piece that reaches the square, an own piece on it", () => {
    // Bc6–Nf3–Kg2: the knight cannot move.
    assert.match(illegalReason("6k1/8/2b5/8/3P4/5N2/6K1/8 w - - 0 1", "Ne5", "w"), /knight on f3 is pinned to the king by your opponent's bishop on c6/);
    assert.match(illegalReason("6k1/8/8/8/8/8/6K1/8 w - - 0 1", "Nf3", "w"), /no white knight can reach f3/);
    assert.match(illegalReason("6k1/8/8/8/8/5N2/6K1/8 w - - 0 1", "Kf3", "w"), /own knight already stands on f3/);
  });
});
