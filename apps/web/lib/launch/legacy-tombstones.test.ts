// lib/launch/legacy-tombstones.ts (phase-13 plan §12.1 row legacy-tombstones, §5.5, §7.1 R4; interface check R10).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import {
  activeTombstones,
  GONE_MESSAGE,
  LEGACY_KEPT,
  LEGACY_NOT_FOUND,
  LEGACY_RETIRED_BY,
  LEGACY_TOMBSTONES,
  RELOAD_HEADER,
  isLegacyTombstone,
  legacyGoneResponse,
  tombstonesFor,
} from "./legacy-tombstones";
import { P13_PRODUCTION_ROLLOUT } from "@/lib/flags/registry/p13";

/** The §5.5 legacy calls of the live bundle (every one is either tombstoned or kept with a reason). */
const PLAN_LIST = [
  "/api/user/sync",
  "/api/user/email",
  "/api/chess/game-by-ref",
  "/api/chess/move",
  "/api/chess/game-state",
  "/api/chess/game-over",
  "/api/chess/create-game",
  "/api/chess/join",
  "/api/chess/cancel-game",
  "/api/chess/create-ai-game",
  "/api/matchmaking",
  "/api/analysis",
  "/api/legends/search",
  "/api/position",
  "/api/tournament",
];

describe("legacy tombstones", () => {
  it("every §5.5 prefix is exactly one of tombstoned, kept with a reason, or pinned to 404", () => {
    for (const p of PLAN_LIST) {
      const where = [LEGACY_TOMBSTONES.includes(p), Object.hasOwn(LEGACY_KEPT, p), Object.hasOwn(LEGACY_NOT_FOUND, p)];
      assert.equal(where.filter(Boolean).length, 1, `${p}: tombstoned/kept/404 = ${where.join("/")}`);
    }
    for (const p of [...LEGACY_TOMBSTONES, ...Object.keys(LEGACY_KEPT), ...Object.keys(LEGACY_NOT_FOUND)]) assert.ok(PLAN_LIST.includes(p), `${p} is not in §5.5`);
    assert.equal(isLegacyTombstone("/api/user/email/ann%40example.com"), false, "the PII route stays a plain 404 (security.spec.ts)");
    assert.ok(!LEGACY_TOMBSTONES.some((p) => p.startsWith("/api/subscription")), "/api/subscription is never tombstoned");
  });

  it("every tombstoned prefix matches, exactly and below it", () => {
    for (const p of LEGACY_TOMBSTONES) {
      assert.equal(isLegacyTombstone(p), true, p);
      assert.equal(isLegacyTombstone(`${p}/x`), true, `${p}/x`);
    }
  });

  it("with the whole §5.5 list (the full variant), every legacy shape matches", () => {
    for (const p of ["/api/tournament/abc/join", "/api/matchmaking/match-status", "/api/analysis/g1", "/api/position/p1", "/api/legends/search", "/api/chess/game-by-ref/r1", "/api/chess/move"]) {
      assert.equal(isLegacyTombstone(p, PLAN_LIST), true, p);
    }
  });

  it("new routes with similar names never match (whole segments only)", () => {
    for (const p of [
      "/api/me",
      "/api/me/games",
      "/api/games",
      "/api/games/g1",
      "/api/tournaments",
      "/api/tournaments/t1/join",
      "/api/review/r1",
      "/api/players/ann/games",
      "/api/accounts",
      "/api/positions/opera-game",
      "/api/legends",
      "/api/user/chess-com-profile",
      "/api/user/onboarding-skip",
      "/api/user/syncs",
      "/api/subscription",
      "/api/subscription/cancel",
      "/api/chess/create-ai-games",
    ]) {
      assert.equal(isLegacyTombstone(p), false, p);
      assert.equal(isLegacyTombstone(p, PLAN_LIST), false, `${p} (full list)`);
    }
  });

  it("answers 410 gone with no-store and x-rc-reload, in the error envelope", async () => {
    const res = legacyGoneResponse("req_123");
    assert.equal(res.status, 410);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get(RELOAD_HEADER), "1");
    assert.equal(res.headers.get("x-request-id"), "req_123");
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    const body = ErrorEnvelope.parse(await res.json());
    assert.deepEqual(body.error, { code: "gone", message: GONE_MESSAGE, requestId: "req_123" });
  });
});

describe("tombstones per launch variant (R10; verify-1 plan-completeness F2)", () => {
  const PROD = { NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_LAUNCH_EDGE: "on", LEARN_PUBLIC_V3: "on" };

  it("every retirement rule names a kept prefix and flags of some variant's rollout", () => {
    const all = new Set<string>(Object.values(P13_PRODUCTION_ROLLOUT).flat());
    for (const [prefix, r] of Object.entries(LEGACY_RETIRED_BY)) {
      assert.ok(prefix in LEGACY_KEPT, `${prefix} is not a kept prefix`);
      assert.ok(r.flags.length > 0);
      for (const f of r.flags) assert.ok(all.has(f), `${prefix}: ${f} is in no variant's rollout`);
    }
  });

  it("early in production: the legacy play, game, analysis and position prefixes answer 410; tournaments stay (no Phase 12)", () => {
    const list = activeTombstones({ ...PROD, RC_LAUNCH_VARIANT: "early" });
    for (const p of ["/api/chess/create-game", "/api/chess/cancel-game", "/api/chess/join", "/api/matchmaking", "/api/analysis", "/api/position"]) {
      assert.ok(isLegacyTombstone(`${p}/x`, list) || isLegacyTombstone(p, list), p);
    }
    for (const p of LEGACY_TOMBSTONES) assert.ok(list.includes(p), p);
    for (const p of ["/api/tournament", "/api/chess/move", "/api/legends/search"]) assert.ok(!list.includes(p), p);
  });

  it("game-by-ref: 410 for an old tab once game-v3 and play-hub-v3 retire its pages; the socket's v1 call (x-internal-token) passes (verify-1 re-run N10)", () => {
    const early = activeTombstones({ ...PROD, RC_LAUNCH_VARIANT: "early" });
    assert.ok(isLegacyTombstone("/api/chess/game-by-ref/cabc", early));
    assert.ok(isLegacyTombstone("/api/chess/game-by-ref/cabc", early, new Headers({ cookie: "__session=x" })), "an old tab");
    assert.ok(!isLegacyTombstone("/api/chess/game-by-ref/cabc", early, new Headers({ "x-internal-token": "t" })), "the socket server's v1 client");
    // the exception is only for its own prefix
    assert.ok(isLegacyTombstone("/api/user/sync", early, new Headers({ "x-internal-token": "t" })));
    // launch-a (no play hub): the legacy join page still calls it, so it stays
    assert.ok(!activeTombstones({ ...PROD, RC_LAUNCH_VARIANT: "launch-a" }).includes("/api/chess/game-by-ref"));
  });

  it("full adds /api/tournament; launch-a (no play hub, no Learn) keeps the play and position routes", () => {
    assert.ok(activeTombstones({ ...PROD, RC_LAUNCH_VARIANT: "full" }).includes("/api/tournament"));
    const a = activeTombstones({ ...PROD, RC_LAUNCH_VARIANT: "launch-a" });
    for (const p of ["/api/chess/create-game", "/api/chess/join", "/api/matchmaking", "/api/position"]) assert.ok(!a.includes(p), p);
    assert.ok(a.includes("/api/analysis"), "analysis-redirect is in every variant");
  });

  it("anywhere but a production launch-edge deployment: the base list only (dev, the e2e builds, switch off)", () => {
    assert.deepEqual(activeTombstones({ ...PROD, NEXT_PUBLIC_APP_ENV: "dev" }), LEGACY_TOMBSTONES);
    assert.deepEqual(activeTombstones({ ...PROD, NEXT_PUBLIC_APP_ENV: "test" }), LEGACY_TOMBSTONES);
    assert.deepEqual(activeTombstones({ ...PROD, NEXT_PUBLIC_LAUNCH_EDGE: "off" }), LEGACY_TOMBSTONES);
    // the legacy Learn copies still answer the public URLs while LEARN_PUBLIC_V3 is off: their prefixes stay
    const learnOff = activeTombstones({ ...PROD, LEARN_PUBLIC_V3: "off" });
    assert.ok(!learnOff.includes("/api/position") && !learnOff.includes("/api/chess/create-game"));
    assert.ok(learnOff.includes("/api/chess/join"));
    assert.deepEqual(tombstonesFor(new Set(), PROD), LEGACY_TOMBSTONES);
  });
});
