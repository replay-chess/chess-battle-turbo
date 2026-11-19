// The golden set (phase-07 plan §12.4 `golden.jsonl`): 50 positions in the plan's categories, each well formed, its
// facts within the size targets and every move a good answer must name a move the facts allow and the verifier passes.
// The nightly live smoke (`scripts/coach/run-golden.ts`) asks the real model the same questions.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { goldenScope, loadGolden } from "../../fixtures/coach-corpus";
import { verifySentence } from "../verify/index";
import { compileScope, sanKey } from "../verify/positions";
import { buildFacts, replayOf, turnAllowedMoves } from "./facts";
import { buildPlyView } from "./ply-view";

const golden = loadGolden();

describe("golden.jsonl", () => {
  it("holds the plan's 50 positions by category", () => {
    assert.equal(golden.length, 50);
    const by = (c: string) => golden.filter((g) => g.category === c).length;
    assert.deepEqual(
      { design: by("design"), clean: by("clean"), seeded: by("seeded"), black: by("black"), puzzle: by("puzzle"), endgame: by("endgame"), legend: by("legend") },
      { design: 4, clean: 1, seeded: 10, black: 5, puzzle: 15, endgame: 10, legend: 5 },
    );
    assert.equal(new Set(golden.map((g) => g.id)).size, 50);
    for (const g of golden.filter((x) => x.category === "black")) assert.equal(g.game.userColor, "b");
    for (const g of golden.filter((x) => x.category === "legend")) assert.notEqual(g.game.startPly, 0, `${g.id} starts from a FEN`);
  });
  it("every entry replays, has evals for every position and a question", () => {
    for (const g of golden) {
      const r = replayOf(g.game);
      assert.equal(g.game.evals.length, r.uci.length + 1, g.id);
      assert.equal(g.game.judgements.length, r.uci.length, g.id);
      assert.ok(g.ply >= 0 && g.ply <= r.uci.length, g.id);
      assert.ok(g.question.text.length > 3, g.id);
      assert.ok(g.mustMention.length >= 1, g.id);
      assert.ok(g.provenance.length > 10, g.id);
    }
  });
  it("every move a good answer must name is allowed and verifiable", () => {
    for (const g of golden) {
      const allowed = new Set(turnAllowedMoves(g.game, { ply: g.ply, question: g.question, whatIf: g.whatIf }).map(sanKey));
      const scope = goldenScope(g);
      for (const m of g.mustMention) {
        assert.ok(allowed.has(sanKey(m)), `${g.id}: ${m} not in allowedMoves`);
        const r = verifySentence(`${m} is the move to look at.`, scope);
        assert.ok(r.ok, `${g.id}: ${m} → ${JSON.stringify(r)}`);
      }
    }
  });
  it("every entry's facts, scope and ply view build", () => {
    for (const g of golden) {
      const { game, turn } = buildFacts(g.game, { ply: g.ply, question: g.question, whatIf: g.whatIf });
      assert.equal(game.kind, "game_facts");
      assert.equal(turn.question.text, g.question.text);
      assert.ok(compileScope(goldenScope(g)).occurrences.length > 0);
      const view = buildPlyView({ ...g.game, ply: g.ply, explain: true, opponentName: "your opponent" });
      assert.ok(view.suggestions.length >= 1 && view.suggestions.length <= 4, g.id);
    }
  });
});
