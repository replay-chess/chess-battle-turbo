// Phase 9 redirects and indexing headers (phase-09 plan §7.6, §12.2 `redirects.test.ts`; interface-check §0.3).
//
// The static rules are checked through Next's own machinery, not a re-implementation: the real `next.config.js`
// (with the Sentry/PWA/MDX wrappers, as `next start` loads it) → `loadCustomRoutes()` (validation + Next's internal
// trailing-slash rules) → `buildCustomRoute()` (the matcher the router builds) → `prepareDestination()` +
// `getRedirectStatus()`, which is exactly what `resolve-routes.js` runs for every request. The page-level 308s of
// `/queue` and `/challenge/new` (flag-gated, so they cannot be static rules) are checked through the pure target
// functions their pages hand to permanentRedirect(); `e2e/specs/play/legacy-redirects.spec.ts` sees the real HTTP 308s.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { before, describe, it } from "node:test";
import nextConfigModule from "../../next.config.js";
import { challengeNewTargetOf } from "../../app/(app)/challenge/new/target";
import { queueTargetOf } from "../../app/(app)/queue/target";

const require = createRequire(import.meta.url);
type Has = { type: string; key?: string; value?: string };
type CustomRoute = {
  source: string;
  destination?: string;
  permanent?: boolean;
  statusCode?: number;
  has?: Has[];
  missing?: Has[];
  headers?: { key: string; value: string }[];
  match: (pathname: string) => false | Record<string, string | string[]>;
};
const { default: loadCustomRoutes } = require("next/dist/lib/load-custom-routes") as {
  default: (config: unknown) => Promise<{ redirects: unknown[]; headers: unknown[] }>;
};
const { buildCustomRoute } = require("next/dist/server/lib/router-utils/filesystem") as {
  buildCustomRoute: (type: string, item: unknown, basePath?: string, caseSensitive?: boolean) => CustomRoute;
};
const { prepareDestination } = require("next/dist/shared/lib/router/utils/prepare-destination") as {
  prepareDestination: (args: { appendParamsToQuery: boolean; destination: string; params: object; query: object }) => {
    parsedDestination: { pathname?: string; query: Record<string, string | string[]> };
  };
};
const { getRedirectStatus } = require("next/dist/lib/redirect-status") as { getRedirectStatus: (route: object) => number };

let redirects: CustomRoute[] = [];
let headerRoutes: CustomRoute[] = [];

before(async () => {
  const exported = nextConfigModule as unknown;
  const config = (typeof exported === "function" ? await exported("phase-production-server", { defaultConfig: {} }) : exported) as Record<string, unknown>;
  const custom = await loadCustomRoutes({ basePath: "", trailingSlash: false, ...config });
  redirects = custom.redirects.map((r) => buildCustomRoute("redirect", r, ""));
  headerRoutes = custom.headers.map((h) => buildCustomRoute("header", h, ""));
});

/** What Next answers for a GET of `url` before any page runs: the first matching redirect, as resolve-routes does. */
function redirectOf(url: string): { status: number; location: string } | null {
  const parsed = new URL(url, "http://localhost");
  const query = Object.fromEntries(parsed.searchParams.entries());
  for (const route of redirects) {
    const params = route.match(parsed.pathname);
    if (!params || route.has || route.missing) continue;
    const { parsedDestination } = prepareDestination({ appendParamsToQuery: false, destination: route.destination!, params, query });
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(parsedDestination.query)) for (const x of Array.isArray(v) ? v : [v]) search.append(k, x);
    const qs = search.toString();
    return { status: getRedirectStatus(route), location: `${parsedDestination.pathname}${qs ? `?${qs}` : ""}` };
  }
  return null;
}

function headersOf(pathname: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const route of headerRoutes) {
    if (!route.match(pathname) || route.has || route.missing) continue;
    for (const h of route.headers ?? []) out[h.key.toLowerCase()] = h.value;
  }
  return out;
}

describe("P9 static redirects (config/redirects/p09.mjs)", () => {
  it("/play/queue → /play/online, 308, query kept", () => {
    assert.deepEqual(redirectOf("/play/queue"), { status: 308, location: "/play/online" });
    assert.deepEqual(redirectOf("/play/queue?tc=5%2B3&pos=legend"), { status: 308, location: "/play/online?tc=5%2B3&pos=legend" });
  });

  it("/play/friend (no code) → /play?tab=friend, 308, the opponent kept with its @", () => {
    assert.deepEqual(redirectOf("/play/friend"), { status: 308, location: "/play?tab=friend" });
    // Next merges the incoming query with the destination's (incoming keys first); the order carries no meaning.
    const r = redirectOf("/play/friend?opponent=%40martin_k");
    assert.equal(r?.status, 308);
    const location = new URL(r!.location, "http://localhost");
    assert.equal(location.pathname, "/play");
    assert.deepEqual([...location.searchParams].sort(), [["opponent", "@martin_k"], ["tab", "friend"]]);
    assert.match(r!.location, /[?&]opponent=%40martin_k(&|$)/);
  });

  it("never touches the share page, the hub or the queue screen themselves", () => {
    for (const path of ["/play/friend/SEEDAAA1", "/play", "/play/online", "/play?tab=friend", "/join/SEEDAAA1", "/s/seedshr1"]) {
      assert.equal(redirectOf(path), null, path);
    }
  });

  it("/queue and /challenge/new have no static rule (flag off keeps the legacy pages)", () => {
    assert.equal(redirectOf("/queue?time=300&increment=3"), null);
    assert.equal(redirectOf("/challenge/new"), null);
  });

  it("earlier phases' rules still answer as before", () => {
    assert.deepEqual(redirectOf("/try"), { status: 308, location: "/pricing" });
    assert.equal(redirectOf("/review")?.location, "/games");
  });
});

describe("P9 page-level 308 targets (play-hub-v3 on)", () => {
  it("/queue?time=300&increment=3&legend=x → /play/online?tc=5%2B3&pos=legend", () => {
    assert.equal(queueTargetOf({ time: "300", increment: "3", legend: "x" }), "/play/online?tc=5%2B3&pos=legend");
  });

  it("/challenge/new → /play?tab=friend, query kept", () => {
    assert.equal(challengeNewTargetOf({}), "/play?tab=friend");
    assert.equal(challengeNewTargetOf({ opponent: "@martin_k" }), "/play?tab=friend&opponent=%40martin_k");
  });
});

describe("X-Robots-Tag on challenge links and shared positions (§7.6, §11.3)", () => {
  it("/join/<code> and /s/<code> carry noindex", () => {
    for (const path of ["/join/SEEDAAA1", "/join/cm1abcdefghijklmnopqrstu", "/s/seedshr1"]) {
      assert.match(headersOf(path)["x-robots-tag"] ?? "", /\bnoindex\b/, path);
    }
  });

  it("their OG images stay indexable (link previews), and /play is untouched by the share rule", () => {
    assert.equal(headersOf("/og/challenge/SEEDAAA1")["x-robots-tag"], undefined);
    assert.equal(headersOf("/play")["x-robots-tag"], undefined);
  });
});
