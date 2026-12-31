// ACCOUNT_PURGE's pure parts (phase-10 plan §8.12): stored step states read back with every step present, the web
// step paths of INT-P1, which settled step nulls which secret, and the per-step write. The step machine against
// Postgres and the fakes is account-purge.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PURGE_STEPS } from "@repo/domain/account/deletion-plan";
import { clearSecretStatement, normaliseSteps, POSTHOG_API_HOST_DEFAULT, webStepPath, writeStepStatement } from "./account-purge";

describe("account purge helpers", () => {
  it("reads stored steps with every step present (missing or malformed ones are pending)", () => {
    const steps = normaliseSteps({
      billing_cancel: { status: "done", attempts: 1, lastError: null, doneAt: "2026-12-02T00:00:00.000Z" },
      clerk_delete: { status: "weird" },
      r2_delete: "nope",
    });
    assert.deepEqual(Object.keys(steps), [...PURGE_STEPS]);
    assert.equal(steps.billing_cancel.status, "done");
    assert.equal(steps.clerk_delete.status, "pending");
    assert.equal(steps.r2_delete.status, "pending");
    assert.deepEqual(normaliseSteps(null).posthog_delete, { status: "pending", attempts: 0, lastError: null, doneAt: null });
  });

  it("reads a deletion opened before the billing provider move: a settled retired `<provider>_cancel` counts, else pending", () => {
    const settled = { status: "skipped", attempts: 0, lastError: null, doneAt: null };
    assert.equal(normaliseSteps({ previous_cancel: settled }).billing_cancel.status, "skipped");
    assert.equal(normaliseSteps({ previous_cancel: { ...settled, status: "done" } }).billing_cancel.status, "done");
    assert.equal(normaliseSteps({ previous_cancel: { ...settled, status: "pending" } }).billing_cancel.status, "pending");
    assert.equal(normaliseSteps({}).billing_cancel.status, "pending");
    // The current key always wins over a retired one.
    assert.equal(normaliseSteps({ previous_cancel: settled, billing_cancel: { ...settled, status: "pending" } }).billing_cancel.status, "pending");
    assert.deepEqual(Object.keys(normaliseSteps({ previous_cancel: settled })), [...PURGE_STEPS]);
  });

  it("names the web step routes of INT-P1", () => {
    assert.equal(webStepPath("cdel00000000000000000001", "billing_cancel"), "/api/internal/account-purge/cdel00000000000000000001/billing_cancel");
    assert.equal(webStepPath("cdel00000000000000000001", "clerk_delete"), "/api/internal/account-purge/cdel00000000000000000001/clerk_delete");
  });

  it("nulls the secret each worker step leaves behind, and nothing for the others", () => {
    assert.match(clearSecretStatement("d", "posthog_delete")!.text, /"posthogDistinctId" = NULL/);
    assert.match(clearSecretStatement("d", "confirmation_email")!.text, /"emailEnc" = NULL/);
    assert.match(clearSecretStatement("d", "lichess_revoke")!.text, /"lichessTokenEnc" = NULL/);
    assert.equal(clearSecretStatement("d", "r2_delete"), null);
    assert.equal(clearSecretStatement("d", "billing_cancel"), null, "the web nulls its own ids");
  });

  it("writes one step with jsonb_set and the row's lastError only on a failure", () => {
    const ok = writeStepStatement("d", "r2_delete", { status: "done", attempts: 1, lastError: null, doneAt: "t" });
    assert.match(ok.text, /jsonb_set/);
    assert.deepEqual(ok.values, ["d", "r2_delete", JSON.stringify({ status: "done", attempts: 1, lastError: null, doneAt: "t" }), null]);
    const bad = writeStepStatement("d", "posthog_delete", { status: "pending", attempts: 2, lastError: "posthog lookup answered 500", doneAt: null });
    assert.equal(bad.values[3], "posthog_delete: posthog lookup answered 500");
  });

  it("asks PostHog's app host (the persons API), never the ingestion host", () => {
    assert.equal(POSTHOG_API_HOST_DEFAULT, "https://us.posthog.com");
  });
});
