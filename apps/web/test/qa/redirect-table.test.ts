// fix-r14b item 5 (staging ba5b27d0: `/tournaments/<id>` → `/t/<id>`, a 404 with `tournaments-v3` off): every static
// redirect (config/redirects, Next's own matcher) walked under the two flag sets that matter, dev's (every flag on but
// account-v3, tournaments-v3, admin-v3; launch switches off) and production's (the launch switch on, the selected launch
// variant's rollout): no rule may loop, and none may land on a path that is not a page of the app or that 404s for the
// flag set (the page-level flag gates below, which the static table cannot see).
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { allRedirects } from "../../config/redirects/index.mjs";
import { defaultFlags, type FlagValues } from "../../lib/flags/registry";
import { P13_LAUNCH_VARIANT, p13ProductionRollout } from "../../lib/flags/registry/p13";

const require = createRequire(import.meta.url);
type Redirect = { source: string; destination: string; permanent: boolean; has?: unknown };
type CustomRoute = { match: (pathname: string) => false | Record<string, string | string[]> };
const { buildCustomRoute } = require("next/dist/server/lib/router-utils/filesystem") as {
  buildCustomRoute: (type: string, item: unknown, basePath?: string, caseSensitive?: boolean) => CustomRoute;
};
const { prepareDestination } = require("next/dist/shared/lib/router/utils/prepare-destination") as {
  prepareDestination: (args: { appendParamsToQuery: boolean; destination: string; params: object; query: object }) => {
    parsedDestination: { pathname?: string; hostname?: string };
  };
};

const BUILD_ENV = { NEXT_PUBLIC_PUBLIC_V3: "on", NEXT_PUBLIC_PWA_V3: "on", NEXT_PUBLIC_CONSENT_BAR: "on", LEARN_PUBLIC_V3: "on" };
const SETS: { name: string; env: Record<string, string | undefined>; flags: FlagValues }[] = [
  {
    name: "dev (account-v3, tournaments-v3, admin-v3 off; launch switches off)",
    env: { ...BUILD_ENV, APP_ENV: "dev", NEXT_PUBLIC_APP_ENV: "dev" },
    flags: (() => {
      const f = { ...defaultFlags("dev") };
      for (const k of Object.keys(f) as (keyof FlagValues)[]) f[k] = !["account-v3", "tournaments-v3", "admin-v3", "launch-edge"].includes(k);
      return f;
    })(),
  },
  {
    name: `production (launch switch on, variant ${P13_LAUNCH_VARIANT})`,
    env: { ...BUILD_ENV, APP_ENV: "production", NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_LAUNCH_EDGE: "on", RC_LAUNCH_VARIANT: P13_LAUNCH_VARIANT },
    flags: (() => {
      const f = { ...defaultFlags("production") };
      for (const k of p13ProductionRollout("on", P13_LAUNCH_VARIANT)) if (k in f) f[k as keyof FlagValues] = true;
      return f;
    })(),
  },
];

/** Page-level gates a static rule cannot see: the destination 404s unless every flag listed is on. */
const FLAG_GATES: [RegExp, (keyof FlagValues)[]][] = [
  [/^\/t(\/|$)/, ["tournaments-v3"]],
  [/^\/settings(\/|$)/, ["account-v3"]],
  [/^\/(u|p)\//, ["account-v3"]],
  [/^\/profile\/edit$/, ["account-v3"]],
  [/^\/(games|practice)(\/|$)/, ["review-v3"]],
  [/^\/(play\/online|play\/friend\/|join\/|s\/)/, ["play-hub-v3"]],
  [/^\/train(\/|$)/, ["train"]],
  [/^\/train\/weakness(\/|$)/, ["weakness"]],
  [/^\/coach(\/|$)/, ["coach"]],
  [/^\/learn\/lessons(\/|$)/, ["learn-v3"]],
  [/^\/admin\/(positions|reports|tournaments\/new)(\/|$)/, ["admin-v3"]],
];

/** The app's page routes as matchers (route groups dropped; [x] one segment, [...x] / [[...x]] the rest). */
function appRoutes(): RegExp[] {
  const root = path.resolve(import.meta.dirname, "../../app");
  const out: RegExp[] = [];
  const walk = (dir: string, segs: string[]) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name.startsWith("_") || name.startsWith("@")) continue;
        walk(full, /^\(.*\)$/.test(name) ? segs : [...segs, name]);
      } else if (/^(page|route)\.(tsx?|jsx?)$/.test(name)) {
        const re = segs
          .map((s) => (s.startsWith("[[...") ? "(?:/.*)?" : s.startsWith("[...") ? "/.+" : s.startsWith("[") ? "/[^/]+" : `/${s.replace(/[.]/g, "\\.")}`))
          .join("");
        out.push(new RegExp(`^${re || "/"}$`));
      }
    }
  };
  walk(root, []);
  return out;
}
const ROUTES = appRoutes();

/** A concrete path a rule's source matches (params filled with sample values). */
function sampleOf(source: string): string {
  return source
    .replace(/:(\w+)\*/g, "sample/deep")
    .replace(/:(\w+)\+/g, "sample")
    .replace(/:(\w+)(\([^)]*\))?\??/g, "sample-1");
}

function step(env: Record<string, string | undefined>, pathname: string): string | null {
  for (const r of allRedirects(env) as Redirect[]) {
    if (r.has) continue; // host / header rules (canonical host, the openings letter cookie) never match a bare path
    const params = buildCustomRoute("redirect", r, "").match(pathname);
    if (!params) continue;
    const { parsedDestination } = prepareDestination({ appendParamsToQuery: false, destination: r.destination, params, query: {} });
    if (parsedDestination.hostname) return null; // another origin
    return parsedDestination.pathname ?? "/";
  }
  return null;
}

describe("the static redirect table under dev's and production's flag sets", () => {
  for (const set of SETS) {
    it(`every rule lands on a served page without a loop: ${set.name}`, () => {
      const rules = (allRedirects(set.env) as Redirect[]).filter((r) => !r.has);
      assert.ok(rules.length > 0);
      const problems: string[] = [];
      for (const r of rules) {
        const start = sampleOf(r.source);
        const seen = [start];
        let at = start;
        for (let hop = 0; hop < 10; hop++) {
          const next = step(set.env, at);
          if (next === null) break;
          if (seen.includes(next)) {
            problems.push(`${r.source}: loop ${[...seen, next].join(" → ")}`);
            break;
          }
          seen.push(next);
          at = next;
        }
        if (at === start) {
          problems.push(`${r.source}: the sample ${start} did not match its own rule`);
          continue;
        }
        if (!ROUTES.some((re) => re.test(at))) problems.push(`${r.source} → ${at}: not a page of the app`);
        for (const [re, keys] of FLAG_GATES) {
          const off = keys.filter((k) => set.flags[k] !== true);
          if (re.test(at) && off.length) problems.push(`${r.source} → ${at}: 404 with ${off.join(", ")} off`);
        }
      }
      assert.deepEqual(problems, []);
    });
  }

  it("the page-level legacy rules never send a flag-off viewer to a flag-gated page", async () => {
    const { tournamentsIdTarget, membershipTarget } = await import("../../lib/routing/legacy-targets");
    const row = { slug: "sunday-cup-7q2", referenceId: "cmw42dhjg0007slk8mleigqph", visibility: "PUBLIC" };
    assert.equal(tournamentsIdTarget(row, false), "/tournament/cmw42dhjg0007slk8mleigqph", "flag off: the legacy room");
    assert.equal(tournamentsIdTarget(row, true), "/t/sunday-cup-7q2", "flag on: the arena by slug");
    assert.equal(tournamentsIdTarget({ ...row, slug: null }, true), null, "no slug: 404, never /t/<ref>");
    assert.equal(tournamentsIdTarget({ ...row, visibility: "INVITE" }, false), null, "an invite-only arena is not listed by ref");
    assert.equal(tournamentsIdTarget(null, false), null);
    assert.equal(membershipTarget(false, "?reason=payment_failed"), "/pricing?reason=payment_failed");
    assert.equal(membershipTarget(true, ""), "/settings/membership");
    for (const set of SETS) {
      for (const target of [tournamentsIdTarget(row, set.flags["tournaments-v3"]), membershipTarget(set.flags["account-v3"], "")]) {
        assert.ok(target && ROUTES.some((re) => re.test(target.split("?")[0]!)), `${set.name}: ${target}`);
        for (const [re, keys] of FLAG_GATES) if (re.test(target!)) for (const k of keys) assert.equal(set.flags[k], true, `${set.name}: ${target} needs ${k}`);
      }
    }
  });
});
