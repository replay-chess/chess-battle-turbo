// regression: learn-legacy-react-418 (staging pass bc28075a M2, LEARN_PUBLIC_V3 off): /learn/openings and
// /learn/legends are served by their /legacy/* copies through a rewrite. The static HTML was built for
// /legacy/learn/openings (no crumbs), the browser hydrated with /learn/openings (Home › Guide crumbs): React #418 on
// every load. The crumbs come from the path the visitor sees, on both sides.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";

(globalThis as { React?: typeof React }).React = React;
const { getBreadcrumbs, visiblePathname } = await import("./Breadcrumbs");

const labels = (path: string, label?: string) => getBreadcrumbs(visiblePathname(path), label).map((c) => `${c.label} ${c.href}`);

describe("legacy Navbar crumbs", () => {
  it("the rewritten legacy path and the visible URL give the same crumbs", () => {
    for (const [legacy, visible] of [
      ["/legacy/learn/openings", "/learn/openings"],
      ["/legacy/learn/legends", "/learn/legends"],
      ["/legacy/legends", "/legends"],
      ["/legacy/openings/italian-game", "/openings/italian-game"],
    ] as const) {
      assert.deepEqual(labels(legacy, "Opening Guide"), labels(visible, "Opening Guide"), legacy);
    }
    assert.ok(labels("/learn/openings", "Opening Guide").length > 1, "the guide has crumbs");
  });

  it("other paths are unchanged", () => {
    assert.equal(visiblePathname("/play"), "/play");
    assert.equal(visiblePathname("/legacyish"), "/legacyish");
    assert.equal(visiblePathname("/legacy"), "/");
    assert.equal(visiblePathname(null), "/");
  });
});
