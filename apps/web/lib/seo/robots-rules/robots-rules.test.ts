import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ROBOTS_DISALLOW, foldDisallow } from "./index";
import { rules as p01 } from "./p01";
import { rules as p03 } from "./p03";
import { rules as p09 } from "./p09";

describe("robots rules registry", () => {
  it("P1 output is the pre-registry list, in order (byte-identical robots.txt)", () => {
    assert.deepEqual(foldDisallow([p01]), [
      "/api/",
      "/admin/",
      "/monitoring",
      "/game/",
      "/analysis/",
      "/join/",
      "/join-tournament/",
      "/queue",
      "/position/",
      "/tournament/",
      "/dev/",
    ]);
  });

  it("P3 appends the review, share, archive and practice paths after P1's (phase-03 plan §3.2)", () => {
    // Later phases append after P3 (P8: lib/seo/robots-rules/p08.test.ts; P9), so P3's four follow P1's list directly.
    const p01List = foldDisallow([p01]);
    assert.deepEqual(ROBOTS_DISALLOW.slice(0, p01List.length), p01List);
    assert.deepEqual(ROBOTS_DISALLOW.slice(p01List.length, p01List.length + 4), ["/review/", "/r/", "/games", "/practice"]);
    assert.deepEqual(foldDisallow([p01, p03]).slice(-4), ["/review/", "/r/", "/games", "/practice"]);
    assert.equal(ROBOTS_DISALLOW.includes("/how-we-grade"), false);
  });

  it("P9 reopens /join/ for link previews and appends /play/ (phase-09 plan §7.6)", () => {
    const upToP3 = foldDisallow([p01, p03]);
    assert.deepEqual(ROBOTS_DISALLOW, [...upToP3.filter((p) => p !== "/join/"), "/play/"]);
    assert.deepEqual(foldDisallow([p01, p03, p09]), ROBOTS_DISALLOW);
    assert.equal(ROBOTS_DISALLOW.includes("/join/"), false);
    assert.equal(ROBOTS_DISALLOW.includes("/join-tournament/"), true);
    assert.equal(ROBOTS_DISALLOW.includes("/s/"), false);
  });

  it("later phases append, skip duplicates and can reopen an earlier path", () => {
    const out = foldDisallow([
      { disallow: ["/a/", "/join/", "/b/"] },
      { disallow: ["/b/", "/play/"], undisallow: ["/join/"] },
    ]);
    assert.deepEqual(out, ["/a/", "/b/", "/play/"]);
  });
});
