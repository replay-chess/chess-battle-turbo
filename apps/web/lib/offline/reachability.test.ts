// regression: offline-page-health-503 (staging pass 8-9-11 M2): /api/health answering 503 kept an online device on
// "You're Offline · Retrying" for 20 s. Any HTTP answer means the connection is back; only a failed fetch does not.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { probeReachability, reachabilityOf, wasOfflineAtOpen } from "./reachability";

const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("the /offline page's probe", () => {
  it("a healthy envelope is healthy; a 503 or any other answer is a server error, not offline", async () => {
    assert.equal(await probeReachability(answer(200, { data: { ok: true } })), "healthy");
    assert.equal(await probeReachability(answer(503, { error: { code: "unavailable" } })), "server_error");
    assert.equal(await probeReachability((async () => new Response("<html>portal</html>", { status: 200 })) as unknown as typeof fetch), "server_error");
    assert.equal(reachabilityOf(200, { data: { ok: false } }), "server_error");
  });

  it("a fetch that fails is unreachable", async () => {
    assert.equal(await probeReachability((async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch), "unreachable");
  });
});

describe("offline_back_online needs an offline period (fix-r29)", () => {
  it("regression: back-online-without-offline: /offline opened while online has not been offline", () => {
    assert.equal(wasOfflineAtOpen(true, "/offline"), false);
    assert.equal(wasOfflineAtOpen(false, "/offline"), true);
    // The worker served the offline document for a page it could not fetch: that is a failure.
    assert.equal(wasOfflineAtOpen(true, "/home"), true);
  });
});
