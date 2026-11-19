// Registry lint, P9 rows (phase-09 plan §12.2 `registry-lint.test.ts`, §11.2 "cache poisoning across users", §9.3).
// cache-tiers.test.ts proves the rules for every registered endpoint; this file pins the Phase 9 routes by name, so a
// P9 route that drops out of the registry, changes its auth, or moves to a cacheable tier fails here with its own row.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cacheTierOf, type EndpointDef } from "@repo/contracts/http/endpoint";
import { HTTP_ENDPOINTS } from "@repo/contracts/http/registry";
import { isPublicTier, lifetimesIn, tierHeaders } from "@/lib/api/cache";

const endpoints = Object.values(HTTP_ENDPOINTS) as EndpointDef[];
const find = (method: string, path: string) => endpoints.find((e) => e.method === method && e.path === path);

/** [method, path, auth, tier, the registry's collection purge tag]: plan §7.1 and §11.1. The per-code tag
 * (`challenge:<code>`, `share:<code>`) is added by the handler; challenges.contract.int.test.ts and
 * shared-positions.int.test.ts assert it on the response. */
const P9_ROWS: [string, string, string, string, string?][] = [
  ["POST", "/api/challenges", "member", "no-store"],
  ["GET", "/api/challenges/{code}", "public", "public-static", "challenges"],
  ["POST", "/api/challenges/{code}/accept", "member", "no-store"],
  ["POST", "/api/challenges/{code}/decline", "user", "no-store"],
  ["DELETE", "/api/challenges/{code}", "user", "no-store"],
  ["POST", "/api/shared-positions", "member", "no-store"],
  ["GET", "/api/shared-positions/{code}", "public", "public-static", "shared-positions"],
  ["DELETE", "/api/shared-positions/{code}", "user", "no-store"],
  ["GET", "/api/me/preferences", "user", "private-etag"],
  ["PATCH", "/api/me/preferences", "user", "no-store"],
  ["GET", "/api/socket-token", "user", "no-store"],
];

describe("registry lint: the Phase 9 routes", () => {
  for (const [method, path, auth, tier, tag] of P9_ROWS) {
    it(`${method} ${path}: auth ${auth}, ${tier}`, () => {
      const e = find(method, path);
      assert.ok(e, `${method} ${path} is registered`);
      assert.equal(e.auth, auth);
      assert.equal(cacheTierOf(e), tier);
      if (auth !== "public") assert.equal(isPublicTier(cacheTierOf(e)), false, "no public-* tier on a route that reads the session");
      const { maxAge, sMaxAge } = lifetimesIn(new Headers(tierHeaders(e)).get("cache-control"));
      if (auth !== "public") assert.ok((maxAge ?? 0) === 0 && sMaxAge === null, "a per-user response never carries max-age > 0 or s-maxage");
      if (tag) {
        assert.ok(e.publicStatic, "public-static settings");
        assert.ok(e.publicStatic.tags.includes(tag), `the collection purge tag ${tag}: ${JSON.stringify(e.publicStatic.tags)}`);
        assert.ok(e.publicStatic.sMaxAge > 0, "a CDN lifetime");
      }
    });
  }
});
