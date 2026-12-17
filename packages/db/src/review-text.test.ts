import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReviewContentV1, ReviewMomentV1 } from "./json/review";
import { ReviewContentV1 as ContentSchema } from "./json/review";
import {
  REVIEW_MODEL_MAX,
  applyReviewTextPatch,
  reviewTextOutcome,
  reviewTextSql,
  validateReviewTextInput,
  type ReviewTextInput,
} from "./review-text";

// Pure checks of the patch rules. The SQL merge runs on a real Postgres in test/m7.int.test.ts, on the G-01 game
// written by the P3 review seed, and is compared there with applyReviewTextPatch.
const tpl = (t: string) => ({ t, v: false });
const ok = (t: string) => ({ t, v: true });
const plan = (s: string) => ({ attack: s, defend: s, trade: s, improve: s, unsure: s });

function moment(ply: number): ReviewMomentV1 {
  return {
    ply, judgement: 12, playedUci: "d1d2", bestUci: "f1f5", accept: ["f1f5"], pv: "f1f5 e6f5 d3f5",
    winBefore: 58.2, winAfter: 21.4, intent: "attack", ask: "White to move. What is the most forcing idea here?",
    why: [tpl("Rxf5 wins the pinned knight.")], plan: plan("The engine's idea here was to attack: Rxf5."), mistakeRef: "cmk1",
  };
}
const content: ReviewContentV1 = {
  v: 1, source: "template", summary: [tpl("You were better out of the opening.")], coachLine: tpl("Move 19 turned the game."),
  phaseLine: "Opening 92 · Middlegame 71 · Endgame 64", headline: "Missed Rxf5 · move 19", isClean: false, bestPly: null,
  bestDecision: null, moments: [moment(32), moment(36)],
};
const base: ReviewTextInput = {
  gameId: 7n, color: "w", promptVersion: 1, model: "vendor/some-model", source: "llm", textStatus: "READY",
  patch: { summary: [ok("You were better out of the opening, then 19.Qd2 let the knight on f5 survive.")] },
};

describe("review-text: input rules", () => {
  it("READY needs source llm and every patched sentence verified", () => {
    validateReviewTextInput(base);
    assert.throws(() => validateReviewTextInput({ ...base, source: "template" }), /source llm/);
    assert.throws(() => validateReviewTextInput({ ...base, patch: { summary: [ok("a"), tpl("b")] } }), /every sentence verified/);
    assert.throws(
      () => validateReviewTextInput({ ...base, patch: { moments: [{ ply: 32, why: [tpl("template")] }] } }),
      /every sentence verified/,
    );
    // FALLBACK may mix verified and template text
    validateReviewTextInput({ ...base, textStatus: "FALLBACK", patch: { summary: [ok("a"), tpl("b")] } });
  });

  it("TEMPLATE needs source template; model-written text needs a model id; PENDING is never written", () => {
    assert.throws(() => validateReviewTextInput({ ...base, textStatus: "TEMPLATE" }), /source template/);
    validateReviewTextInput({ ...base, textStatus: "TEMPLATE", source: "template", model: null, patch: {} });
    assert.throws(() => validateReviewTextInput({ ...base, model: null }), /served model id/);
    assert.throws(() => validateReviewTextInput({ ...base, textStatus: "PENDING" as never }), /textStatus/);
  });

  it("patch shape: P3's caps, ask is a plain string, all five plan chips, a ply once, no other keys", () => {
    const v = (patch: unknown) => validateReviewTextInput({ ...base, textStatus: "FALLBACK", patch: patch as never });
    v({ moments: [{ ply: 32, ask: "What does Black threaten after 18…Bg3?", plan: plan("Attack: Rxf5.") }] });
    assert.throws(() => v({ summary: [ok("1"), ok("2"), ok("3"), ok("4"), ok("5")] }));
    assert.throws(() => v({ moments: [{ ply: 32, ask: { t: "structured", v: true } }] }));
    assert.throws(() => v({ moments: [{ ply: 32, ask: "x".repeat(301) }] }));
    assert.throws(() => v({ moments: [{ ply: 32, why: [] }] }));
    assert.throws(() => v({ moments: [{ ply: 32, plan: { attack: "a", defend: "d" } }] }));
    assert.throws(() => v({ moments: [{ ply: 32 }, { ply: 32 }] }), /twice/);
    assert.throws(() => v({ headline: "not a text field this writer may touch" }));
    assert.throws(() => v({ moments: [{ ply: 32, judgement: 1 }] }));
    assert.throws(() => v({ bestDecision: "x".repeat(201) }));
  });

  it("promptVersion is a positive smallint", () => {
    assert.throws(() => validateReviewTextInput({ ...base, promptVersion: 0 }), /smallint/);
    assert.throws(() => validateReviewTextInput({ ...base, promptVersion: 1.5 }), /smallint/);
    assert.throws(() => validateReviewTextInput({ ...base, promptVersion: 40_000 }), /smallint/);
  });
});

describe("review-text: the TypeScript merge", () => {
  it("patches only the text fields of the named moments and keeps the document valid", () => {
    const out = applyReviewTextPatch(
      content,
      {
        summary: [ok("19.Qd2 let the knight on f5 survive.")],
        coachLine: ok("Move 19 turned the game: Rxf5 was winning."),
        moments: [{ ply: 36, ask: "What is the most forcing move?", why: [ok("Rxf5 removes the f5 knight.")] }],
      },
      "llm",
    )!;
    assert.equal(out.source, "llm");
    assert.equal(out.summary[0]!.v, true);
    assert.deepEqual(out.moments[0], content.moments[0], "ply 32 untouched");
    assert.equal(out.moments[1]!.ask, "What is the most forcing move?");
    assert.deepEqual(out.moments[1]!.plan, content.moments[1]!.plan, "plan kept when not patched");
    assert.equal(out.moments[1]!.judgement, 12);
    assert.equal(out.headline, content.headline);
    ContentSchema.parse(out);
    assert.equal(content.source, "template", "the input is not changed");
  });

  it("an unknown ply refuses the whole patch", () => {
    assert.equal(applyReviewTextPatch(content, { moments: [{ ply: 40, ask: "?" }] }, "llm"), null);
  });

  it("bestDecision and coachLine may be cleared", () => {
    const out = applyReviewTextPatch({ ...content, bestDecision: "16.Qb8+ forced mate." }, { bestDecision: null, coachLine: null }, "template")!;
    assert.equal(out.bestDecision, null);
    assert.equal(out.coachLine, null);
  });
});

describe("review-text: statement and outcome", () => {
  it("binds every value, truncates the model to 40 in SQL, and checks the prompt version", () => {
    const longModel = "provider-with-a-long-name/model-family-2026-preview:extended";
    const sql = reviewTextSql({ ...base, model: longModel });
    assert.ok(sql.values.includes(longModel), "the full id is bound; left(…, 40) runs in SQL");
    assert.match(sql.text, /left\(\$\d+::text, \$\d+::int\)/);
    assert.ok(sql.values.includes(REVIEW_MODEL_MAX));
    assert.match(sql.text, /"promptVersion" IS NULL OR cur\."promptVersion" <= \$\d+::smallint/);
    assert.match(sql.text, /FOR UPDATE/);
    assert.doesNotMatch(sql.text, /19\.Qd2/, "no text is inlined");
  });

  it("maps the row to an outcome (driver-neutral ints)", () => {
    const row = { found: 1, hasContent: 1, storedPv: null, unknownPlies: 0, bytes: 2100, written: 1 };
    assert.deepEqual(reviewTextOutcome(row, 1), { written: true, bytes: 2100 });
    assert.deepEqual(reviewTextOutcome({ ...row, written: 0, found: 0n }, 1), { written: false, reason: "missing" });
    assert.deepEqual(reviewTextOutcome({ ...row, written: "0", hasContent: "0" }, 1), { written: false, reason: "no_content" });
    assert.deepEqual(reviewTextOutcome({ ...row, written: 0, storedPv: 2 }, 1), {
      written: false, reason: "newer_prompt", storedPromptVersion: 2,
    });
    assert.deepEqual(reviewTextOutcome({ ...row, written: 0, unknownPlies: 1 }, 1), { written: false, reason: "unknown_moment" });
    assert.deepEqual(reviewTextOutcome({ ...row, written: 0, bytes: 9000 }, 1), { written: false, reason: "too_large", bytes: 9000 });
    // Round 9 clean-up item 1: the model's READY text of this version stays under any other write.
    for (const status of ["COMPOSED", "TEMPLATE", "FALLBACK"] as const) {
      assert.deepEqual(reviewTextOutcome({ ...row, written: 0, storedPv: 1, storedStatus: "READY" }, 1, status), { written: false, reason: "ready_kept" });
    }
  });

  it("round 9 clean-up item 1: compare-and-set on the locked row: a write that is not READY never replaces READY of its version", () => {
    const sql = reviewTextSql({ gameId: 1n, color: "w", promptVersion: 6, model: null, source: "template", textStatus: "COMPOSED", patch: { summary: [] } });
    assert.match(sql.text, /NOT \(\$\d+::boolean AND cur\."textStatus" = 'READY'\s+AND cur\."promptVersion" IS NOT NULL AND cur\."promptVersion" >= \$\d+::smallint\)/);
    assert.ok(sql.values.includes(true), "a COMPOSED write is guarded");
    const ready = reviewTextSql({ gameId: 1n, color: "w", promptVersion: 6, model: "m", source: "llm", textStatus: "READY", patch: { summary: [] } });
    assert.ok(!ready.values.includes(true), "a READY write is not");
  });
});
