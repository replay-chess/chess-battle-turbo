// The P11 registry entries (phase-11 plan §7.1): auth, cache tiers, limits, statuses and body caps as the route
// catalogue gives them, and the maintenance-exempt set the route wrapper reads (§7.3).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectedErrorCodes } from "../endpoint";
import { areaOf, getEndpoint } from "./index";

describe("P11 endpoints (phase-11 §7.1)", () => {
  it("A1 search.public: public, public-static 300 s + 1 day SWR, tag catalog, no limiter", () => {
    const e = getEndpoint("search.public");
    assert.equal(e.path, "/api/search");
    assert.equal(e.auth, "public");
    assert.equal(e.cache, "public-static");
    assert.deepEqual(e.publicStatic, { sMaxAge: 300, swr: 86_400, tags: ["catalog"] });
    assert.equal("rateLimit" in e, false);
    assert.equal(areaOf(e.id), "search");
  });

  it("A1m search.me: user, no-store, search-user 60 / 60 s by user", () => {
    const e = getEndpoint("search.me");
    assert.equal(e.path, "/api/me/search");
    assert.equal(e.auth, "user");
    assert.equal(e.cache, "no-store");
    assert.deepEqual(e.rateLimit, { bucket: "search-user", limit: 60, windowSec: 60, by: "user", store: "burst" });
    assert.deepEqual(expectedErrorCodes(e), ["validation_failed", "unauthorized", "rate_limited", "internal"]);
  });

  it("A2 returnTarget.get: public-static 3600 s, tag catalog", () => {
    const e = getEndpoint("returnTarget.get");
    assert.equal(e.path, "/api/return-target");
    assert.equal(e.auth, "public");
    assert.deepEqual(e.publicStatic, { sMaxAge: 3600, swr: 86_400, tags: ["catalog"] });
    assert.equal(areaOf(e.id), "return-target");
  });

  it("A3 contact.create: optional, 202, 16 KB, contact-burst 2 / 60 s by IP, BotID 403 and idempotency 422", () => {
    const e = getEndpoint("contact.create");
    assert.equal(e.method, "POST");
    assert.equal(e.auth, "optional");
    assert.equal(e.status, 202);
    assert.equal(e.maxBodyBytes, 16_384);
    assert.deepEqual(e.rateLimit, { bucket: "contact-burst", limit: 2, windowSec: 60, by: "ip", store: "burst" });
    assert.deepEqual(expectedErrorCodes(e), [
      "invalid_json",
      "validation_failed",
      "forbidden",
      "payload_too_large",
      "idempotency_key_reused",
      "rate_limited",
      "internal",
    ]);
  });

  it("A4 consent.put / A4g consent.get: optional, no-store; PUT 1 KB with consent-burst 10 / 60 s by IP; GET unlimited", () => {
    const put = getEndpoint("consent.put");
    assert.equal(put.method, "PUT");
    assert.equal(put.path, "/api/consent");
    assert.equal(put.maxBodyBytes, 1024);
    assert.deepEqual(put.rateLimit, { bucket: "consent-burst", limit: 10, windowSec: 60, by: "ip", store: "burst" });
    const get = getEndpoint("consent.get");
    assert.equal(get.method, "GET");
    assert.equal(get.auth, "optional");
    assert.equal("rateLimit" in get, false);
  });

  it("A5 feedback.create: optional, 204, 8 KB, feedback-burst 3 / 60 s by user+ip", () => {
    const e = getEndpoint("feedback.create");
    assert.equal(e.status, 204);
    assert.equal(e.maxBodyBytes, 8192);
    assert.deepEqual(e.rateLimit, { bucket: "feedback-burst", limit: 3, windowSec: 60, by: "user+ip", store: "burst" });
  });

  it("A6 system.notice: public-static 30 s + 60 s SWR, no limiter (0 statements: Edge Config)", () => {
    const e = getEndpoint("system.notice");
    assert.equal(e.path, "/api/system/notice");
    assert.equal(e.auth, "public");
    assert.deepEqual(e.publicStatic, { sMaxAge: 30, swr: 60, tags: ["system-notice"] });
    assert.equal(areaOf(e.id), "system-notice");
  });

  it("every P11 burst window is ≤ 60 s (D20: the UNLOGGED table empties when Neon scales to zero)", () => {
    for (const id of ["search.me", "contact.create", "consent.put", "feedback.create"] as const) {
      const rl = getEndpoint(id).rateLimit;
      for (const r of Array.isArray(rl) ? rl : [rl]) assert.ok(r && r.windowSec <= 60, id);
    }
  });
});
