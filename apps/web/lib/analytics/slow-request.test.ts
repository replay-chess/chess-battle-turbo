// `slow_request` (fix-r3, lost-request diagnostics): the page-load reading (./slow-document.ts), the /api template that
// never carries an id, and the `mwt` reach (lib/api/request-policy.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { systemEvents } from "@repo/analytics";
import { reachMsOf } from "@/lib/api/request-policy";
import { slowDocumentOf } from "./slow-document";
import { apiRouteTemplateOf } from "./system-events";

const nav = (o: Partial<{ startTime: number; requestStart: number; responseStart: number; responseEnd: number; workerStart: number; serverTiming: { name: string; description: string }[] }>) => ({
  startTime: 0,
  requestStart: 2,
  responseStart: 300,
  responseEnd: 600,
  workerStart: 0,
  serverTiming: [],
  ...o,
});

describe("slow page loads", () => {
  it("a fast load is not reported; the phase at the mark tells a missing first byte from a slow body", () => {
    assert.equal(slowDocumentOf(nav({}), 5_000), null);
    assert.deepEqual(slowDocumentOf(nav({ responseStart: 10_768, responseEnd: 10_900, workerStart: 1 }), 5_000), {
      phase: "no_headers",
      durationMs: 10_900,
      sw: true,
      reachMs: null,
    });
    assert.equal(slowDocumentOf(nav({ responseStart: 400, responseEnd: 19_297 }), 5_000)?.phase, "body_pending");
    assert.equal(slowDocumentOf(undefined, 5_000), null);
  });

  it("reach: the middleware saw the request 10.7 s after it left (lost on the way), from the mwt entry", () => {
    const origin = 1_733_300_000_000;
    const slow = slowDocumentOf(
      nav({ requestStart: 2, responseStart: 10_768, responseEnd: 10_800, serverTiming: [{ name: "mwt", description: String(origin + 10_700) }] }),
      5_000,
      origin,
    );
    assert.equal(slow?.reachMs, 10_698);
  });
});

describe("api route template and reach", () => {
  it("ids, codes and refs become [id]; registered static segments stay", () => {
    assert.equal(apiRouteTemplateOf("/api/challenges/AB12CD34/accept"), "/api/challenges/[id]/accept");
    assert.equal(apiRouteTemplateOf("/api/challenges/AB12CD34"), "/api/challenges/[id]");
    assert.equal(apiRouteTemplateOf("/api/me/search?q=kasparov"), "/api/me/search");
    assert.equal(apiRouteTemplateOf("/api/games/cmx8rqqn0yluls6jzpzs7n9br"), "/api/games/[id]");
    assert.equal(apiRouteTemplateOf("/api/players/somebody"), "/api/players/[id]");
    for (const route of ["/api/challenges/[id]/accept", "/api/me/search", "/api/games/[id]"]) {
      const ok = systemEvents.slow_request.safeParse({
        kind: "api",
        route,
        method: "GET",
        cls: "read",
        phase: "no_headers",
        attempt: 1,
        hedged: false,
        hedge_won: false,
        outcome: "timeout",
        duration_ms: 8_004,
        reach_ms: 12,
      });
      assert.equal(ok.success, true, route);
    }
  });

  it("reachMsOf reads the mwt entry next to the others", () => {
    assert.equal(reachMsOf('mw;dur=4, mwt;desc="1733300010700", mwlag;dur=671', 1_733_300_000_000), 10_700);
    assert.equal(reachMsOf("mw;dur=4", 1), null);
    assert.equal(reachMsOf(null, 1), null);
  });
});
