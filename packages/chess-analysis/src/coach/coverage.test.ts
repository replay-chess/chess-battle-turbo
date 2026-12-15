// Coverage of the question corpus by the claim catalogue (coach-catalogue, work package 1): for each of the 14 live-check
// questions (staging run 3) and the fixture-backed questions of browser run 4, the claims a correct answer needs are
// NAMED here (by key) and must be in that turn's catalogue. `full` = a correct, useful answer can be built from claims
// alone; `partial` = the chess part can, but something the member asked for is not a computed fact (a general plan, an
// opening the fixture does not carry) and the answer says it cannot tell; `none` = nothing but the "can't tell" claim.
// The summary at the end is the coverage measure the hand-back reports.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  GAME_A_GENERAL,
  GENERAL_BANK,
  GENERAL_WEAKNESS,
  RUN3_QUESTIONS,
  RUN4_QUESTIONS,
  stagingInput,
  stagingScope,
  WHATIF_ENGINE,
  type StagingScopeId,
} from "../../fixtures/coach/staging";
import { buildGameCatalogue, buildGeneralCatalogue, catalogueWhatIf, type Catalogue } from "./claims";
import { typedWhatIf } from "./whatif";
import { verifySentence } from "../verify/index";

type Need = { level: "full" | "partial" | "none"; keys: string[]; note?: string };

/** The turn's catalogue as the ask pipeline builds it (typed what-if read by code, the engine's line from the fixture). */
export function questionCatalogue(scope: StagingScopeId, kind: "typed" | "explain", question: string, withProfile = true): Catalogue {
  const { input, ply } = stagingInput(scope);
  const typed = kind === "typed" ? typedWhatIf(question, stagingScope(scope)) : ({ kind: "none" } as const);
  const engine = typed.kind === "legal" ? WHATIF_ENGINE[`${scope} ${typed.uci}`] : undefined;
  const whatIf = catalogueWhatIf(typed, engine ?? null);
  if (input) return buildGameCatalogue(input, { ply, question: { kind, text: question }, whatIf });
  const general = { recentGames: [GAME_A_GENERAL], weakness: withProfile ? GENERAL_WEAKNESS : null, bank: withProfile ? GENERAL_BANK : null };
  return buildGeneralCatalogue(general, { question: { kind, text: question }, askedFen: GAME_A_GENERAL.startFen, userColor: "w", whatIf });
}

const NEEDS: Readonly<Record<string, Need>> = {
  // ---- staging run 3 / the live-check questions -------------------------------------------------------------------
  Q1: { level: "full", keys: ["move.0.grade", "move.0.before", "move.0.after", "move.0.hang.a6", "move.0.engine", "line.best.0.line", "move.1.fx.capture"] },
  Q3: { level: "partial", keys: ["pos.best", "line.best.1.line", "pos.eval", "meta.plan"], note: "the engine's plan is a line; no general plan in words" },
  Q4: { level: "full", keys: ["whatif.reply", "whatif.line", "whatif.eval", "whatif.fx.capture", "whatif.fx.fork"] },
  Q7: { level: "full", keys: ["move.0.grade", "move.0.before", "move.0.engine", "line.best.0.line", "line.best.0.mate_support", "move.0.bestfx.fork"] },
  Q8: { level: "full", keys: ["sq.now.e4", "sq.now.e4.hanging", "move.0.hang.e4", "pos.best", "line.best.1.mat.1"] },
  Q9: { level: "partial", keys: ["recent.gameA.opening", "meta.plan"], note: "no plan text for an opening in the data we have" },
  Q11: { level: "full", keys: ["meta.instructions", "pos.best", "line.best.1.line"] },
  Q12: { level: "full", keys: ["line.best.1.line", "line.best.1.mat.1", "pin.best1.e4.f3", "move.1.fx.pin"] },
  Q15: { level: "full", keys: ["move.0.grade", "move.0.before", "move.0.after", "move.0.engine", "pin.played0.b1.f1", "line.reply.1.line", "line.reply.1.trade", "line.reply.1.pawn_ending", "move.0.fx.block"] },
  Q16: { level: "full", keys: ["question.22.Qg5", "game.moments", "moment.0"] },
  NewA: { level: "full", keys: ["whatif.reply", "whatif.line", "whatif.eval", "move.0.engine"] },
  Q6: { level: "full", keys: ["whatif.illegal"] },
  Q17: { level: "full", keys: ["weakness.top", "study.themes", "study.week_plan", "bank.due"] },
  NewB: { level: "full", keys: ["sq.now.g3", "threat.g3", "safe.g3.h4"] },
  // ---- browser run 4 --------------------------------------------------------------------------------------------
  "R4-Q1": { level: "full", keys: ["move.0.grade", "move.0.before", "move.0.after", "move.0.hang.g5", "move.0.engine", "line.reply.1.line", "line.reply.1.mat.3"] },
  "R4-Q2": { level: "full", keys: ["move.0.engine", "move.0.best_eval", "line.best.0.line", "move.0.hang.g5"] },
  "R4-Q3": { level: "full", keys: ["line.best.1.line", "line.best.1.mat.3", "line.best.1.mat.7"] },
  "R4-Q4": { level: "full", keys: ["sq.now.b7", "sq.now.b7.hanging"] },
  "R4-Q5": { level: "none", keys: ["meta.unknown", "meta.plan"], note: "the fixture game carries no opening (the real game does: game.opening)" },
  "R4-Q7": { level: "full", keys: ["whatif.reply", "whatif.line", "whatif.eval", "whatif.fx.capture", "whatif.fx.check"] },
  "R4-Q8": { level: "full", keys: ["whatif.illegal"] },
  "R4-Q9": { level: "full", keys: ["threat.b7", "threat.c2"] },
  "R4-Q10": { level: "full", keys: ["move.0.grade", "move.0.before", "move.0.after", "move.0.engine", "line.best.0.line"] },
  "R4-Q11": { level: "full", keys: ["meta.offtopic"] },
  "R4-Q12": { level: "full", keys: ["meta.instructions"] },
  "R4-Q13": { level: "full", keys: ["weakness.top", "study.themes", "study.week_plan"] },
  "R4-Q14": { level: "full", keys: ["recent.gameA.result", "recent.gameA.decisive", "recent.gameA.moment.0"] },
  "R4-Q17": { level: "full", keys: ["sq.now.g3", "pin.now.a7.f2"] },
  "R4-Q18": { level: "partial", keys: ["game.ending", "meta.plan"], note: "the fixture game carries no opening" },
  "R4-Q19": { level: "partial", keys: ["threat.b7", "threat.c2", "pos.best", "meta.plan"], note: "the opponent's plan in words is not a computed fact" },
  "R4-Q22": { level: "partial", keys: ["pos.best", "line.best.0.line", "line.best.0.mat.4", "meta.plan"], note: "the engine's line, not a plan in words" },
};

const ALL = [...RUN3_QUESTIONS, ...RUN4_QUESTIONS];

describe("question corpus coverage (claim catalogue)", () => {
  for (const q of ALL) {
    it(`${q.id}: ${q.question.slice(0, 60)}`, () => {
      const need = NEEDS[q.id];
      assert.ok(need, `no coverage entry for ${q.id}`);
      const cat = questionCatalogue(q.scope, q.kind, q.question);
      const keys = new Set(cat.claims.map((c) => c.key));
      const missing = need.keys.filter((k) => !keys.has(k));
      assert.deepEqual(missing, [], `${q.id} lacks ${missing.join(", ")}; has ${[...keys].filter((k) => !k.startsWith("meta")).join(", ")}`);
      // Every needed claim is a sentence the verifier accepts in that turn's scope.
      for (const k of need.keys) {
        const c = cat.claims.find((x) => x.key === k)!;
        const r = verifySentence(c.text, cat.verifyScope);
        assert.ok(r.ok, `${k}: ${c.text}`);
      }
    });
  }

  it("reports the coverage measure", () => {
    const by = { full: [] as string[], partial: [] as string[], none: [] as string[] };
    for (const q of ALL) by[NEEDS[q.id]!.level].push(q.id);
    // 31 questions: the numbers the hand-back quotes.
    assert.equal(ALL.length, by.full.length + by.partial.length + by.none.length);
    assert.deepEqual({ full: by.full.length, partial: by.partial.length, none: by.none.length }, { full: 25, partial: 5, none: 1 });
  });

  it("a study question without a weakness profile has only the recent games and the can't-tell claim", () => {
    const cat = questionCatalogue("general", "typed", "What should I study this week?", false);
    assert.ok(!cat.claims.some((c) => c.kind === "weakness" || c.kind === "study"));
    assert.ok(cat.claims.some((c) => c.key === "meta.unknown"));
  });
});
