// FIX-1 (verify-1 security F2): the 404/500/offline templates never carry a name, a handle or typed text.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { errorsClientEvents } from "@repo/analytics";
import { routeTemplateOf as p1RouteTemplateOf } from "./system-events";
import { notFoundTemplateOf, routeTemplateOf } from "./route-template";

const CORPUS = [
  "/",
  "/home",
  "/train/bank",
  "/train/bank/session",
  "/game/cm3x9q2k10001abcdefghij",
  "/review/cm3x9q2k10001abcdefghij?m=2#x",
  "/profile/rc_8f21k9",
  "/legends/garry-kasparov",
  "/blog/kasparov-karpov-valencia-2009-nf6-sacrifice",
  "/blog/author/rohit-pandit",
  "/u/jane_doe_smith",
  "/u/JaneDoe",
  "/blog/jane.doe.private",
  "/settings/connected",
  "/a/b/c/d/e/f/g/h",
  "/weird path/ü",
];

describe("route templates (lib/analytics/route-template.ts)", () => {
  it("routeTemplateOf never keeps a segment P1's rule (lib/analytics/system-events.ts) hides", () => {
    for (const p of CORPUS) {
      const ours = routeTemplateOf(p).split("/");
      p1RouteTemplateOf(p)
        .split("/")
        .forEach((seg, i) => {
          if (seg === "[id]") assert.equal(ours[i], "[id]", `${p} segment ${i}`);
        });
    }
    assert.equal(routeTemplateOf("/review/cm3x9q2k10001abcdefghij"), "/review/[id]", "a review ref, which P1's rule keeps");
  });

  it("names, handles and typed text become [id]", () => {
    assert.equal(routeTemplateOf("/u/jane_doe_smith"), "/u/[id]");
    assert.equal(routeTemplateOf("/blog/jane.doe.private"), "/blog/[id]");
    assert.equal(routeTemplateOf("/profile/someone"), "/profile/[id]");
    assert.equal(routeTemplateOf("/train/bank"), "/train/bank");
  });

  it("a 404 keeps only the section: everything typed after it is [id]", () => {
    assert.equal(notFoundTemplateOf("/u/jane-doe"), "/u/[id]");
    assert.equal(notFoundTemplateOf("/u/jane_doe_smith"), "/u/[id]");
    assert.equal(notFoundTemplateOf("/blog/jane.doe.private"), "/blog/[id]");
    assert.equal(notFoundTemplateOf("/blog/some-old-post/extra"), "/blog/[id]/[id]");
    // fix-r29. regression: 404-raw-path-in-path-template: an unknown first segment is never sent as typed.
    assert.equal(notFoundTemplateOf("/JaneDoe"), "/[unknown]");
    assert.equal(notFoundTemplateOf("/nope"), "/[unknown]");
    assert.equal(notFoundTemplateOf("/jane-doe/private/notes"), "/[unknown]");
    assert.equal(notFoundTemplateOf("/pricing/old-page"), "/pricing/[id]");
    assert.equal(notFoundTemplateOf("/train"), "/train");
    assert.equal(notFoundTemplateOf("/"), "/");
  });

  it("every template matches the event schemas", () => {
    const route = errorsClientEvents.error_500_viewed.shape.route_template;
    const path = errorsClientEvents.error_404_viewed.shape.path_template;
    for (const p of CORPUS) {
      assert.equal(route.safeParse(routeTemplateOf(p)).success, true, p);
      assert.equal(path.safeParse(notFoundTemplateOf(p)).success, true, p);
    }
  });
});
