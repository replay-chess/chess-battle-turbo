import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPublicByRouteClass } from "./public-paths";
import { defaultIsPublicPath } from "./session-guard";

describe("isPublicByRouteClass", () => {
  it("public pages never show the session modal", () => {
    for (const p of ["/", "/pricing", "/legends", "/legends/paul-morphy", "/openings/x", "/profile/abc", "/sign-in", "/sign-in/factor-one", "/help", "/too-many-requests", "/blog/some-post", "/learn/x"]) {
      assert.equal(isPublicByRouteClass(p), true, p);
    }
  });

  it("member, signed-in, unlisted and dev routes are watched", () => {
    for (const p of ["/play", "/game/abc", "/onboarding", "/admin", "/dev", "/dev/ui/data", "/legendsx", "/queue", "/checkout", "/some-typo"]) {
      assert.equal(isPublicByRouteClass(p), false, p);
    }
  });

  it("P12: the tournament pages are public while tournaments-v3 may be on at the edge (lib/auth/route-classes/p12.ts)", () => {
    for (const p of ["/tournaments", "/t/sunday-fischer-cup-7q2", "/t/sunday-fischer-cup-7q2/join", "/join-tournament/7Q2KX9MD"]) {
      assert.equal(isPublicByRouteClass(p), true, p);
    }
  });

  it("agrees with F8's interim list on the paths that list covers", () => {
    for (const p of ["/", "/pricing", "/about", "/blog", "/careers", "/community", "/contact", "/cookies", "/docs", "/help", "/learn", "/press", "/privacy", "/terms", "/too-many-requests", "/legends", "/openings", "/sign-up", "/play", "/game/x", "/dev/ui/data", "/onboarding"]) {
      assert.equal(isPublicByRouteClass(p), defaultIsPublicPath(p), p);
    }
  });
});
