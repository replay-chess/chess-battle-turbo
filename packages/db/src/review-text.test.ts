import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReviewContentV1, ReviewMomentV1 } from "./json/review";
import { ReviewContentV1 as ContentSchema } from "./json/review";
import {
  REVIEW_MODEL_MAX,
  applyReviewTextPatch,
  reviewTextOutcome,
  reviewTextSql,
  keepShownSummary,
  namesMove,
  REVIEW_TEXT_STATUS_RANK,
  statusRank,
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
    // (Coach round 11, judge 9: the headline is rewritten with the text by today's rule, ≤ 80 like P3's; isClean is not.)
    v({ headline: "Opponent’s Qa4 decided it · move 12" });
    assert.throws(() => v({ headline: "x".repeat(81) }));
    assert.throws(() => v({ isClean: true }));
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

  it("round 9 clean-up item 1 / round 11 (judge 10): compare-and-set on the locked row by status rank within a prompt version", () => {
    const sql = reviewTextSql({ gameId: 1n, color: "w", promptVersion: 6, model: null, source: "template", textStatus: "COMPOSED", patch: { summary: [] } });
    assert.match(sql.text, /NOT \(cur\."promptVersion" IS NOT NULL AND cur\."promptVersion" >= \$\d+::smallint\s+AND \(CASE cur\."textStatus" WHEN 'READY' THEN 4 WHEN 'FALLBACK' THEN 3 WHEN 'COMPOSED' THEN 2 WHEN 'TEMPLATE' THEN 1 ELSE 0 END\) > \$\d+::int\)/);
    assert.ok(sql.values.includes(REVIEW_TEXT_STATUS_RANK.COMPOSED));
    const ready = reviewTextSql({ gameId: 1n, color: "w", promptVersion: 6, model: "m", source: "llm", textStatus: "READY", patch: { summary: [] } });
    assert.ok(ready.values.includes(4), "a READY write is never outranked");
  });

  it("round 11 (judge 10): a worse status never replaces text of the same prompt version (text_kept); a better one and a newer version do", () => {
    const row = { found: 1, hasContent: 1, storedPv: 7, unknownPlies: 0, bytes: 2100, written: 0 };
    assert.deepEqual(reviewTextOutcome({ ...row, storedStatus: "FALLBACK" }, 7, "COMPOSED"), { written: false, reason: "text_kept" });
    assert.deepEqual(reviewTextOutcome({ ...row, storedStatus: "COMPOSED" }, 7, "TEMPLATE"), { written: false, reason: "text_kept" });
    assert.deepEqual(reviewTextOutcome({ ...row, storedStatus: "READY" }, 7, "FALLBACK"), { written: false, reason: "ready_kept" });
    assert.deepEqual(REVIEW_TEXT_STATUS_RANK, { TEMPLATE: 1, COMPOSED: 2, FALLBACK: 3, READY: 4 });
    assert.equal(statusRank("PENDING"), 0);
    assert.equal(statusRank(null), 0);
  });

  it("round 11 (judge 10): a rewrite never turns a shown verified summary that names a move into a counts-only one", () => {
    const shown = { summary: [{ t: "You resigned after 40.Kg1.", v: true }, { t: "34.Qf2 was a blunder: the engine's choice there was 34.Qh4.", v: true }, { t: "You made 1 blunder and 2 mistakes.", v: true }] };
    const countsOnly = { summary: [{ t: "You resigned after 40.Kg1.", v: true }, { t: "You made 1 blunder and 2 mistakes.", v: true }], coachLine: { t: "x", v: true } };
    assert.deepEqual(keepShownSummary(countsOnly, shown), { coachLine: { t: "x", v: true } }, "the shown summary stays; the rest is written");
    const named = { summary: [{ t: "12…Qa4 decided the game.", v: true }, { t: "You made 1 blunder.", v: true }] };
    assert.equal(keepShownSummary(named, shown), named, "a summary that names a move replaces it");
    assert.equal(keepShownSummary(countsOnly, { summary: shown.summary.map((x) => ({ ...x, v: false })) }), countsOnly, "unverified template text is replaced");
    assert.equal(keepShownSummary(countsOnly, { summary: [{ t: "You made 3 mistakes.", v: true }] }), countsOnly, "counts over counts");
    assert.equal(keepShownSummary(countsOnly, null), countsOnly);
    assert.ok(namesMove([{ t: "34.e5 was a mistake.", v: true }]) && namesMove([{ t: "bxa4 wins the queen.", v: true }]) && !namesMove([{ t: "You resigned after 23…Kg8.", v: true }]));
  });

  it("round 11 (judge 9): a headline in the patch goes to the document and to game_players.headline, only when the text is written", () => {
    const sql = reviewTextSql({ gameId: 1n, color: "w", promptVersion: 6, model: null, source: "template", textStatus: "COMPOSED", patch: { headline: "Opponent’s Qa4 decided it · move 12" } });
    assert.match(sql.text, /UPDATE game_players gp SET headline = \$\d+::text/);
    assert.match(sql.text, /EXISTS \(SELECT 1 FROM upd\)/);
    assert.ok(sql.values.includes("Opponent’s Qa4 decided it · move 12"));
    assert.equal(applyReviewTextPatch(content, { headline: "Opponent’s Qa4 decided it · move 12" }, "template")!.headline, "Opponent’s Qa4 decided it · move 12");
    assert.throws(() => reviewTextSql({ gameId: 1n, color: "w", promptVersion: 6, model: null, source: "template", textStatus: "COMPOSED", patch: { headline: "x".repeat(81) } }));
  });
});
