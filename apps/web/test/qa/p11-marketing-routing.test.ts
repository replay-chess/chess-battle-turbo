// Phase 11 marketing routing data (phase-11 plan §13.2 WP-B; interface check R0.1): `/docs/api` → `/help` only on
// NEXT_PUBLIC_PUBLIC_V3 builds (307 outside production, 308 in production); the P11 robots rules apply only on v3
// builds (a switch-off robots.txt is byte-for-byte today's), and the v3 blog's rail CTA target.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allRedirects } from "../../config/redirects/index.mjs";
import { redirects as p11 } from "../../config/redirects/p11.mjs";
import { foldDisallow, ROBOTS_DISALLOW } from "@/lib/seo/robots-rules";
import { P11_DISALLOW } from "@/lib/seo/robots-rules/p11";
import { railTarget, readMinutes, shortDate, sideOf } from "@/app/(marketing)/blog/_components/v3/format";

type Redirect = { source: string; destination: string; permanent: boolean };

describe("P11 redirects", () => {
  it("/docs/api → /help only with NEXT_PUBLIC_PUBLIC_V3=on; 307 outside production, 308 in production", () => {
    assert.deepEqual(p11({ APP_ENV: "dev" }), []);
    assert.deepEqual(p11({ APP_ENV: "production", NEXT_PUBLIC_PUBLIC_V3: "off" }), []);
    for (const APP_ENV of ["dev", "test", undefined]) {
      assert.deepEqual(p11({ APP_ENV, NEXT_PUBLIC_PUBLIC_V3: "on" }), [{ source: "/docs/api", destination: "/help", permanent: false }]);
    }
    assert.deepEqual(p11({ APP_ENV: "production", NEXT_PUBLIC_PUBLIC_V3: "on" }), [{ source: "/docs/api", destination: "/help", permanent: true }]);
  });

  it("joins the registry after the earlier phases' rules; the off registry is unchanged", () => {
    const on = allRedirects({ APP_ENV: "dev", NEXT_PUBLIC_PUBLIC_V3: "on" }) as Redirect[];
    const off = allRedirects({ APP_ENV: "dev" }) as Redirect[];
    assert.deepEqual(on.slice(0, off.length), off);
    assert.deepEqual(on.slice(off.length), [{ source: "/docs/api", destination: "/help", permanent: false }]);
  });
});

describe("P11 robots rules", () => {
  it("the unit-test build is switch-off: today's list; the v3 list appends the auth and system pages", () => {
    assert.equal(ROBOTS_DISALLOW.includes("/sign-in"), false);
    const withV3 = foldDisallow([{ disallow: [...ROBOTS_DISALLOW] }, { disallow: P11_DISALLOW }]);
    assert.deepEqual(withV3.slice(ROBOTS_DISALLOW.length), ["/sign-in", "/sign-up", "/reset-password", "/sso-callback", "/offline", "/maintenance", "/too-many-requests"]);
    for (const open of ["/help", "/about", "/blog", "/licenses", "/contact"]) assert.equal(withV3.includes(open), false, open);
  });
});

describe("v3 blog helpers", () => {
  it("rail CTA: trial for visitors and for posts without a catalogue position; Play for a signed-in reader with one", () => {
    assert.deepEqual(railTarget({ slug: "a-post", signedIn: false, trialDays: 7 }), { kind: "trial", href: "/pricing?source=blog%3Aa-post", label: "Start 7-day free trial" });
    assert.deepEqual(railTarget({ slug: "a-post", signedIn: true, trialDays: 7 }).kind, "trial");
    assert.deepEqual(railTarget({ slug: "a-post", positionSlug: "kasparov-topalov-1999", signedIn: false, trialDays: 7 }).kind, "trial");
    assert.deepEqual(railTarget({ slug: "a-post", positionSlug: "kasparov-topalov-1999", signedIn: true, trialDays: 7 }), {
      kind: "play",
      href: "/play/legend/kasparov-topalov-1999",
      label: "Play This Position",
    });
  });

  it("dates, minutes and orientation as the boards print them", () => {
    assert.equal(shortDate("2026-07-15"), "Jul 15");
    assert.equal(shortDate("2026-10-24"), "Oct 24");
    assert.equal(readMinutes("8 min read"), "8 min");
    assert.equal(sideOf("black"), "b");
    assert.equal(sideOf(undefined), undefined);
  });
});
