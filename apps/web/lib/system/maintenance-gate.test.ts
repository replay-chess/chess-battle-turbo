// lib/system/maintenance-gate.ts (phase-11 plan §12.1 `maintenance-gate.test.ts`, §7.4 step 3): document vs API vs
// asset vs RSC; `active` + `all` rewrites `(app)` documents only; marketing/auth/offline/maintenance pass; admin bypass;
// `online` / `coach` / `import` notices leave pages up; Retry-After maths; the env fallback through a real getOps();
// every top-level `(app)` route is in the list.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { NextRequest } from "next/server";
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { GATED_PAGE_PREFIXES, isAdminClaims, isGatedPagePath, maintenanceGate, maintenanceGateDecision } from "./maintenance-gate";
import { getActiveNotice } from "./notice.server";
import { createOps } from "./ops";

const NOW = Date.parse("2026-11-20T13:45:00Z");
const ACTIVE: SystemNoticeV1 = {
  v: 1,
  id: "2026-11-20-db-move",
  mode: "active",
  startsAt: "2026-11-20T13:30:00Z",
  endsAt: "2026-11-20T14:00:00Z",
  message: "We’re moving games to faster servers.",
  affects: ["all"],
};
const DOC = { "sec-fetch-dest": "document", accept: "text/html" };

function req(path: string, headers: Record<string, string> = DOC, method = "GET") {
  return new NextRequest(new URL(path, "https://replay.test"), { method, headers });
}
const deps = (notice: SystemNoticeV1 | null) => ({ activeNotice: async () => notice, now: () => NOW });

describe("maintenanceGate", () => {
  test("active + all: an (app) document is rewritten to /maintenance with 503 and the headers", async () => {
    const res = await maintenanceGate(req("/home"), null, deps(ACTIVE));
    assert.ok(res);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("x-middleware-rewrite"), "https://replay.test/maintenance");
    assert.equal(res.headers.get("retry-after"), "900");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-rc-maintenance"), "1");
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    for (const p of ["/train/bank", "/game/abc123", "/onboarding", "/checkout/activating", "/settings/connected", "/play/", "/analysis"]) {
      assert.ok(await maintenanceGate(req(p), { md: { role: "USER" } }, deps(ACTIVE)), p);
    }
  });

  test("marketing, auth, system and unknown pages pass; segment boundaries hold", async () => {
    for (const p of ["/", "/pricing", "/sign-in", "/sign-up", "/about", "/offline", "/maintenance", "/too-many-requests", "/blog/x", "/playlist", "/homework", "/learn"]) {
      assert.equal(await maintenanceGate(req(p), null, deps(ACTIVE)), null, p);
    }
  });

  test("API calls, RSC fetches, prefetches, assets and POSTs are not documents", async () => {
    const cases: [string, Record<string, string>, string][] = [
      ["/home", { "sec-fetch-dest": "empty", accept: "*/*" }, "GET"],
      ["/home", { rsc: "1", "sec-fetch-dest": "empty" }, "GET"],
      ["/home", { "next-router-prefetch": "1" }, "GET"],
      ["/home", { "sec-fetch-dest": "image" }, "GET"],
      ["/home", DOC, "POST"],
    ];
    for (const [p, h, m] of cases) assert.equal(await maintenanceGate(req(p, h, m), null, deps(ACTIVE)), null, JSON.stringify(h) + m);
    // A client without Fetch Metadata (curl, an old browser) counts as a document.
    assert.ok(await maintenanceGate(req("/home", {}), null, deps(ACTIVE)));
    // A navigation the service worker forwards: Chromium sends `dest: empty` with `mode: navigate` (seen on the e2e build).
    const swNav = { "sec-fetch-dest": "empty", "sec-fetch-mode": "navigate", accept: "text/html,application/xhtml+xml" };
    assert.ok(await maintenanceGate(req("/games", swNav), { md: { role: "USER" } }, deps(ACTIVE)));
    assert.equal(await maintenanceGate(req("/games", { ...swNav, rsc: "1" }), null, deps(ACTIVE)), null);
    assert.equal(await maintenanceGate(req("/games", swNav, "POST"), null, deps(ACTIVE)), null);
    assert.equal(await maintenanceGate(req("/games", { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors", accept: "*/*" }), null, deps(ACTIVE)), null);
  });

  test("admin bypass; an area notice, a scheduled one, none: pages stay up and the notice is not read for non-gated paths", async () => {
    assert.equal(await maintenanceGate(req("/home"), { md: { role: "ADMIN", onboarded: true } }, deps(ACTIVE)), null);
    for (const affects of [["online"], ["coach"], ["import"], ["online", "coach"]] as SystemNoticeV1["affects"][]) {
      assert.equal(await maintenanceGate(req("/home"), null, deps({ ...ACTIVE, affects })), null, affects.join());
    }
    assert.equal(await maintenanceGate(req("/home"), null, deps({ ...ACTIVE, mode: "scheduled" })), null);
    assert.equal(await maintenanceGate(req("/home"), null, deps(null)), null);
    let reads = 0;
    await maintenanceGate(req("/about"), null, { activeNotice: async () => (reads++, ACTIVE), now: () => NOW });
    await maintenanceGate(req("/home", { rsc: "1" }), null, { activeNotice: async () => (reads++, ACTIVE), now: () => NOW });
    assert.equal(reads, 0);
  });

  test("Retry-After = max(60, seconds left); never negative past endsAt", () => {
    const input = { method: "GET", pathname: "/home", headers: new Headers(DOC), claims: null };
    assert.deepEqual(maintenanceGateDecision(input, ACTIVE, Date.parse("2026-11-20T13:59:50Z")), { retryAfterSec: 60 });
    assert.deepEqual(maintenanceGateDecision(input, ACTIVE, Date.parse("2026-11-20T15:00:00Z")), { retryAfterSec: 60 });
    assert.deepEqual(maintenanceGateDecision(input, ACTIVE, Date.parse("2026-11-20T13:00:00Z")), { retryAfterSec: 3600 });
  });

  test("env fallback through a real getOps(): MAINTENANCE_MODE=active gates; an invalid OPS_OVERRIDE is ignored", async () => {
    const make = (env: Record<string, string>) => {
      const { getOps } = createOps({
        env: () => env,
        now: () => NOW,
        readEdgeConfig: async () => {
          throw new Error("must not be read");
        },
        testHooksEnabled: (e) => e.ALLOW_TEST_HOOKS === "1",
        warn: () => undefined,
      });
      return { activeNotice: () => getActiveNotice({ ops: getOps, now: () => NOW }), now: () => NOW };
    };
    assert.ok(await maintenanceGate(req("/home"), null, make({ MAINTENANCE_MODE: "active" })));
    assert.equal(await maintenanceGate(req("/home"), null, make({ MAINTENANCE_MODE: "off" })), null);
    assert.equal(await maintenanceGate(req("/home"), null, make({ MAINTENANCE_MODE: "active", MAINTENANCE_AFFECTS: "import" })), null, "an area notice");
    assert.ok(await maintenanceGate(req("/home"), null, make({ MAINTENANCE_MODE: "active", OPS_OVERRIDE: "{not json", ALLOW_TEST_HOOKS: "1" })));
  });

  test("claims and the path list", () => {
    assert.equal(isAdminClaims({ md: { role: "ADMIN" } }), true);
    for (const c of [null, undefined, {}, { md: null }, { md: "ADMIN" }, { md: { role: "admin" } }]) assert.equal(isAdminClaims(c as never), false);
    assert.equal(isGatedPagePath("/join-tournament/x"), true);
    assert.equal(isGatedPagePath("/r/abc"), false);
    assert.equal(isGatedPagePath("/dev/throw"), false);
    // Every top-level route of the (app) group is gated (a new one must be added to GATED_PAGE_PREFIXES).
    const appDir = join(process.cwd(), "app", "(app)");
    const routes = readdirSync(appDir, { withFileTypes: true })
      // `dev`: the non-production demo/test routes (devRoutesEnabled()), never gated, so a QA run can reach them.
      .filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith("(") && d.name !== "dev")
      .map((d) => `/${d.name}`);
    assert.ok(routes.length > 10);
    // `/learn`: only its member part is gated (`/learn/lessons`); the other /learn pages are public (Phase 8).
    for (const r of routes.filter((x) => x !== "/learn")) assert.ok(GATED_PAGE_PREFIXES.includes(r), `${r} is missing from GATED_PAGE_PREFIXES`);
    assert.ok(GATED_PAGE_PREFIXES.includes("/learn/lessons"));
    assert.equal(isGatedPagePath("/learn/lessons/morphy-opera-game"), true);
    assert.equal(isGatedPagePath("/learn/openings"), false);
  });
});
