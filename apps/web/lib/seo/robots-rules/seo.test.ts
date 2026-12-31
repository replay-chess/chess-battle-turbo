// seo-r1 robots rules: the signed-in app pages are disallowed on the v3 site, the public pages stay crawlable.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classify } from "@/lib/auth/route-classes";
import { foldDisallow } from "./index";
import { rules as p01 } from "./p01";
import { rules as p03 } from "./p03";
import { rules as p08 } from "./p08";
import { rules as p09 } from "./p09";
import { SEO_DISALLOW, rules } from "./seo";

/** robots.txt matching as Google applies it: a prefix, or an exact path when the rule ends with `$`. */
function blocked(list: readonly string[], path: string): boolean {
  return list.some((rule) => (rule.endsWith("$") ? path === rule.slice(0, -1) : path.startsWith(rule)));
}

describe("seo-r1 robots rules", () => {
  it("off the v3 site the list adds nothing (robots.txt unchanged)", () => {
    assert.deepEqual(rules, {});
  });

  it("every disallowed app page sends a signed-out visitor to sign-in (signed_in or member), the unsubscribe links aside", () => {
    for (const rule of SEO_DISALLOW) {
      if (rule === "/email/") continue;
      const path = rule.replace(/\$$/, "").replace(/\/$/, "/x");
      assert.ok(["signed_in", "member"].includes(classify(path)), `${path}: ${classify(path)}`);
    }
  });

  it("blocks the app pages and their sub-pages, never a public page", () => {
    const list = foldDisallow([p01, p03, p08, p09, { disallow: SEO_DISALLOW }]);
    for (const p of ["/home", "/coach", "/coach/abc", "/membership", "/profile", "/settings/account", "/train/puzzles", "/challenge", "/onboarding", "/checkout/activating", "/u/someone", "/email/unsubscribe"]) {
      assert.equal(blocked(list, p), true, p);
    }
    for (const p of ["/", "/pricing", "/blog", "/blog/game-of-the-century-byrne-vs-fischer-1956", "/legends", "/legends/bobby-fischer", "/legends/positions/byrne-fischer-1956", "/openings", "/openings/italian-game", "/learn/legends", "/learn/openings/drill/italian-game", "/tournaments", "/t/spring-open", "/s/ABCD2345", "/p/someone", "/profile/cabc123", "/how-we-grade", "/about", "/help"]) {
      assert.equal(blocked(list, p), false, p);
    }
  });
});
