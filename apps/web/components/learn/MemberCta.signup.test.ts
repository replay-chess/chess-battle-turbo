// regression: learn-trial-cta-sign-up (staging pass 8-9-11 M4). Phase-08 plan §1.2 step 3: every signed-out Play
// button says "Start 7-day Free Trial" and leads to SIGN-UP with a `redirect_url` back to `/play/legend/<slug>`. The
// constant stayed "/sign-in" after Phase 11 shipped `/sign-up`, so a new visitor landed on the sign-in form. With the
// v3 public site built in (NEXT_PUBLIC_PUBLIC_V3=on, as on dev) the target is `/sign-up`; without it `/sign-up` is a
// 404 and the target stays Clerk's `/sign-in` (lib/auth/sign-up-path.ts). Each test file runs in its own process, so
// the switch is set before the modules (which inline it at load) are imported.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";
const { ctaTarget } = await import("./MemberCta");
const { signUpPathFor, SIGN_UP_PATH } = await import("@/lib/auth/sign-up-path");

describe("signed-out trial CTA target", () => {
  it("is /sign-up with the return path when the build has the v3 public site", () => {
    assert.equal(SIGN_UP_PATH, "/sign-up");
    const t = ctaTarget("out", { memberHref: "/play/legend/opera-game?entry=legend", memberLabel: "Play as Morphy", labels: { out: "Start Your 7-day Free Trial to Play" } });
    assert.equal(t.href, "/sign-up?redirect_url=%2Fplay%2Flegend%2Fopera-game%3Fentry%3Dlegend");
    assert.equal(t.label, "Start Your 7-day Free Trial to Play");
  });

  it("keeps /sign-in for builds without /sign-up; non-members and lapsed members still go to pricing", () => {
    assert.equal(signUpPathFor(false), "/sign-in");
    assert.equal(signUpPathFor(true), "/sign-up");
    const spec = { memberHref: "/learn/lessons/morphy-opera-game", memberLabel: "Play Lesson" };
    assert.match(ctaTarget("none", spec).href, /^\/pricing\?reason=required&redirect_url=/);
    assert.match(ctaTarget("lapsed", spec).href, /^\/pricing\?reason=ended&redirect_url=/);
  });
});
