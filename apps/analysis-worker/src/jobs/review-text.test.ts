// REVIEW_TEXT's pure parts (phase-07 plan §8.8 steps 4–7): field checks with the verifier on the design game G-01's
// stored facts (CA fixtures/coach: the arrays the P3 review seed writes), the merge of a regenerate, the patch (model
// text where verified, template text where not, READY only when every field passed), the templates-only patch, the
// mock answer, the member's local day, the breaker rule, the answer schema, and the prompt version agreeing with the
// web's enqueue (apps/web/lib/review/enqueue-review-text.ts). Postgres paths: review-text.int.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { REVIEW_TEXT_PROMPT_VERSION } from "@repo/contracts/internal/jobs";
import { ReviewTextPatch } from "@repo/db/review-text";
import { REVIEW_PROMPT_VERSION, REVIEW_SYSTEM_V1, ReviewTextV1, regenerateMessage } from "../prompts/review-system-v1";
import {
  breakerTripped,
  checkAnswer,
  checkText,
  failuresOf,
  localDay,
  mergeChecks,
  patchOf,
  scopesOf,
  templatePatch,
  type TemplateText,
} from "./review-text";

const scopes = scopesOf(G01.game);
const moment = G01.moments[0]!;
/** Sentences of the design's coach answer about the asked ply (they pass the verifier at that ply, CA tests). */
const WHY = G01.answers.find((a) => a.key === "why_marked")!.sentences;
const FALSE = "Your opponent missed 1.e4, which wins the queen by force.";

const template: TemplateText = {
  summary: [{ t: "A sharp game.", v: false }],
  coachLine: { t: "One move decided it.", v: false },
  bestDecision: null,
  moments: [
    {
      ply: G01.askedPly,
      ask: moment.ask,
      why: [{ t: moment.why, v: false }],
      plan: { attack: "Attack.", defend: "Defend.", trade: "Trade.", improve: "Improve.", unsure: "Look first." },
    },
  ],
};

const answer = (over: Partial<ReviewTextV1> = {}): ReviewTextV1 => ({
  summary: ["You lost a game that turned on one moment."],
  coachLine: "One move decided this game.",
  moments: [
    {
      ply: G01.askedPly,
      ask: "What does your rook on f1 see here?",
      why: WHY.slice(0, 3),
      plan: {
        attack: "Attacking fits: a piece is loose.",
        defend: "Defending is not needed here.",
        trade: "Trading is not the point here.",
        improve: "Improving can wait.",
        unsure: "Look for loose pieces first.",
      },
    },
  ],
  bestDecision: null,
  mistakes: [],
  ...over,
});

describe("REVIEW_TEXT checks and patch (pure, G-01)", () => {
  it("the design's coach sentences pass at their moment; a false move fails with its rule", () => {
    const ok = checkText(WHY.join(" "), scopes.moment(G01.askedPly), { maxSentences: 4, sentenceChars: 400 });
    assert.equal(ok.ok, true, ok.problems.join("; "));
    const bad = checkText(FALSE, scopes.game, { maxSentences: 4, sentenceChars: 400 });
    assert.equal(bad.ok, false);
    assert.match(bad.problems.join(" "), /^V\d+/);
    assert.deepEqual(checkText("  ", scopes.game, { maxSentences: 2, sentenceChars: 400 }).problems, ["empty"]);
    assert.match(checkText("A. B. C.", scopes.game, { maxSentences: 2, sentenceChars: 400 }).problems.join(), /more than 2/);
  });

  it("all fields verified → READY, model text with v:true", () => {
    const check = checkAnswer(answer(), scopes, template, []);
    assert.deepEqual(failuresOf(check, template, []), []);
    const plan = patchOf(check, template, []);
    assert.equal(plan.status, "READY");
    assert.equal(plan.source, "llm");
    assert.equal(plan.failedFields, 0);
    ReviewTextPatch.parse(plan.patch);
    assert.ok(plan.patch.summary!.every((s) => s.v));
    assert.ok(plan.patch.moments![0]!.why!.every((s) => s.v));
  });

  it("a failed field keeps the template (v:false), the others stay model text → FALLBACK; a regenerate replaces only it", () => {
    const first = checkAnswer(answer({ coachLine: FALSE }), scopes, template, []);
    const failed = failuresOf(first, template, []);
    assert.deepEqual(failed.map((f) => f.field), ["coachLine"]);
    assert.match(regenerateMessage(failed), /coachLine: V\d+/);
    const plan = patchOf(first, template, []);
    assert.equal(plan.status, "FALLBACK");
    assert.deepEqual(plan.patch.coachLine, { t: "One move decided it.", v: false });
    assert.ok(plan.patch.summary!.every((s) => s.v));
    assert.equal(plan.failedFields, 1);
    // the regenerate's coach line is fine but its summary is false: the merge keeps the first summary
    const second = checkAnswer(answer({ summary: [FALSE] }), scopes, template, []);
    const merged = mergeChecks(first, second);
    const fixed = patchOf(merged, template, []);
    assert.equal(fixed.status, "READY");
    assert.equal(fixed.patch.summary![0]!.t, "You lost a game that turned on one moment.");
  });

  it("plies the facts did not name are ignored; a missing moment keeps its template", () => {
    const check = checkAnswer(answer({ moments: [{ ...answer().moments[0]!, ply: 3 }] }), scopes, template, []);
    assert.equal(check.moments.size, 0);
    const plan = patchOf(check, template, []);
    assert.equal(plan.status, "FALLBACK");
    assert.equal(plan.patch.moments![0]!.ask, moment.ask);
  });

  it("templates-only patch: every text field is the template, source template", () => {
    const p = templatePatch(template, "TEMPLATE");
    assert.equal(p.status, "TEMPLATE");
    assert.equal(p.source, "template");
    ReviewTextPatch.parse(p.patch);
    assert.ok(p.patch.summary!.every((s) => !s.v));
  });

  it("the answer schema: strict-friendly (every property required) and lenient on lengths", () => {
    assert.ok(ReviewTextV1.safeParse(answer({ summary: ["x".repeat(900)] })).success);
    assert.equal(ReviewTextV1.safeParse({ ...answer(), bestDecision: undefined }).success, false);
    assert.ok(REVIEW_SYSTEM_V1.includes("you") && !/claude|anthropic/i.test(REVIEW_SYSTEM_V1));
  });

  it("the member's local day and the breaker rule", () => {
    const at = Date.parse("2026-11-18T20:00:00Z");
    assert.equal(localDay(at, "Asia/Kolkata"), "2026-11-19");
    assert.equal(localDay(at, "America/Los_Angeles"), "2026-11-18");
    assert.equal(localDay(at, "Not/AZone"), "2026-11-18");
    assert.equal(breakerTripped(null, 5_000_000), false);
    assert.equal(breakerTripped({ spentMicroUsd: 5_000_000, budgetMicroUsd: null }, 5_000_000), true, "no row budget → the floor");
    assert.equal(breakerTripped({ spentMicroUsd: 4_000_000, budgetMicroUsd: 8_000_000 }, 5_000_000), false);
    assert.equal(breakerTripped({ spentMicroUsd: 8_000_000, budgetMicroUsd: 8_000_000 }, 5_000_000), true);
  });

  it("the prompt version is the contracts' REVIEW_TEXT_PROMPT_VERSION, which the web enqueue re-exports", () => {
    assert.equal(REVIEW_PROMPT_VERSION, REVIEW_TEXT_PROMPT_VERSION);
    const web = readFileSync(fileURLToPath(new URL("../../../web/lib/review/enqueue-review-text.ts", import.meta.url)), "utf8");
    assert.match(web, /import \{[^}]*\bREVIEW_TEXT_PROMPT_VERSION\b[^}]*\} from "@repo\/contracts\/internal\/jobs";/, "the web reads the contracts' constant");
    assert.match(web, /export \{ REVIEW_TEXT_PROMPT_VERSION \};/, "and re-exports it");
    assert.doesNotMatch(web, /const REVIEW_TEXT_PROMPT_VERSION\b/, "no second constant");
  });
});
