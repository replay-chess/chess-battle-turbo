// importSentry (ci-resume 2026-12-24): under tsx the CommonJS SDK's functions are only on `default`, and a call on the
// raw namespace threw in the middle of provisionUser (the CI integration run's account-created suite).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importSentry, sentrySdkOf, type SentrySdk } from "./import";

describe("importSentry", () => {
  it("returns the SDK functions here, where the raw dynamic import does not carry them", async () => {
    const sdk = await importSentry();
    for (const fn of ["addBreadcrumb", "captureMessage", "captureException", "captureCheckIn", "withScope"] as const) {
      assert.equal(typeof sdk[fn], "function", fn);
    }
  });

  it("sentrySdkOf keeps a full namespace (the bundler's) and unwraps a bare CommonJS one", () => {
    const fns = { captureMessage: () => "id", addBreadcrumb: () => undefined };
    const bundled = fns as unknown as SentrySdk;
    assert.equal(sentrySdkOf(bundled), bundled);
    const bare = { default: fns } as unknown as SentrySdk;
    assert.equal(sentrySdkOf(bare), fns);
    const empty = {} as SentrySdk;
    assert.equal(sentrySdkOf(empty), empty, "nothing to unwrap: the namespace itself");
  });
});
