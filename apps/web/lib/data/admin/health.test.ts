// ADM-11's probe round (FIX-1): concurrent reads share one round, so two signed GETs of the same second (the same HMAC,
// refused by the receiver as a replay) are never sent; the 15 s memo then serves the rest.
import "../../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("admin health probes", () => {
  it("two concurrent reads make one socket and one worker call; the memo answers the next", async () => {
    const { getAdminHealth, setHealthDeps } = await import("./health");
    let socket = 0;
    let worker = 0;
    const restore = setHealthDeps({
      socket: async () => {
        socket += 1;
        await new Promise((r) => setTimeout(r, 30));
        return { kind: "timeout" };
      },
      worker: async () => {
        worker += 1;
        return { kind: "timeout" };
      },
      medianWaitSec: async () => null,
      timeoutMs: () => 100,
      now: () => 1_000_000,
    });
    try {
      const [a, b] = await Promise.all([getAdminHealth(), getAdminHealth()]);
      assert.deepEqual([socket, worker], [1, 1], "one probe round for both reads");
      assert.equal(a, b);
      await getAdminHealth();
      assert.deepEqual([socket, worker], [1, 1], "the memo answers within 15 s");
    } finally {
      restore();
    }
  });
});
