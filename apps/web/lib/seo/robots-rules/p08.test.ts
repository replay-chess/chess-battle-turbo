// Phase 8 robots rules (phase-08 plan §11 "SEO hygiene"): the member Learn pages and the legacy copies are disallowed,
// appended after P3's; the public catalogue stays crawlable.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ROBOTS_DISALLOW, foldDisallow } from "./index";
import { rules as p01 } from "./p01";
import { rules as p03 } from "./p03";
import { rules as p08 } from "./p08";

/** robots.txt prefix semantics: a path is blocked when it starts with a Disallow value. */
const blocked = (path: string) => ROBOTS_DISALLOW.some((rule) => path.startsWith(rule));

describe("P8 robots rules", () => {
  it("appends /learn/lessons, /play/legend and /legacy/ after P1's and P3's lists", () => {
    // Phase 9 appends after these (and reopens /join/): the order is checked on the fold up to P8.
    const upToP8 = foldDisallow([p01, p03, p08]);
    assert.deepEqual(upToP8.slice(-3), ["/learn/lessons", "/play/legend", "/legacy/"]);
    assert.deepEqual(upToP8.slice(0, -3), foldDisallow([p01, p03]));
    for (const p of ["/learn/lessons", "/play/legend", "/legacy/"]) assert.ok(ROBOTS_DISALLOW.includes(p), p);
  });

  it("blocks the member Learn surfaces and the legacy copies", () => {
    for (const p of [
      "/learn/lessons/morphy-opera-game",
      "/learn/lessons/morphy-opera-game/complete",
      "/play/legend/kasparov-topalov-1999",
      "/legacy/legends",
      "/legacy/position/cabcdefghijklmnopqrstuvwx",
    ]) {
      assert.equal(blocked(p), true, p);
    }
  });

  it("leaves every public Learn URL crawlable", () => {
    for (const p of [
      "/legends",
      "/legends/paul-morphy",
      "/legends/positions",
      "/legends/positions/kasparov-topalov-1999",
      "/openings",
      "/openings/eco/c",
      "/openings/italian-game",
      "/learn/legends",
      "/learn/openings",
      "/learn/openings/drill/italian-game",
      "/sitemap-positions.xml",
    ]) {
      assert.equal(blocked(p), false, p);
    }
  });
});
