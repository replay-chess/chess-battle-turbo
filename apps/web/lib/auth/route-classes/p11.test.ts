// Phase 11 route classes and the scanner extension (phase-11 plan §7.4 steps 1, 2 and 7, §12.1 scanner row;
// interface check R0.5, R0.6).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SCANNER, classify, compilePattern } from "./index";
import * as p11 from "./p11";
import { isAnonymousWriteApi } from "./p11";

describe("P11 route classes", () => {
  const rows: [string, ReturnType<typeof classify>][] = [
    // Static marketing documents: Clerk never runs (D5).
    ["/about", "public_static"],
    ["/help", "public_static"],
    ["/contact", "public_static"],
    ["/terms", "public_static"],
    ["/privacy", "public_static"],
    ["/cookies", "public_static"],
    ["/licenses", "public_static"],
    ["/blog", "public_static"],
    ["/blog/some-post", "public_static"],
    ["/blog/category/openings", "public_static"],
    ["/blog/rss.xml", "public_static"],
    ["/press", "public_static"],
    ["/careers", "public_static"],
    ["/community", "public_static"],
    ["/how-we-grade", "public_static"],
    ["/how-we-grade/", "public_static"],
    ["/offline", "public_static"],
    ["/maintenance", "public_static"],
    // R0.6: `/` keeps Clerk (P5's member → /home rule needs the claims); pricing keeps Clerk (client-side state).
    ["/", "public"],
    ["/pricing", "public"],
    // Auth and system pages: public, Clerk runs (the auth-page rule needs the session).
    ["/sign-in", "public"],
    ["/sign-in/factor-one", "public"],
    ["/sign-in/sso-callback", "public"],
    ["/sign-up", "public"],
    ["/sign-up/verify", "public"],
    ["/reset-password", "public"],
    ["/sso-callback", "public"],
    ["/too-many-requests", "public"],
    ["/sign-out", "public"],
    // Cookie-free public APIs skip Clerk; the viewer-optional ones keep it.
    ["/api/search", "api_no_clerk"],
    ["/api/return-target", "api_no_clerk"],
    ["/api/system/notice", "api_no_clerk"],
    ["/api/help", "api_no_clerk"],
    ["/api/helpx", "api"],
    ["/api/content/legal/privacy", "api_no_clerk"],
    ["/api/content", "api"],
    ["/api/me/search", "api"],
    ["/api/contact", "api"],
    ["/api/consent", "api"],
    ["/api/feedback", "api"],
    // Boundaries: a longer segment is not the page.
    ["/abouts", "signed_in"],
    ["/helpdesk", "signed_in"],
    ["/blogs", "signed_in"],
    ["/offline-x", "signed_in"],
    ["/reset-password/x", "signed_in"],
    // Earlier phases are unchanged where P11 lists nothing.
    ["/help/x", "public"],
    ["/docs/api", "public"],
    ["/r/8kq2xh4m", "public_static"],
    ["/home", "signed_in"],
    ["/play", "member"],
    ["/legends", "public"],
  ];
  for (const [path, cls] of rows) it(`${path} → ${cls}`, () => assert.equal(classify(path), cls));

  it("`/` and `/pricing` are not static (R0.6; pricing keeps Clerk's middleware)", () => {
    assert.equal(p11.staticPages.includes("/"), false);
    assert.equal(p11.staticPages.includes("/pricing"), false);
  });

  it("contact, consent and feedback are the anonymous-write routes (CSRF without a session, FIX-1)", () => {
    for (const p of ["/api/contact", "/api/consent", "/api/feedback", "/api/feedback/"]) assert.equal(isAnonymousWriteApi(p), true, p);
    for (const p of ["/api/search", "/api/me", "/api/contacts", "/api/consent/x", "/contact"]) assert.equal(isAnonymousWriteApi(p), false, p);
  });

  it("adds no member or signed-in pages", () => {
    assert.deepEqual(p11.memberPages, []);
    assert.deepEqual(p11.signedInPages, []);
  });

  it("every P11 pattern compiles and none looks like a scanner probe", () => {
    for (const list of [p11.publicPages, p11.staticPages, p11.memberPages, p11.signedInPages, p11.noClerkApi]) {
      for (const pattern of list) {
        assert.doesNotThrow(() => compilePattern(pattern), pattern);
        assert.equal(SCANNER.test(pattern.replace(/\(\.\*\)$/, "")), false, pattern);
      }
    }
  });
});

// §12.1 scanner row: 20 probe paths match, 20 real routes do not.
describe("SCANNER (P11 extension, §7.4 step 2)", () => {
  const probes = [
    "/wp-login.php",
    "/wp-admin/install.php",
    "/wordpress/wp-includes/x",
    "/.env",
    "/.env.production",
    "/app/.env",
    "/.git/config",
    "/.git/HEAD",
    "/phpmyadmin",
    "/phpMyAdmin/index.php",
    "/cgi-bin/luci",
    "/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php",
    "/vendor",
    "/admin.php",
    "/backup.sql",
    "/default.aspx",
    "/web.config.bak",
    "/.well-known/acme-challenge/x",
    "/.well-known/openid-configuration",
    "/.well-known/security.txt.bak",
  ];
  const real = [
    "/",
    "/help",
    "/about",
    "/pricing",
    "/sign-in",
    "/sign-up/verify",
    "/reset-password",
    "/offline",
    "/maintenance",
    "/licenses",
    "/blog/how-to-study-endgames",
    "/legends/kasparov",
    "/openings/italian-game",
    "/@martin_k",
    "/p/martin_k",
    "/.well-known/security.txt",
    "/.well-known/apple-app-site-association",
    "/api/search",
    "/api/system/notice",
    "/vendors-of-chess",
  ];

  it("has 20 of each", () => {
    assert.equal(probes.length, 20);
    assert.equal(real.length, 20);
  });
  for (const p of probes) it(`${p} is a probe`, () => assert.equal(classify(p), "scanner"));
  for (const p of real) it(`${p} is not a probe`, () => assert.notEqual(classify(p), "scanner"));
});
