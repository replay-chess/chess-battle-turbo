// Phase 8 rewrites (plan D8-1, §13.2 WP-2; interface-check §0.6, §4.1): the LEARN_PUBLIC_V3 switch. Off (default):
// every old Learn URL is rewritten before the filesystem to its legacy copy under /legacy/, so the site is unchanged.
// On: no rewrite, the URLs reach app/(marketing)/(learn)/. The PostHog proxy rules stay exactly as they were.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
// The plain .mjs registry next.config.js imports (typed through its JSDoc).
import { allRewrites } from "../../config/rewrites/index.mjs";
import { LEGACY_LEARN_REWRITES, learnPublicV3On } from "../../config/rewrites/p08.mjs";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const POSTHOG = [
  { source: "/ingest/static/:path*", destination: "https://us-assets.i.posthog.com/static/:path*" },
  { source: "/ingest/:path*", destination: "https://us.i.posthog.com/:path*" },
];

describe("LEARN_PUBLIC_V3", () => {
  it("is on only for the exact value 'on'", () => {
    assert.equal(learnPublicV3On({ LEARN_PUBLIC_V3: "on" }), true);
    assert.equal(learnPublicV3On({ LEARN_PUBLIC_V3: " on " }), true);
    for (const v of [undefined, "", "off", "ON", "1", "true"]) assert.equal(learnPublicV3On({ LEARN_PUBLIC_V3: v }), false, String(v));
  });

  it("off: the old URLs are rewritten to the legacy copies before the filesystem", () => {
    for (const env of [{}, { LEARN_PUBLIC_V3: "off" }]) {
      const r = allRewrites(env);
      assert.deepEqual(r.beforeFiles, [
        { source: "/legends", destination: "/legacy/legends" },
        { source: "/legends/:path*", destination: "/legacy/legends/:path*" },
        { source: "/openings", destination: "/legacy/openings" },
        { source: "/openings/:path*", destination: "/legacy/openings/:path*" },
        { source: "/learn/legends", destination: "/legacy/learn/legends" },
        { source: "/learn/openings", destination: "/legacy/learn/openings" },
        { source: "/position/:path+", destination: "/legacy/position/:path+" },
      ]);
      assert.deepEqual(r.afterFiles, POSTHOG, "PostHog proxy unchanged");
      assert.deepEqual(r.fallback, []);
    }
  });

  it("on: no legacy rewrite, only the cuid URLs go to the ref resolver; the PostHog proxy is unchanged", () => {
    const r = allRewrites({ LEARN_PUBLIC_V3: "on" });
    assert.deepEqual(r.beforeFiles, [
      { source: "/legends/:ref(c[a-z0-9]{20,31})", destination: "/position/:ref" },
      { source: "/openings/:ref(c[a-z0-9]{20,31})", destination: "/position/:ref?type=opening" },
    ]);
    assert.deepEqual(r.afterFiles, POSTHOG);
    assert.ok(existsSync(path.join(WEB, "app/position/[referenceId]/route.ts")), "the resolver exists");
  });

  it("every legacy destination is a page that exists under app/", () => {
    const pages: Record<string, string> = {
      "/legacy/legends": "app/(app)/legacy/legends/page.tsx",
      "/legacy/legends/:path*": "app/(app)/legacy/legends/[referenceId]/page.tsx",
      "/legacy/openings": "app/(app)/legacy/openings/page.tsx",
      "/legacy/openings/:path*": "app/(app)/legacy/openings/[referenceId]/page.tsx",
      "/legacy/learn/legends": "app/legacy/learn/legends/page.tsx",
      "/legacy/learn/openings": "app/legacy/learn/openings/page.tsx",
      "/legacy/position/:path+": "app/(app)/legacy/position/[referenceId]/page.tsx",
    };
    for (const r of LEGACY_LEARN_REWRITES) {
      const file = pages[r.destination];
      assert.ok(file, `no page mapped for ${r.destination}`);
      assert.ok(existsSync(path.join(WEB, file)), `${file} exists`);
    }
    for (const gone of ["app/(app)/legends", "app/(app)/openings", "app/(app)/position", "app/learn/legends", "app/learn/openings"]) {
      assert.equal(existsSync(path.join(WEB, gone)), false, `${gone} moved (it would collide with the (learn) pages)`);
    }
  });
});
