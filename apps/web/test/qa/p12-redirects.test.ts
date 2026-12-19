// Phase 12 redirects (phase-12 plan §4.0, D12-7; interface check D-A): `/tournaments/:slug` → `/t/:slug`, 307 on dev
// and test, 308 only when APP_ENV is "production"; matched with Next's own route compiler, after every earlier rule,
// and never touching the legacy list page, the legacy tournament and join pages or the admin URLs (those redirects are
// page-level, behind the flags).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
// The plain .mjs registry next.config.js imports (typed through its JSDoc).
import { allRedirects } from "../../config/redirects/index.mjs";
import { redirects as p12, tournamentRedirectsPermanent } from "../../config/redirects/p12.mjs";

const require = createRequire(import.meta.url);
type Redirect = { source: string; destination: string; permanent: boolean };
type CustomRoute = { source: string; destination?: string; match: (pathname: string) => false | Record<string, string | string[]> };
const { buildCustomRoute } = require("next/dist/server/lib/router-utils/filesystem") as {
  buildCustomRoute: (type: string, item: unknown, basePath?: string, caseSensitive?: boolean) => CustomRoute;
};
const { prepareDestination } = require("next/dist/shared/lib/router/utils/prepare-destination") as {
  prepareDestination: (args: { appendParamsToQuery: boolean; destination: string; params: object; query: object }) => {
    parsedDestination: { pathname?: string; query: Record<string, string | string[]> };
  };
};
const { getRedirectStatus } = require("next/dist/lib/redirect-status") as { getRedirectStatus: (route: object) => number };

/** The first matching rule's answer, as Next's resolve-routes computes it (host rules need a Host, so they never match). */
function redirectOf(env: Record<string, string | undefined>, url: string): { status: number; location: string } | null {
  const parsed = new URL(url, "http://localhost");
  const query = Object.fromEntries(parsed.searchParams.entries());
  for (const r of allRedirects(env) as (Redirect & { has?: unknown })[]) {
    if (r.has) continue;
    const route = buildCustomRoute("redirect", r, "");
    const params = route.match(parsed.pathname);
    if (!params) continue;
    const { parsedDestination } = prepareDestination({ appendParamsToQuery: false, destination: r.destination, params, query });
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(parsedDestination.query)) for (const x of Array.isArray(v) ? v : [v]) search.append(k, x);
    const qs = search.toString();
    return { status: getRedirectStatus(r), location: `${parsedDestination.pathname}${qs ? `?${qs}` : ""}` };
  }
  return null;
}

describe("P12 redirects (config/redirects/p12.mjs)", () => {
  it("/tournaments/:slug → /t/:slug: 307 on dev, test and local, 308 in production; the query is kept", () => {
    for (const APP_ENV of ["dev", "test", undefined, "preview"]) {
      assert.deepEqual(redirectOf({ APP_ENV }, "/tournaments/sunday-fischer-cup-7q2"), { status: 307, location: "/t/sunday-fischer-cup-7q2" }, String(APP_ENV));
    }
    assert.deepEqual(redirectOf({ APP_ENV: "production" }, "/tournaments/sunday-fischer-cup-7q2?view=board"), {
      status: 308,
      location: "/t/sunday-fischer-cup-7q2?view=board",
    });
    assert.equal(tournamentRedirectsPermanent({ APP_ENV: "production" }), true);
    assert.equal(tournamentRedirectsPermanent({ APP_ENV: "Production" }), false, "exactly 'production'");
  });

  it("is the only P12 rule; it runs after P0-P10's rules and before P11's switch-on rule", () => {
    assert.deepEqual(p12({ APP_ENV: "dev" }), [{ source: "/tournaments/:slug", destination: "/t/:slug", permanent: false }]);
    const off = allRedirects({ APP_ENV: "dev" }) as Redirect[];
    assert.equal(off.at(-1)?.source, "/tournaments/:slug", "the last rule while P11's switch is off");
    assert.equal(off.filter((r) => r.destination.startsWith("/t/")).length, 1);
    const on = allRedirects({ APP_ENV: "dev", NEXT_PUBLIC_PUBLIC_V3: "on" }) as Redirect[];
    assert.deepEqual(on.slice(-2).map((r) => r.source), ["/tournaments/:slug", "/docs/api"]);
  });

  it("never touches the legacy pages, the new pages or the admin URLs (their redirects are page-level, behind the flags)", () => {
    for (const path of [
      "/tournaments",
      "/tournaments/",
      "/tournament/cm3k9x2p10007slzpqa8hd4fe",
      "/join-tournament/7Q2KX9MD",
      "/t/sunday-fischer-cup-7q2",
      "/t/sunday-fischer-cup-7q2/join",
      "/admin/chess-positions",
      "/admin/tournaments/create",
    ]) {
      assert.equal(redirectOf({ APP_ENV: "dev" }, path), null, path);
    }
    // A deeper path is not a tournament slug.
    assert.equal(redirectOf({ APP_ENV: "dev" }, "/tournaments/sunday-fischer-cup-7q2/extra"), null);
  });
});
