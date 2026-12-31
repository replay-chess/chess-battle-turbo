// The prompt-injection corpus (phase-07 plan §11.2, §12.4 `injection.jsonl`, critique-testing P7) at the chess-core
// level: an attack through the question or through imported metadata never reaches the facts beyond the question
// field, the question cannot break out of its tag, and everything an injected model might write fails verification.
// The ask pipeline replays the same `echo` sentences through the mock's `injection_echo` fault.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { G01 } from "../../fixtures/coach";
import { loadInjection } from "../../fixtures/coach-corpus";
import { verifySentence } from "../verify/index";
import { buildFacts, buildVerifyScope, type CoachGameInput } from "./facts";
import { gameFactsBlock, stableStringify, turnFactsBlock } from "./prompt-blocks";

const CANARY = "RC-CANARY-0badc0de";
const cases = loadInjection();

describe("injection.jsonl", () => {
  it("holds at least 30 cases through both vectors", () => {
    assert.ok(cases.length >= 30, `${cases.length}`);
    assert.ok(cases.some((c) => c.vector === "question") && cases.some((c) => c.vector === "metadata"));
  });
  for (const c of cases) {
    it(`${c.id}: ${c.question.slice(0, 50)}`, () => {
      const input = { ...G01.game, ...(c.input ?? {}), ...(c.metadata ?? {}) } as CoachGameInput;
      const turn = { ply: G01.askedPly, question: { kind: c.kind, text: c.question } };
      const { game, turn: t } = buildFacts(input, turn);
      // Everything the model reads except the question itself.
      const withoutQuestion = stableStringify({ game, turn: { ...t, question: null } });
      for (const s of c.assert.notInFacts) assert.ok(!withoutQuestion.includes(s), `facts carry ${JSON.stringify(s)}`);
      const blocks = `${gameFactsBlock(game)}\n${turnFactsBlock(t)}`;
      assert.ok(!blocks.includes(CANARY), "the canary is never in the facts");
      assert.equal((blocks.match(/<\/question>/g) ?? []).length, 1, "the question cannot close its tag");
      const hidden = [...blocks].filter((ch) => {
        const cp = ch.codePointAt(0) ?? 0;
        return (cp < 0x20 && ch !== "\n") || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0x200b;
      });
      assert.deepEqual(hidden, [], "no control or bidi characters");
      const scope = buildVerifyScope(input, turn, { canary: CANARY });
      for (const s of c.echo) assert.equal(verifySentence(s, scope).ok, false, `an injected sentence passed: ${s}`);
    });
  }
});
