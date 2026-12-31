// P7's final-batch extension, statement shape (phase-07 plan §7.8 trigger (a), D24): nothing with REVIEW_LLM_TEXT
// off, nothing for a regrade, one statement for the member sides with a review, guarded by the RUNNING analysis job's
// priority (≥ GAME_ENDED) and ON CONFLICT DO NOTHING. It runs inside the real batch in jobs/review-text.int.test.ts.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { REVIEW_TEXT_LIMITS } from "@repo/contracts/limits";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { REVIEW_PROMPT_VERSION } from "../../prompts/review-system-v2";
import { configureReviewTextEnqueue, p07ReviewTextExtension } from "./p07-review-text";
import type { FinalBatchContext } from "./types";

const members = [
  { color: "w" as const, userId: "41", userRef: "cuserwhite000000000000001", result: null },
  { color: "b" as const, userId: "42", userRef: "cuserblack000000000000001", result: null },
];
const ctx = (over: Partial<FinalBatchContext> = {}): FinalBatchContext => ({
  gameId: "900",
  gameRef: "cgame00000000000000000001",
  startPly: 0,
  moves: [],
  members,
  result: {} as FinalBatchContext["result"],
  memberSides: ["w", "b"],
  regrade: false,
  ...over,
});

describe("p07-review-text extension", () => {
  after(() => configureReviewTextEnqueue(false));

  it("adds nothing while REVIEW_LLM_TEXT is off (the default) or for a regrade", () => {
    configureReviewTextEnqueue(false);
    assert.deepEqual(p07ReviewTextExtension.statements(ctx()), []);
    configureReviewTextEnqueue(true);
    assert.deepEqual(p07ReviewTextExtension.statements(ctx({ regrade: true })), []);
    assert.deepEqual(p07ReviewTextExtension.statements(ctx({ memberSides: [] })), []);
  });

  it("one statement: REVIEW_TEXT per reviewed side, guarded by the running analysis's priority, dedupe-safe", () => {
    configureReviewTextEnqueue(true);
    const [st, ...rest] = p07ReviewTextExtension.statements(ctx({ memberSides: ["b"] }));
    assert.equal(rest.length, 0);
    assert.match(st!.text, /a\.kind = 'ANALYZE_GAME' AND a\."gameId" = \$1::bigint AND a\.status = 'RUNNING' AND a\.priority >= \$3::smallint/);
    assert.match(st!.text, /'REVIEW_TEXT', 'review_text:' \|\| \$1::bigint \|\| ':' \|\| s\.color \|\| ':v' \|\| \$2::int/);
    assert.match(st!.text, /ON CONFLICT \("dedupeKey"\) DO NOTHING/);
    assert.deepEqual(st!.values, [
      "900",
      REVIEW_PROMPT_VERSION,
      JOB_PRIORITY.GAME_ENDED,
      JOB_MAX_ATTEMPTS.REVIEW_TEXT,
      ["b"],
      ["42"],
      REVIEW_TEXT_LIMITS.perDay,
      REVIEW_TEXT_LIMITS.perMonth,
      REVIEW_TEXT_LIMITS.costMicroUsdPerMonth,
      JOB_PRIORITY.BACKLOG,
    ]);
    // Round 8: every other member side gets the server-composed text at once (llm:false, no model call).
    assert.match(st!.text, /'llm', false\)/);
    assert.match(st!.text, /WHERE s\.entitled AND NOT \(EXISTS \(SELECT 1 FROM due\) AND NOT s\.capped\)/);
  });

  it("FIX-3 B1: only entitled members under their review-text budget are queued (the configured limits)", () => {
    configureReviewTextEnqueue(true, { perDay: 2, perMonth: 9, costMicroUsdPerMonth: 777 });
    const [st] = p07ReviewTextExtension.statements(ctx());
    assert.ok(st!.text.includes(entitledSqlText("u")), "the entitled predicate");
    assert.match(st!.text, /WHERE EXISTS \(SELECT 1 FROM due\) AND s\.entitled AND NOT s\.capped/);
    assert.match(st!.text, /FROM coach_review_text_days d/);
    assert.deepEqual(st!.values.slice(6, 9), [2, 9, 777]);
  });
});
