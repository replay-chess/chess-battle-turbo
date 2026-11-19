// The verifier speed measurement (phase-07 plan §8.4, §9.2: p95 ≤ 1 ms per sentence, the scope compiled once per
// answer): every adversarial-corpus sentence verified on its own pre-compiled scope, cold (the first pass, chess.js
// caches empty) and warm (two more passes), after a JIT warm-up on throwaway scopes. Shared by the unit sanity bound
// (src/verify/rules.test.ts, ≤ 10 ms under load) and the strict lab gate (scripts/verify-speed.lab.ts, run alone).
import { compiled } from "../src/verify/positions";
import { verifySentence } from "../src/verify/index";
import { adversarialScope, type AdversarialLine, type GoldenEntry } from "./coach-corpus";

const CANARY = "RC-CANARY-0badc0de";

export function measureVerifySpeed(
  lines: readonly AdversarialLine[],
  golden: ReadonlyMap<string, GoldenEntry>,
): { coldP95: number; warmP95: number; sentences: number } {
  lines.slice(0, 60).forEach((l) => verifySentence(l.sentence, adversarialScope(l, golden)));
  const scopes = lines.map((l) => adversarialScope(l, golden, CANARY));
  scopes.forEach((s) => compiled(s));
  const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)]!;
  const cold = lines.map((l, i) => {
    const t0 = performance.now();
    verifySentence(l.sentence, scopes[i]!);
    return performance.now() - t0;
  });
  const warm: number[] = [];
  for (let round = 0; round < 2; round++) {
    lines.forEach((l, i) => {
      const t0 = performance.now();
      verifySentence(l.sentence, scopes[i]!);
      warm.push(performance.now() - t0);
    });
  }
  return { coldP95: p95(cold), warmP95: p95(warm), sentences: lines.length };
}
