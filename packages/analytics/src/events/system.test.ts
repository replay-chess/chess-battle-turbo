import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FORBIDDEN_PROPERTY_NAMES } from "../pii";
import { systemEvents } from "./system";

const valid: { [K in keyof typeof systemEvents]: Record<string, unknown> } = {
  rate_limited_shown: { route_id: "openings.list", bucket: "openings:ip", retry_after_sec: 30, surface: "inline" },
  rate_limited_retry: { route_id: "openings.list", waited_sec: 31, result: "ok" },
  session_expired_shown: { source: "api_401", route_template: "/game/[gameId]" },
  session_expired_action: { action: "sign_in" },
  payment_banner_shown: { state: "banner" },
  payment_banner_cta: { state: "expired" },
  payment_banner_dismissed: {},
  payment_banner_undo: {},
  api_error_toast: { route_id: "billing.refresh", code: "internal", status: 500 },
  slow_request: {
    kind: "api",
    route: "/api/challenges/[id]/accept",
    method: "POST",
    cls: "challenge-write",
    phase: "no_headers",
    attempt: 2,
    hedged: true,
    hedge_won: true,
    outcome: "ok",
    duration_ms: 4380,
  },
  webhook_processed: { provider: "billing", type: "subscription.active", outcome: "duplicate", changed: false, lag_ms: 812 },
  billing_refreshed: { result: "changed", source: "activation" },
};

describe("system events", () => {
  for (const [name, schema] of Object.entries(systemEvents)) {
    const sample = valid[name as keyof typeof systemEvents];
    it(`${name} accepts its documented shape`, () => {
      const result = schema.safeParse(sample);
      assert.equal(result.success, true, result.success ? "" : String(result.error));
    });
    it(`${name} rejects extra keys`, () => {
      assert.equal(schema.safeParse({ ...sample, extra: 1 }).success, false);
    });
    it(`${name} declares no forbidden property`, () => {
      for (const key of Object.keys(schema.shape)) {
        assert.ok(!(FORBIDDEN_PROPERTY_NAMES as readonly string[]).includes(key), `${name}.${key}`);
      }
    });
  }

  it("route_template is a template, not a URL with a query or an email", () => {
    const s = systemEvents.session_expired_shown;
    assert.equal(s.safeParse({ source: "clerk", route_template: "/play?q=morphy" }).success, false);
    assert.equal(s.safeParse({ source: "clerk", route_template: "/u/a@b.co" }).success, false);
  });

  it("slow_request names a route template, never a concrete URL (fix-r3)", () => {
    const s = systemEvents.slow_request;
    assert.equal(s.safeParse({ ...valid.slow_request, route: "/api/me/search?q=kasparov" }).success, false);
    assert.equal(s.safeParse({ ...valid.slow_request, route: "/u/a@b.co" }).success, false);
    assert.equal(s.safeParse({ ...valid.slow_request, kind: "document", route: "/play", method: "GET", sw: true }).success, true);
  });

  it("webhook_processed names the category (billing | clerk), never a payment provider", () => {
    const s = systemEvents.webhook_processed;
    assert.equal(s.safeParse({ ...valid.webhook_processed, provider: "clerk" }).success, true);
    assert.equal(s.safeParse({ ...valid.webhook_processed, provider: "memory" }).success, false);
    assert.equal(s.safeParse({ ...valid.webhook_processed, provider: "effect" }).success, false);
  });

  it("status of api_error_toast is an HTTP error status", () => {
    const s = systemEvents.api_error_toast;
    assert.equal(s.safeParse({ ...valid.api_error_toast, status: 200 }).success, false);
  });
});
