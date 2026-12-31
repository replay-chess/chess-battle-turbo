// The Sentry client route manifest exclusion (config/build/sentry-route-manifest.mjs, phase-10 INTEGRATE-4): on this
// app's real routes, every path names its transaction exactly as with the /dev + /legacy-only exclusion, through
// Sentry's own filter (withSentryConfig) and its own client parameterisation; static routes a dynamic pattern would
// swallow stay listed; dynamic and ISR routes are untouched; the manifest gets smaller.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  NEVER_NAMED,
  appRouteManifestExclude,
  loadSentryRouteManifest,
  sentryRouteExclude,
} from "../config/build/sentry-route-manifest.mjs";

type Manifest = {
  staticRoutes: { path: string }[];
  dynamicRoutes: { path: string; regex?: string; paramNames?: string[]; hasOptionalPrefix?: boolean }[];
  isrRoutes: string[];
};
type Exclude = RegExp[] | ((route: string) => boolean);

const require = createRequire(import.meta.url);
const sentryDir = path.dirname(require.resolve("@sentry/nextjs/package.json"));
const { filterRouteManifest } = require(path.join(sentryDir, "build/cjs/config/withSentryConfig/getFinalConfigObjectUtils.js")) as {
  filterRouteManifest: (m: Manifest, exclude: Exclude) => Manifest;
};
const { maybeParameterizeRoute } = require(path.join(sentryDir, "build/cjs/client/routing/parameterization.js")) as {
  maybeParameterizeRoute: (route: string) => string | undefined;
};
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../app");

/** Sentry's client answer for `route` with `manifest` injected (it reads globalThis._sentryRouteManifest). */
function nameWith(manifest: Manifest, route: string): string | undefined {
  (globalThis as { _sentryRouteManifest?: string })._sentryRouteManifest = JSON.stringify(manifest);
  return maybeParameterizeRoute(route);
}

/** A concrete address for a dynamic pattern (`/u/:username` → `/u/x1`, `/sign-in/:rest*` → `/sign-in/a/b`). */
function concrete(pattern: string): string {
  return pattern.replace(/:[A-Za-z]+\*\??/g, "a/b").replace(/:[A-Za-z]+/g, "x1");
}

describe("Sentry route manifest exclusion (real app routes)", () => {
  const manifest = loadSentryRouteManifest(appDir) as Manifest | null;

  it("Sentry's manifest builder is reachable (otherwise the exclusion silently falls back)", () => {
    assert.ok(manifest, "createRouteManifest not found in @sentry/nextjs");
    assert.ok(manifest.staticRoutes.length > 20 && manifest.dynamicRoutes.length > 10);
  });

  it("every address names its transaction as before; the manifest is smaller", () => {
    const m = manifest as Manifest;
    const before = filterRouteManifest(m, NEVER_NAMED);
    const after = filterRouteManifest(m, appRouteManifestExclude());
    assert.deepEqual(after.dynamicRoutes, before.dynamicRoutes);
    assert.deepEqual(after.isrRoutes, before.isrRoutes);
    assert.ok(after.staticRoutes.length < before.staticRoutes.length / 2, `${after.staticRoutes.length} static routes kept`);
    assert.ok(JSON.stringify(after).length < JSON.stringify(before).length - 1000);

    const probes = new Set<string>(["/", "/unknown/path", "/settings/nope", "/u/someone/extra"]);
    for (const r of m.staticRoutes) probes.add(r.path);
    for (const r of m.dynamicRoutes) probes.add(concrete(r.path));
    for (const route of probes) {
      const want = nameWith(before, route);
      assert.equal(nameWith(after, route), want, route);
    }
    // The shadowed statics stay listed (a dynamic sibling would rename them otherwise).
    const kept = new Set(after.staticRoutes.map((r) => r.path));
    assert.ok(kept.has("/profile/edit"), "/profile/edit vs /profile/:referenceId");
    assert.equal(nameWith(after, "/profile/edit"), undefined);
    assert.equal(nameWith(after, "/profile/abc"), "/profile/:referenceId");
    assert.ok(!kept.has("/settings/membership"));
    assert.ok(![...kept].some((p) => /^\/(dev|legacy)(\/|$)/.test(p)));
  });
});

describe("sentryRouteExclude rules", () => {
  it("keeps a static route only an optional-prefix pattern matches; never drops a dynamic route", () => {
    const m: Manifest = {
      staticRoutes: [{ path: "/" }, { path: "/foo" }, { path: "/bar" }],
      dynamicRoutes: [{ path: "/:locale/foo", regex: "^/([^/]+)/foo$", paramNames: ["locale"], hasOptionalPrefix: true }],
      isrRoutes: [],
    };
    const ex = sentryRouteExclude(m);
    assert.equal(ex("/foo"), false);
    assert.equal(ex("/bar"), true);
    assert.equal(ex("/:locale/foo"), false);
    assert.equal(ex("/dev/ui/account/x"), true);
    assert.equal(ex("/legacy/learn"), true);
  });

  it("without Sentry's builder only /dev and /legacy are left out", (t) => {
    t.mock.method(console, "warn", () => {});
    const ex = sentryRouteExclude(null);
    assert.equal(ex("/settings/membership"), false);
    assert.equal(ex("/dev"), true);
    assert.equal(ex("/legacy/x"), true);
    assert.equal(ex("/developer"), false);
  });
});
