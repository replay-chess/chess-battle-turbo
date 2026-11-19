// The verifier speed gate (phase-07 plan §8.4, §9.2, acceptance A2): p95 ≤ 1 ms per sentence, cold and warm, over the
// adversarial corpus. A wall-clock budget, so it runs ALONE (decisions.md: speed gates run alone, as the move →
// verdict gate does): coach.yml's "Verifier speed gate" step and `regress.sh golden`'s `speed` step, never the default
// `test` glob (src/verify/rules.test.ts keeps a loose ≤ 10 ms sanity bound for the unit run).
// Run: pnpm --filter @repo/chess-analysis exec tsx --test scripts/verify-speed.lab.ts
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { loadAdversarial, loadGolden } from "../fixtures/coach-corpus";
import { measureVerifySpeed } from "../fixtures/verify-speed";

describe("verifier speed gate (alone)", () => {
  it("p95 ≤ 1 ms per sentence, cold and warm (scope compiled once per answer)", () => {
    const { coldP95, warmP95, sentences } = measureVerifySpeed(loadAdversarial(), new Map(loadGolden().map((g) => [g.id, g])));
    assert.ok(coldP95 <= 1, `cold p95 ${coldP95.toFixed(3)} ms over ${sentences} sentences`);
    assert.ok(warmP95 <= 1, `warm p95 ${warmP95.toFixed(3)} ms over ${sentences * 2} sentences`);
  });
});
