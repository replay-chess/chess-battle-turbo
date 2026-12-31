// The worker mock (plan §12.2): every fault mode reaches the outcome REVIEW_TEXT handles.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { createMockTextClient } from "./mock";
import { LlmError, WORKER_MOCK_FAULTS, type WorkerMockFault } from "./openrouter";

const Schema = z.object({ summary: z.array(z.string()).min(2) });
const ANSWER = { summary: ["You were better after the opening.", "The game turned on move 19."] };
const llm = createMockTextClient();
const run = (fault: WorkerMockFault) =>
  llm.completeJson({ system: "rules", messages: [{ role: "user", content: "facts" }], schema: Schema, schemaName: "review_text", mock: { answer: ANSWER, fault } });

describe("worker mock LLM", () => {
  it("normal: the answer, validated, with usage and a mock cost", async () => {
    const r = await run("normal");
    assert.deepEqual([r.outcome, r.value, r.provider, r.model], ["ok", ANSWER, "mock", "mock"]);
    assert.ok(r.usage.promptTokens > 0 && r.cost.microUsd > 0 && r.cost.source === "price");
  });

  it("each fault mode gives its outcome", async () => {
    assert.equal((await run("invalid_json")).outcome, "invalid_json");
    const mismatch = await run("schema_mismatch");
    assert.equal(mismatch.outcome, "schema_mismatch");
    assert.ok(mismatch.issues.length > 0);
    assert.deepEqual([(await run("refusal")).outcome, (await run("refusal")).refusalCategory], ["refusal", "content_filter"]);
    assert.equal((await run("max_tokens")).outcome, "max_tokens");
    const fenced = await run("no_structured");
    assert.deepEqual([fenced.outcome, fenced.value, fenced.capabilityFallbacks], ["ok", ANSWER, ["structured_output"]]);
    await assert.rejects(run("llm_down"), (e: unknown) => e instanceof LlmError && e.kind === "upstream" && e.retryable);
    assert.equal(WORKER_MOCK_FAULTS.length, 7);
  });
});
