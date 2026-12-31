// billing.provider.latency_ms{call} (verify-1 M10): each provider call is timed under its name, on success and on
// failure; results and errors pass through unchanged; pure methods stay synchronous and untimed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BillingProvider } from "./providers/types";
import { timedBillingProvider, timedProviderApi } from "./timed-api";

describe("timedProviderApi", () => {
  it("records each call's latency and outcome; values and errors pass through", async () => {
    let t = 0;
    const seen: [string, number, boolean][] = [];
    const api = {
      async listOrders(id: string) {
        t += 120;
        return [id];
      },
      async changePlan() {
        t += 30;
        throw new Error("upstream 502");
      },
    };
    const timed = timedProviderApi(api, (call, ms, ok) => seen.push([call, ms, ok]), () => t);
    assert.deepEqual(await timed.listOrders("cus_1"), ["cus_1"]);
    await assert.rejects(() => timed.changePlan(), /upstream 502/);
    assert.deepEqual(seen, [
      ["listOrders", 120, true],
      ["changePlan", 30, false],
    ]);
  });

  it("timedBillingProvider times the network calls only and is idempotent", async () => {
    const seen: string[] = [];
    const provider = {
      info: { id: "memory" },
      productKeyOf: (id: string | null) => (id === "p_m" ? "monthly" : null),
      async retrieveSubscription(id: string) {
        return { subscriptionId: id };
      },
    } as unknown as BillingProvider;
    const timed = timedBillingProvider(provider, (call) => seen.push(call), () => 0);
    assert.equal(timed.productKeyOf("p_m"), "monthly", "a pure method stays synchronous");
    assert.equal(timed.info.id, "memory");
    assert.deepEqual(await timed.retrieveSubscription("sub_1"), { subscriptionId: "sub_1" });
    assert.deepEqual(seen, ["retrieveSubscription"]);
    assert.equal(timedBillingProvider(timed, () => seen.push("again")), timed);
  });
});
