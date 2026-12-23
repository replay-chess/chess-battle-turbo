// Phase 10 routing data (phase-10 plan §3.1 next.config row; route-map.md §6): `/membership` → `/settings/membership`,
// 308 on every environment (the source never existed), after the P0 host canonicalisation, exact path only.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
// The plain .mjs registry next.config.js imports (typed through its JSDoc).
import { allRedirects } from "../../config/redirects/index.mjs";
import { redirects as p00 } from "../../config/redirects/p00-legacy.mjs";

type Redirect = { source: string; destination: string; permanent: boolean };

const of = (env: Record<string, string | undefined>) => allRedirects(env) as Redirect[];

describe("P10 redirects", () => {
  // fix-r14b item 5 (staging ba5b27d0): the static rule sent account-v3-off viewers to a 404; `/membership` is a page
  // that decides per viewer now (app/(app)/membership/page.tsx, lib/routing/legacy-targets.ts).
  it("/membership has no static rule on any environment", () => {
    for (const APP_ENV of ["dev", "test", undefined, "preview", "production"]) {
      assert.deepEqual(of({ APP_ENV }).filter((r) => r.source === "/membership"), [], String(APP_ENV));
    }
  });

  it("nothing redirects to or away from the P10 pages statically", () => {
    const all = of({ APP_ENV: "dev" });
    assert.ok(p00({ APP_ENV: "dev" }).length > 0);
    assert.equal(all.some((r) => r.source.startsWith("/membership/") || r.source.startsWith("/membership:")), false);
    assert.equal(all.filter((r) => r.destination.startsWith("/settings/membership")).length, 0);
    // Nothing redirects away from the P10 pages themselves.
    for (const source of ["/settings", "/settings/membership", "/profile/edit", "/email/unsubscribe"]) {
      assert.equal(all.some((r) => r.source === source), false, source);
    }
  });
});
