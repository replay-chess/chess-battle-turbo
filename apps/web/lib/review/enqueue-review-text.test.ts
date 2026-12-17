// The review page's lazy REVIEW_TEXT enqueue, pure parts (phase-07 plan §5.6, D24): what counts as a prefetch (a
// prefetch never enqueues), when text is due, the job statement (kind, dedupe key, payload, priority, conflict policy),
// and the page wiring: the one enqueue call sits behind the `review-llm-text` flag and the prefetch check, inside
// after(). The statements run against Postgres in enqueue-review-text.int.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { JOB_PRIORITY, ReviewTextPayloadV1 } from "@repo/contracts/internal/jobs";
import {
  isPrefetchRequest,
  needsReviewText,
  REVIEW_TEXT_PROMPT_VERSION,
  REVIEW_TEXT_TEMPLATE_RETRY_MS,
  reviewTextDecision,
  reviewTextDue,
  reviewTextJobSql,
  type ReviewTextTarget,
} from "./enqueue-review-text";

const here = path.dirname(fileURLToPath(import.meta.url));
const h = (entries: Record<string, string>) => new Headers(entries);

describe("enqueue-review-text", () => {
  it("prefetches never enqueue: Next-Router-Prefetch, Purpose and Sec-Purpose", () => {
    assert.equal(isPrefetchRequest(h({ "next-router-prefetch": "1" })), true);
    assert.equal(isPrefetchRequest(h({ purpose: "prefetch" })), true);
    assert.equal(isPrefetchRequest(h({ Purpose: "Prefetch" })), true);
    assert.equal(isPrefetchRequest(h({ "sec-purpose": "prefetch;prerender" })), true);
    assert.equal(isPrefetchRequest(h({})), false);
    assert.equal(isPrefetchRequest(h({ "next-router-state-tree": "x", rsc: "1" })), false, "a soft navigation is a render");
  });

  const target = (over: Partial<ReviewTextTarget> = {}): ReviewTextTarget => ({
    gameId: 41n,
    color: "w",
    userId: 7n,
    analysisStatus: "DONE",
    hasContent: true,
    textStatus: "TEMPLATE",
    promptVersion: null,
    textUpdatedAt: null,
    ...over,
  });

  const now = new Date("2026-11-18T12:00:00Z");
  const open = { now, breakerTripped: false };

  it("text is due for P3's template or an older prompt; never before the analysis or for written text at this version", () => {
    assert.equal(reviewTextDue(target(), open), "version");
    assert.equal(needsReviewText(target({ textStatus: "READY", promptVersion: REVIEW_TEXT_PROMPT_VERSION - 1 }), open), true, "an older prompt");
    // Round 9 item K: with the model text off, an older text is still due, as the server's (no model call).
    assert.equal(reviewTextDue(target({ textStatus: "READY", promptVersion: REVIEW_TEXT_PROMPT_VERSION - 1 }), { ...open, serverOnly: true }), "server");
    assert.equal(reviewTextDue(target({ textStatus: "TEMPLATE", promptVersion: REVIEW_TEXT_PROMPT_VERSION }), { ...open, serverOnly: true }), false);
    // Round 9 follow-up 3: the server's COMPOSED text is never re-written by the server, and waits for the model's like a
    // gate template when the model is on.
    assert.equal(reviewTextDue(target({ textStatus: "COMPOSED", promptVersion: REVIEW_TEXT_PROMPT_VERSION }), { ...open, serverOnly: true }), false);
    assert.equal(reviewTextDue(target({ textStatus: "COMPOSED", promptVersion: REVIEW_TEXT_PROMPT_VERSION, textUpdatedAt: new Date(0).toISOString() } as never), open), "template_retry");
    assert.equal(needsReviewText(target({ textStatus: "FALLBACK", promptVersion: 0 }), open), true);
    assert.equal(needsReviewText(target({ textStatus: "READY", promptVersion: REVIEW_TEXT_PROMPT_VERSION }), open), false);
    assert.equal(needsReviewText(target({ textStatus: "FALLBACK", promptVersion: REVIEW_TEXT_PROMPT_VERSION }), open), false, "a terminal fallback");
    assert.equal(needsReviewText(target({ analysisStatus: "RUNNING" }), open), false);
    assert.equal(needsReviewText(target({ hasContent: false }), open), false);
  });

  it("D24 rule 1: PENDING is due, and a gate TEMPLATE at the current version is retried once the window passed and the breaker is clear", () => {
    assert.equal(reviewTextDue(target({ textStatus: "PENDING", promptVersion: REVIEW_TEXT_PROMPT_VERSION }), open), "pending");
    const gate = (agoMs: number) =>
      target({ textStatus: "TEMPLATE", promptVersion: REVIEW_TEXT_PROMPT_VERSION, textUpdatedAt: new Date(now.getTime() - agoMs) });
    assert.equal(reviewTextDue(gate(REVIEW_TEXT_TEMPLATE_RETRY_MS), open), "template_retry", "a breaker day or REVIEW_LLM_TEXT=off is not permanent");
    assert.equal(reviewTextDue(gate(3 * 86_400_000), open), "template_retry");
    assert.equal(reviewTextDue(gate(REVIEW_TEXT_TEMPLATE_RETRY_MS - 1), open), false, "not re-queued on every open");
    assert.equal(reviewTextDue(gate(3 * 86_400_000), { now, breakerTripped: true }), false, "never while the breaker is tripped");
    assert.equal(reviewTextDue(target({ textStatus: "TEMPLATE", promptVersion: REVIEW_TEXT_PROMPT_VERSION, textUpdatedAt: null }), open), "template_retry");
  });

  it("not due while this side's job at this version is terminal and would not be revived (no job would run behind \"writing…\")", () => {
    const pv = REVIEW_TEXT_PROMPT_VERSION;
    // The job ran but could not write (re-analysed under it, or too large): DONE, the text still at an older version.
    assert.equal(reviewTextDue(target({ jobStatus: "DONE" }), open), false);
    assert.equal(reviewTextDue(target({ jobStatus: "FAILED" }), open), false);
    assert.equal(reviewTextDue(target({ textStatus: "PENDING", promptVersion: pv, jobStatus: "CANCELLED" }), open), false);
    // A live job (or none yet) keeps the text due: the enqueue raises it.
    assert.equal(reviewTextDue(target({ jobStatus: "QUEUED" }), open), "version");
    assert.equal(reviewTextDue(target({ jobStatus: "RUNNING" }), open), "version");
    assert.equal(reviewTextDue(target({ jobStatus: null }), open), "version");
    // A gate TEMPLATE's DONE row is revived; a FAILED one is not.
    const gate = { textStatus: "TEMPLATE", promptVersion: pv, textUpdatedAt: new Date(now.getTime() - 2 * REVIEW_TEXT_TEMPLATE_RETRY_MS) };
    assert.equal(reviewTextDue(target({ ...gate, jobStatus: "DONE" }), open), "template_retry");
    assert.equal(reviewTextDue(target({ ...gate, jobStatus: "FAILED" }), open), false);
  });

  it("a breaker read that fails counts as tripped: a gate TEMPLATE past the window is not re-queued (fail closed)", async () => {
    const gateRow = target({ textStatus: "TEMPLATE", promptVersion: REVIEW_TEXT_PROMPT_VERSION, textUpdatedAt: new Date(now.getTime() - 2 * REVIEW_TEXT_TEMPLATE_RETRY_MS) });
    const db = { $queryRaw: async () => [gateRow] } as unknown as Parameters<typeof reviewTextDecision>[0];
    const failing = await reviewTextDecision(db, { viewerId: 7n, ref: "cref" }, { now, breakerTripped: () => Promise.reject(new Error("breaker read failed")) });
    assert.equal(failing.due, false);
    const clear = await reviewTextDecision(db, { viewerId: 7n, ref: "cref" }, { now, breakerTripped: async () => false });
    assert.equal(clear.due, "template_retry", "the same row with a clear breaker is due");
  });

  it("FIX-3 B1/S3 + round 8: over the member's review-text budget only the server's own text is due (day, month or cost); under it the rules stand", () => {
    const limits = { perDay: 2, perMonth: 10, costMicroUsdPerMonth: 5_000 };
    const due = (textBudget: ReviewTextTarget["textBudget"]) => reviewTextDue(target({ textBudget }), { ...open, limits });
    assert.equal(due({ dayTexts: 1, monthTexts: 9, monthCostMicroUsd: 4_999 }), "version");
    assert.equal(due(null), "version", "no budget row yet");
    // (Round 8, run 6: an older version over the budget is rewritten by the server alone: llm:false, no model call.)
    assert.equal(due({ dayTexts: 2, monthTexts: 2, monthCostMicroUsd: 0 }), "server", "the day cap");
    assert.equal(due({ dayTexts: 0, monthTexts: 10, monthCostMicroUsd: 0 }), "server", "the month cap");
    assert.equal(due('{"dayTexts":0,"monthTexts":0,"monthCostMicroUsd":5000}'), "server", "the cost cap (JSON text from the driver)");
    const gate = target({ textStatus: "TEMPLATE", promptVersion: REVIEW_TEXT_PROMPT_VERSION, textUpdatedAt: new Date(0), jobStatus: "DONE" });
    assert.equal(reviewTextDue({ ...gate, textBudget: { dayTexts: 2, monthTexts: 2, monthCostMicroUsd: 0 } }, { ...open, limits }), false, "a capped gate TEMPLATE waits");
    assert.equal(reviewTextDue(gate, { ...open, limits }), "template_retry");
  });

  it("the job: REVIEW_TEXT, the dedupe key, a contract payload, USER_OPENED, the raise policy", () => {
    const sql = reviewTextJobSql({ gameId: 41n, color: "b", userId: 7n }, { priority: JOB_PRIORITY.USER_OPENED, llm: true });
    assert.match(sql.text, /INSERT INTO jobs/);
    assert.match(sql.text, /ON CONFLICT \("dedupeKey"\) DO UPDATE SET/);
    assert.ok(sql.values.includes("REVIEW_TEXT"));
    assert.ok(sql.values.includes(`review_text:41:b:v${REVIEW_TEXT_PROMPT_VERSION}`));
    assert.ok(sql.values.includes(JOB_PRIORITY.USER_OPENED));
    const payload = sql.values.find((v) => typeof v === "string" && v.startsWith("{")) as string;
    assert.deepEqual(ReviewTextPayloadV1.parse(JSON.parse(payload)), { v: 1, gameId: "41", color: "b", promptVersion: REVIEW_TEXT_PROMPT_VERSION, llm: true });
    assert.doesNotMatch(sql.text, /jobs\.status = 'DONE'/, "a DONE row stays DONE");
    const revive = reviewTextJobSql({ gameId: 41n, color: "b", userId: 7n }, { priority: JOB_PRIORITY.USER_OPENED, llm: true, reviveDone: true });
    assert.match(revive.text, /jobs\.status = 'DONE'/, "a gate TEMPLATE's DONE row is revived");
  });

  it("the review page enqueues behind the prefetch check, inside after(); with the flag off only the server's text (round 9 item K)", () => {
    const page = readFileSync(path.join(here, "../../app/(app)/review/[ref]/page.tsx"), "utf8");
    assert.equal(page.match(/enqueueReviewTextFor\(/g)?.length, 1, "one call");
    assert.match(page, /const llmText = flags\["review-llm-text"\] === true;/);
    assert.match(page, /const wantsText = !isPrefetchRequest\(await headers\(\)\);/);
    assert.match(page, /wantsText\s*\?\s*reviewTextDecision\([\s\S]*?serverOnly: !llmText \}/);
    assert.match(page, /if \(decision\?\.due\) \{[\s\S]*after\(\(\) => enqueueReviewTextFor\(rawDb\(prisma\), decision\)/);
    const read = readFileSync(path.join(here, "../services/analysis/read.ts"), "utf8");
    assert.ok(!read.includes("enqueueReviewText"), "the A1 JSON GET never enqueues");
  });
});
