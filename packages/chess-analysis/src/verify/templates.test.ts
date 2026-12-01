// P3's template text must pass the verifier when it is true (FIX-3, after verify-3 S1 tightened the rules): the
// worker checks every field of a REVIEW_TEXT answer with the moment's scope (`scopesOf(input).moment(ply)`), and a
// field that fails twice falls back to the template, so a template sentence the verifier rejects turns a correct
// model answer into FALLBACK. Every golden game is graded here as the worker grades it (gradeAnalysis), both sides'
// template text is built, and each sentence is verified in the scope the worker uses: the game scope for the summary,
// coach line and best decision, the moment's scope for its why, ask and plan text. Each phrase family of P3's why
// (text/why.ts) and intent (intent.ts) must occur, so the test cannot pass by losing coverage.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { loadGolden } from "../../fixtures/coach-corpus";
import { gradeAnalysis } from "../analysis";
import { buildGameScope, buildVerifyScope, type CoachGameInput } from "../coach/facts";
import type { LineFacts } from "../review";
import { verifySentence } from "./index";

/** False rejections that predate FIX-3 (they failed before FIX-3 too); listed so a new one is caught. */
const KNOWN = new Set(["endgame-underpromotion b The game turned on move 29, when Kh7 lost a rook."]);

const FAMILIES = [
  /win% points?, so this is/,
  /^[^,]+\+ gives check\.$/,
  /^After [^,]+, \S+\+ gives a check\.$/,
  / trades on [a-h][1-8]\.$/,
  / brings the \w+ to [a-h][1-8]\.$/,
  / leaves you with doubled pawns\.$/,
  /^After [^,]+, \S+ wins material\.$/,
  / wins the \w+ on [a-h][1-8]\.$/,
  / protects the \w+ on [a-h][1-8]\.$/,
  / starts a forced mate in \d+\.$/,
];

describe("P3 template text passes the verifier in the worker's scopes (FIX-3)", () => {
  it("every template sentence of every golden game, both sides", () => {
    const failed: string[] = [];
    const seen = FAMILIES.map(() => 0);
    let total = 0;
    for (const g of loadGolden()) {
      const gm = g.game;
      const lines: Record<number, LineFacts> = {};
      for (const [k, v] of Object.entries(gm.lines ?? {})) {
        const pv = v.pv.split(" ").filter(Boolean);
        if (pv.length) lines[Number(k)] = { pv, accept: [pv[0]!, ...v.alts].slice(0, 3) };
      }
      const res = gradeAnalysis({
        startFen: gm.startFen,
        startPly: gm.startPly,
        moves: gm.moves,
        evals: gm.evals,
        second: [],
        best: gm.best,
        lines,
        members: [
          { side: "w", result: null },
          { side: "b", result: null },
        ],
      });
      for (const side of ["w", "b"] as const) {
        const rv = res.reviews[side];
        if (!rv) continue;
        const input: CoachGameInput = {
          ...gm,
          judgements: res.judgements,
          lines: res.lines,
          userColor: side,
          moments: rv.moments.map((m) => ({ ply: m.ply })),
          bestPly: rv.bestPly,
        };
        const game = buildGameScope(input);
        const check = (s: string, scope: ReturnType<typeof buildGameScope>) => {
          total++;
          FAMILIES.forEach((re, i) => {
            if (re.test(s)) seen[i]!++;
          });
          const r = verifySentence(s, scope);
          const key = `${g.id} ${side} ${s}`;
          if (!r.ok && !KNOWN.has(key)) failed.push(`${key} → ${r.failures.map((f) => `${f.rule} ${f.token}: ${f.reason}`).join("; ")}`);
        };
        for (const s of rv.summary) check(s.t, game);
        if (rv.coachLine) check(rv.coachLine.t, game);
        if (rv.bestDecision) check(rv.bestDecision, game);
        for (const m of rv.moments) {
          const scope = buildVerifyScope(input, { ply: m.ply, question: { kind: "explain", text: "" } });
          for (const s of m.why) check(s.t, scope);
          check(m.ask, scope);
          for (const v of Object.values(m.plan)) check(v, scope);
        }
      }
    }
    assert.ok(total > 1000, `${total} sentences`);
    assert.deepEqual(failed, []);
    FAMILIES.forEach((re, i) => assert.ok(seen[i]! > 0, `no template sentence of the family ${re}`));
  });
});
