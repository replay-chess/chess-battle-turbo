// Registry lint, P10 rows (phase-10 plan §7.1, §11.1-11.2; api-perf AP-03, AP-04, AP-11): every Phase 10 route pinned
// by method and path with its auth mode, cache tier and limits, so a route that drops out of the registry, gains a
// cacheable tier while reading the session, or loses its durable window fails here with its own row. registry.test.ts
// proves the generic rules for every entry; this file adds the P10 specifics.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BURST_MAX_WINDOW_SEC, cacheTierOf, endpointProblems, rateLimitsOf, type EndpointDef } from "../endpoint";
import { accountEndpoints, P10_LIMITS } from "./account";
import { HTTP_ENDPOINTS, REGISTRY_AREAS } from "./index";

type Row = [method: string, path: string, auth: string, tier: string, buckets: string[]];

/** §7.1, in table order. */
const P10_ROWS: Row[] = [
  ["GET", "/api/players/{username}", "public", "public-static", []],
  ["GET", "/api/players/{username}/rating-history", "public", "public-static", []],
  ["GET", "/api/players/{username}/games", "public", "public-static", []],
  ["GET", "/api/players/{username}/stats", "public", "public-static", []],
  ["GET", "/api/players/{username}/milestones", "public", "public-static", []],
  ["GET", "/api/players/search", "public", "public-static", ["player-search-ip"]],
  ["GET", "/api/players/{username}/me", "user", "no-store", ["player-viewer"]],
  ["GET", "/api/me/players/search", "user", "no-store", ["player-search"]],
  ["GET", "/api/me/rating-history", "user", "private-etag", []],
  ["GET", "/api/me/stats", "user", "private-etag", []],
  ["GET", "/api/me/milestones", "user", "private-etag", []],
  // Native 11 B4: the viewer's own profile page.
  ["GET", "/api/me/profile/overview", "user", "private-etag", []],
  ["GET", "/api/me/profile", "user", "no-store", []],
  ["PATCH", "/api/me/profile", "user", "no-store", ["profile-write"]],
  ["POST", "/api/me/avatar/upload-url", "user", "no-store", ["avatar"]],
  ["GET", "/api/usernames/availability", "user", "no-store", ["username"]],
  ["PATCH", "/api/me/username", "user", "no-store", ["account-danger"]],
  ["GET", "/api/me/push-subscriptions", "user", "no-store", []],
  ["POST", "/api/me/push-subscriptions", "user", "no-store", ["push"]],
  ["DELETE", "/api/me/push-subscriptions/{id}", "owner", "no-store", ["push"]],
  ["POST", "/api/me/push-subscriptions/{id}/test", "owner", "no-store", ["push-test"]],
  // Native push (docs/native R9) and the block list (11 B5).
  ["POST", "/api/me/push-devices", "user", "no-store", ["push"]],
  ["DELETE", "/api/me/push-devices", "user", "no-store", ["push-device-delete"]],
  ["GET", "/api/me/blocks", "user", "no-store", ["block-list"]],
  ["POST", "/api/email/unsubscribe", "public", "no-store", ["notify-token-ip"]],
  ["POST", "/api/push/clicked", "public", "no-store", ["notify-token-ip"]],
  ["POST", "/api/me/blocks", "user", "no-store", ["block"]],
  ["DELETE", "/api/me/blocks/{username}", "user", "no-store", ["block"]],
  ["POST", "/api/me/games/review-batch", "member", "no-store", ["review-batch"]],
  ["GET", "/api/me/games/export.pgn", "member", "no-store", ["export-pgn"]],
  ["POST", "/api/me/export", "user", "no-store", ["account-danger"]],
  ["GET", "/api/me/export", "user", "private-etag", []],
  ["GET", "/api/me/export/download", "user", "no-store", ["export-dl"]],
  ["GET", "/api/me/deletion-preview", "user", "no-store", []],
  ["DELETE", "/api/me", "user", "no-store", ["account-danger"]],
  ["GET", "/api/billing/membership", "user", "private-etag", []],
  ["GET", "/api/billing/details", "user", "no-store", []],
  ["GET", "/api/billing/invoices/{paymentId}", "owner", "no-store", ["invoice"]],
  ["POST", "/api/billing/portal", "user", "no-store", ["billing-action"]],
  ["POST", "/api/subscription/change-plan", "user", "no-store", ["billing-action"]],
  ["POST", "/api/subscription/change-plan/preview", "user", "no-store", ["billing-action"]],
  ["DELETE", "/api/subscription/change-plan", "user", "no-store", ["billing-action"]],
  ["POST", "/api/subscription/cancel", "user", "no-store", ["billing-action"]],
  ["POST", "/api/subscription/resume", "user", "no-store", ["billing-action"]],
  ["POST", "/api/subscription/pause", "user", "no-store", ["billing-action"]],
  ["POST", "/api/subscription/payment-method", "user", "no-store", ["billing-action"]],
  ["GET", "/api/customer-portal", "user", "no-store", ["billing-action"]],
  ["GET", "/api/profile/{referenceId}", "public", "public-static", []],
  ["POST", "/api/internal/account-purge/{deletionId}/{step}", "internal", "no-store", []],
  ["POST", "/api/internal/billing/pause-edge", "internal", "no-store", []],
  ["POST", "/api/internal/billing/customer-sync", "internal", "no-store", []],
];

const entries = Object.values(accountEndpoints) as EndpointDef[];

describe("registry lint: the Phase 10 routes", () => {
  it("the account area holds exactly the §7.1 rows", () => {
    assert.deepEqual(entries.map((e) => `${e.method} ${e.path}`).sort(), P10_ROWS.map(([m, p]) => `${m} ${p}`).sort());
    assert.equal(REGISTRY_AREAS.account, accountEndpoints);
  });

  for (const [method, path, auth, tier, buckets] of P10_ROWS) {
    it(`${method} ${path}: ${auth}, ${tier}${buckets.length ? `, ${buckets.join("+")}` : ""}`, () => {
      const e = entries.find((x) => x.method === method && x.path === path);
      assert.ok(e, "registered");
      assert.equal(e.auth, auth);
      assert.equal(cacheTierOf(e), tier);
      assert.deepEqual(rateLimitsOf(e).map((rl) => rl.bucket), buckets);
      assert.deepEqual(endpointProblems(e), []);
    });
  }

  it("cache-tier lint: no route that reads the session has a public tier; every public player read is tagged", () => {
    for (const e of entries) {
      const t = cacheTierOf(e);
      if (e.auth !== "public") assert.ok(!t.startsWith("public-"), `${e.id}: ${t} with auth ${e.auth}`);
      if (t === "public-static") {
        assert.ok(e.publicStatic && e.publicStatic.sMaxAge > 0, e.id);
        assert.ok(e.publicStatic.tags.length > 0, `${e.id}: a purge tag`);
        assert.equal(e.method, "GET", e.id);
      }
    }
    for (const id of ["players.get", "players.ratingHistory", "players.games", "players.stats", "players.milestones", "profile.alias"]) {
      const e = entries.find((x) => x.id === id)!;
      assert.deepEqual(e.publicStatic, { sMaxAge: 60, swr: 300, tags: ["players"] }, id);
    }
    assert.deepEqual(entries.find((x) => x.id === "players.search")!.publicStatic?.tags, ["player-search"]);
  });

  it("window lint: every window over 300 s is durable; the §7.1 bucket table", () => {
    for (const e of entries) {
      for (const rl of rateLimitsOf(e)) {
        if (rl.windowSec > BURST_MAX_WINDOW_SEC) assert.equal(rl.store, "durable", `${e.id} ${rl.bucket}`);
      }
    }
    const table = Object.fromEntries(Object.values(P10_LIMITS).map((rl) => [rl.bucket, `${rl.limit}/${rl.windowSec}${"store" in rl ? " durable" : ""}`]));
    assert.deepEqual(table, {
      "profile-write": "30/60",
      "player-viewer": "120/60",
      "player-search-ip": "30/60",
      "player-search": "30/60",
      avatar: "10/3600 durable",
      username: "30/60",
      push: "10/3600 durable",
      "push-device-delete": "30/3600 durable",
      "block-list": "60/60",
      "push-test": "5/3600 durable",
      block: "30/3600 durable",
      "review-batch": "10/3600 durable",
      "export-pgn": "20/3600 durable",
      "export-dl": "20/3600 durable",
      invoice: "30/3600 durable",
      "billing-action": "10/60",
      "account-danger": "5/3600 durable",
      "notify-token-ip": "60/60",
    });
  });

  it("GET purity: only the two registered exceptions declare side effects", () => {
    const withEffects = entries.filter((e) => e.sideEffects?.length).map((e) => [e.id, e.sideEffects]);
    assert.deepEqual(withEffects, [
      ["me.games.exportPgn", ["pgn_stream_log"]],
      ["customerPortal.get", ["portal_session"]],
    ]);
  });

  it("downloads and the deletion are no-store; the PDF and PGN are text bodies; aliases are deprecated", () => {
    for (const id of ["me.games.exportPgn", "billing.invoice"]) {
      const e = entries.find((x) => x.id === id)!;
      assert.equal(cacheTierOf(e), "no-store", id);
      assert.equal(e.responseFormat, "text", id);
    }
    for (const id of ["customerPortal.get", "profile.alias"]) assert.equal(entries.find((x) => x.id === id)!.deprecated, true, id);
    const del = entries.find((x) => x.id === "me.delete")!;
    assert.ok((del.errors ?? []).includes("reverification_required"));
    assert.equal(del.body, undefined, "P1's invariant: DELETE declares no body (the handler parses DeleteAccountBody)");
  });

  it("member-only P10 routes are exactly the two bulk game actions (§11.1)", () => {
    assert.deepEqual(entries.filter((e) => e.auth === "member").map((e) => e.id).sort(), ["me.games.exportPgn", "me.games.reviewBatch"]);
  });

  it("billing.refresh carries the optional membership view (BIL-15) and keeps P4's limit", () => {
    const refresh = HTTP_ENDPOINTS.find((e) => e.id === "billing.refresh")!;
    assert.ok(refresh.response && "shape" in refresh.response && "membership" in (refresh.response.shape as object));
    assert.deepEqual(refresh.rateLimit, { bucket: "billing-refresh", limit: 10, windowSec: 60, by: "user" });
  });
});
