// The `test-sw` hook's prod guard (lib/test-hooks/registry.ts proof; verify-2 security N4).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { testSwHookAllowed } from "./test-sw";

describe("test-sw hook guard", () => {
  it("never in a production or development build, even with the sink flag", () => {
    for (const appEnv of ["production", "dev", "development", undefined, "TEST", " test"]) {
      assert.equal(testSwHookAllowed(appEnv, "1"), false, String(appEnv));
    }
  });

  it("a test build only with the telemetry sink", () => {
    assert.equal(testSwHookAllowed("test", "1"), true);
    assert.equal(testSwHookAllowed("test", undefined), false);
    assert.equal(testSwHookAllowed("test", "0"), false);
  });
});
