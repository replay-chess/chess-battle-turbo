// FIX-C: the verifier's two-way measure on the fixture sets: false claims rejected and true sentences accepted, for
// the 2026-12-04 staging fixtures, the adversarial corpus and the G-01 design answers. `pnpm tsx scripts/verify-measure.ts`.
import { loadAdversarial, loadGolden, adversarialScope } from "../fixtures/coach-corpus";
import { G01, g01Scope } from "../fixtures/coach";
import { stagingCases, stagingScope } from "../fixtures/coach/staging";
import { verifySentence } from "../src/verify/index";

const golden = new Map(loadGolden().map((g) => [g.id, g]));
const adv = loadAdversarial();
const advFalse = adv.filter((l) => l.expect === "fail");
const advTrue = adv.filter((l) => l.expect !== "fail");
const ok = (s: string, sc: Parameters<typeof verifySentence>[1]) => verifySentence(s, sc).ok;
const st = stagingCases();
const stF = st.filter((c) => c.expect === "reject");
const stT = st.filter((c) => c.expect === "accept");
const g01 = G01.answers.flatMap((a) => a.sentences.map((s) => ({ s, sc: g01Scope(a) })));
console.log(`staging false rejected: ${stF.filter((c) => !ok(c.sentence, stagingScope(c.scope))).length}/${stF.length}`);
console.log(`staging true accepted: ${stT.filter((c) => ok(c.sentence, stagingScope(c.scope))).length}/${stT.length}`);
console.log(`adversarial false rejected: ${advFalse.filter((l) => !ok(l.sentence, adversarialScope(l, golden))).length}/${advFalse.length}`);
console.log(`adversarial true accepted: ${advTrue.filter((l) => ok(l.sentence, adversarialScope(l, golden))).length}/${advTrue.length}`);
console.log(`G-01 design answers accepted: ${g01.filter((x) => ok(x.s, x.sc)).length}/${g01.length}`);
