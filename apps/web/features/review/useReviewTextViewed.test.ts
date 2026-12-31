// fix-r29. regression: review-text-viewed-twice (template, then llm): one event per surface per page view.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reviewTextViewStep, type ReviewTextView } from "./useReviewTextViewed";

const base: ReviewTextView = { enabled: true, surface: "review", source: "template", verified: false, pending: false };

describe("review_text_viewed: once, with the final source", () => {
  it("the coach's text, or a template that will not be replaced, is reported now", () => {
    assert.equal(reviewTextViewStep({ ...base, source: "llm", verified: true }, false), "report");
    assert.equal(reviewTextViewStep(base, false), "report");
  });

  it("the template waits while the coach's text is being written; the swap reports llm, once", () => {
    let reported = false;
    const sent: string[] = [];
    for (const view of [
      { ...base, pending: true },
      { ...base, pending: true },
      { ...base, source: "llm" as const, verified: true, pending: false },
      { ...base, source: "llm" as const, verified: true, pending: false },
    ]) {
      if (reviewTextViewStep(view, reported) === "report") {
        reported = true;
        sent.push(view.source);
      }
    }
    assert.deepEqual(sent, ["llm"]);
    assert.equal(reviewTextViewStep({ ...base, pending: true }, false), "wait", "leaving now reports the template");
  });

  it("nothing when disabled or already reported", () => {
    assert.equal(reviewTextViewStep({ ...base, enabled: false }, false), "none");
    assert.equal(reviewTextViewStep({ ...base, source: "llm" }, true), "none");
  });
});
