// billing.dodo.latency_ms{call} (verify-1 M10): each seam method is timed under its name, on success and on failure;
// results and errors pass through unchanged.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { timedProviderApi } from "./timed-api";

describe("timedProviderApi", () => {
  it("records each call's latency and outcome; values and errors pass through", async () => {
    let t = 0;
    const seen: [string, number, boolean][] = [];
    const api = {
      async listPayments(id: string) {
        t += 120;
        return [id];
      },
      async changePlan() {
        t += 30;
        throw new Error("upstream 502");
      },
    };
    const timed = timedProviderApi(api, (call, ms, ok) => seen.push([call, ms, ok]), () => t);
    assert.deepEqual(await timed.listPayments("cus_1"), ["cus_1"]);
    await assert.rejects(() => timed.changePlan(), /upstream 502/);
    assert.deepEqual(seen, [
      ["listPayments", 120, true],
      ["changePlan", 30, false],
    ]);
  });
});
