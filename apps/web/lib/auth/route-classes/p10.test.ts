// Phase 10 route classes and edge rules (phase-10 plan D1, §3.2 middleware row, §11.1, §12.1; interface check §0.8,
// §0.9; build plan WP0-CONTRACTS "flag off → route classes and middleware exactly as today"). Both flag states: the
// classifier built with the P10 lists off must answer every path exactly as the classifier without P10 does, and with
// them on as route-map.md §5's P10 lists say.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compilePattern, createClassifier, type RouteClass, type RouteClassSet } from "./index";
import * as p01 from "./p01";
import * as p03 from "./p03";
import * as p05 from "./p05";
import * as p08 from "./p08";
import * as p09 from "./p09";
import * as p10 from "./p10";
import * as p11 from "./p11";

/** The phase sets in index.ts order, with P10's lists for one flag state. */
const withP10 = (set: RouteClassSet | null): RouteClassSet[] => [p01, p03, p05, p08, p09, ...(set ? [set] : []), p11];
const TODAY = createClassifier(withP10(null));
const OFF = createClassifier(withP10(p10.p10RouteClasses(false)));
const ON = createClassifier(withP10(p10.p10RouteClasses(true)));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROUTE_MAP = path.resolve(HERE, "../../../../../docs/route-map.md");

/** Every path P10 touches, plus their neighbours. */
const PATHS = [
  "/@knightowl_88",
  "/@knightowl_88/",
  "/@Knight_Owl",
  "/@",
  "/@a/b",
  "/u/knightowl_88",
  "/u",
  "/p/knightowl_88",
  "/p",
  "/profile",
  "/profile/edit",
  "/profile/cm3k9x2p10007slzpqa8hd4fe",
  "/settings",
  "/settings/account",
  "/settings/board",
  "/settings/connected",
  "/settings/membership",
  "/settings/notifications",
  "/email/unsubscribe",
  "/membership",
  "/api/players/search",
  "/api/players/knightowl_88",
  "/api/players/knightowl_88/rating-history",
  "/api/players/knightowl_88/games",
  "/api/players/knightowl_88/stats",
  "/api/players/knightowl_88/milestones",
  "/api/players/knightowl_88/me",
  "/api/players/knightowl_88/games/x",
  "/api/me/players/search",
  "/api/me/profile",
  "/api/me/preferences",
  "/api/email/unsubscribe",
  "/api/push/clicked",
  "/api/billing/membership",
  "/api/profile/cm3k9x2p10007slzpqa8hd4fe",
  "/play",
  "/home",
  "/join/8KQ2XM7P",
  "/legends",
  "/",
];

describe("P10 classes with account-v3 off: exactly today's classifier", () => {
  for (const p of PATHS) it(`${p}`, () => assert.equal(OFF(p), TODAY(p)));

  it("adds no pattern at all", () => {
    const off = p10.p10RouteClasses(false);
    for (const list of [off.publicPages, off.staticPages ?? [], off.memberPages, off.signedInPages, off.noClerkApi]) {
      assert.deepEqual(list, []);
    }
  });
});

describe("P10 classes with account-v3 on (route-map.md §5 P10 lists)", () => {
  const rows: [string, RouteClass][] = [
    // D1: the profile URL needs Clerk (the rewrite depends on the session); the guest page reads no session.
    ["/@knightowl_88", "public"],
    ["/@knightowl_88/", "public"],
    ["/@Knight_Owl", "public"],
    ["/p/knightowl_88", "public_static"],
    ["/email/unsubscribe", "public_static"],
    // One segment only: nothing below a handle, and a bare "@" is not a profile.
    ["/@a/b", "signed_in"],
    ["/@", "signed_in"],
    ["/u/knightowl_88", "signed_in"],
    ["/profile", "signed_in"],
    // Narrows P1's public `/profile/(.*)`; the legacy page by reference stays public (it 308s to /@{username} in WP1).
    ["/profile/edit", "signed_in"],
    ["/profile/cm3k9x2p10007slzpqa8hd4fe", "public"],
    // Settings are signed-in pages for members and non-members alike; the member-only sections redirect in the page.
    ["/settings", "signed_in"],
    ["/settings/board", "signed_in"],
    ["/settings/membership", "signed_in"],
    // P4's page keeps its class.
    ["/settings/connected", "signed_in"],
    // PLY-1…6 skip Clerk; PLY-7 (the per-viewer bits) and PLY-8 (the member search) keep it.
    ["/api/players/search", "api_no_clerk"],
    ["/api/players/knightowl_88", "api_no_clerk"],
    ["/api/players/knightowl_88/", "api_no_clerk"],
    ["/api/players/knightowl_88/rating-history", "api_no_clerk"],
    ["/api/players/knightowl_88/games", "api_no_clerk"],
    ["/api/players/knightowl_88/stats", "api_no_clerk"],
    ["/api/players/knightowl_88/milestones", "api_no_clerk"],
    ["/api/players/knightowl_88/me", "api"],
    ["/api/players/knightowl_88/games/x", "api"],
    ["/api/players", "api"],
    ["/api/me/players/search", "api"],
    // The token-authenticated endpoints (ME-17b, ME-18).
    ["/api/email/unsubscribe", "api_no_clerk"],
    ["/api/push/clicked", "api_no_clerk"],
    // Everything else as before.
    ["/api/me/profile", "api"],
    ["/api/billing/membership", "api"],
    ["/play", "member"],
    ["/join/8KQ2XM7P", "public"],
    ["/legends", "public"],
    ["/", "public"],
  ];
  for (const [p, cls] of rows) it(`${p} → ${cls}`, () => assert.equal(ON(p), cls));

  it("changes only the P10 paths", () => {
    const changed = PATHS.filter((p) => ON(p) !== TODAY(p));
    assert.deepEqual(changed.sort(), [
      "/@Knight_Owl",
      "/@knightowl_88",
      "/@knightowl_88/",
      "/api/email/unsubscribe",
      "/api/players/knightowl_88",
      "/api/players/knightowl_88/games",
      "/api/players/knightowl_88/milestones",
      "/api/players/knightowl_88/rating-history",
      "/api/players/knightowl_88/stats",
      "/api/players/search",
      "/api/push/clicked",
      "/email/unsubscribe",
      "/p/knightowl_88",
      "/profile/edit",
    ].sort());
  });

  it("every P10 pattern compiles", () => {
    const on = p10.P10_ROUTE_CLASSES;
    for (const list of [on.publicPages, on.staticPages ?? [], on.memberPages, on.signedInPages, on.noClerkApi]) {
      for (const pattern of list) assert.doesNotThrow(() => compilePattern(pattern), pattern);
    }
  });
});

describe("route-map.md P10 lists ↔ the classifier", () => {
  const doc = readFileSync(ROUTE_MAP, "utf8");
  function listFor(cls: string): string[] {
    const at = doc.indexOf(`<!-- route-classes:p10:${cls} -->`);
    assert.ok(at >= 0, `route-map.md has no P10 ${cls} list`);
    const body = /```text\n([\s\S]*?)```/.exec(doc.slice(at))?.[1] ?? "";
    const paths = body
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    assert.ok(paths.length > 0, `P10 ${cls} list is empty`);
    return paths;
  }
  for (const cls of ["public", "public_static", "signed_in", "api_no_clerk", "api"] as const) {
    it(`every ${cls} path is ${cls} with account-v3 on`, () => {
      for (const p of listFor(cls)) assert.equal(ON(p), cls, p);
    });
  }
});

describe("compilePattern(':name') (P10)", () => {
  it("matches exactly one segment", () => {
    const re = compilePattern("/@:username");
    assert.ok(re.test("/@ann"));
    assert.ok(re.test("/@a.b-c_d"));
    assert.ok(!re.test("/@"));
    assert.ok(!re.test("/@ann/x"));
    assert.ok(!re.test("/x@ann"));
    const games = compilePattern("/api/players/:username/games");
    assert.ok(games.test("/api/players/ann/games"));
    assert.ok(!games.test("/api/players//games"));
    assert.ok(!games.test("/api/players/a/b/games"));
  });

  it("keeps the older syntax and rejects the rest", () => {
    assert.ok(compilePattern("/players/:u(.*)").test("/players/ann/x"));
    assert.ok(compilePattern("/players/:u/(.*)").test("/players/ann/x"));
    assert.ok(!compilePattern("/players/:u/(.*)").test("/players/ann"));
    assert.throws(() => compilePattern("/@:u(.+)"));
  });
});

describe("accountV3AtEdge()", () => {
  const hooks = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" };
  it("follows FLAGS_OVERRIDE only where the server honours it", () => {
    assert.equal(p10.accountV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "shell-v3:on,account-v3:off" }), false);
    assert.equal(p10.accountV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "account-v3:on" }), true);
    assert.equal(p10.accountV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "account-v3:false" }), false);
    assert.equal(p10.accountV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "account-v3:0,account-v3:on" }), true, "last entry wins");
    assert.equal(p10.accountV3AtEdge({ NEXT_PUBLIC_APP_ENV: "dev", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "account-v3:off" }), false);
  });

  it("is 'the pages decide' (true) everywhere else", () => {
    assert.equal(p10.accountV3AtEdge({}), true);
    assert.equal(p10.accountV3AtEdge({ ...hooks }), true);
    assert.equal(p10.accountV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "account-v3:maybe" }), true);
    assert.equal(p10.accountV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "accounts-v3:off" }), true);
    // A production build (or hooks not allowed) never reads the override.
    assert.equal(p10.accountV3AtEdge({ NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "account-v3:off" }), true);
    assert.equal(p10.accountV3AtEdge({ NEXT_PUBLIC_APP_ENV: "test", FLAGS_OVERRIDE: "account-v3:off" }), true);
  });
});

describe("profileRewrite()", () => {
  it("rewrites /@{username} by session", () => {
    assert.equal(p10.profileRewrite("/@knightowl_88", true), "/u/knightowl_88");
    assert.equal(p10.profileRewrite("/@knightowl_88", false), "/p/knightowl_88");
    assert.equal(p10.profileRewrite("/@knightowl_88/", false), "/p/knightowl_88");
    assert.equal(p10.profileRewrite("/@Knight%20Owl", true), "/u/Knight%20Owl", "passed on still encoded; the page validates");
  });
  it("leaves everything else alone", () => {
    for (const p of ["/", "/@", "/@/", "/@a/b", "/u/ann", "/p/ann", "/profile", "/x/@ann"]) {
      assert.equal(p10.profileRewrite(p, true), null, p);
    }
  });
});

describe("non-member allow-list (§11.1)", () => {
  it("lists the account, connected and membership pages and the profile editor", () => {
    for (const p of ["/settings", "/settings/", "/settings/account", "/settings/connected", "/settings/membership", "/profile/edit"]) {
      assert.ok(p10.nonMemberAllowed(p), p);
    }
    for (const p of ["/settings/board", "/settings/pieces", "/settings/sounds", "/settings/appearance", "/settings/training", "/settings/notifications", "/settings/account/x"]) {
      assert.ok(!p10.nonMemberAllowed(p), p);
    }
    assert.equal(p10.NON_MEMBER_SETTINGS_TARGET, "/settings/account");
    assert.ok(p10.nonMemberAllowed(p10.NON_MEMBER_SETTINGS_TARGET));
  });
});

describe("pausedTarget() and p10EdgeRule()", () => {
  const paused = { entitled: false, paused: true, role: "USER" };
  it("sends a paused member on a member page to the membership page", () => {
    assert.equal(p10.pausedTarget(paused, "member"), "/settings/membership");
    assert.equal(p10.pausedTarget(paused, "signed_in"), null);
    assert.equal(p10.pausedTarget({ ...paused, role: "ADMIN" }, "member"), null);
    assert.equal(p10.pausedTarget({ ...paused, entitled: true }, "member"), null);
    assert.equal(p10.pausedTarget({ entitled: false, role: "USER" }, "member"), null, "no claim → the P1 member gate decides");
    assert.equal(p10.pausedTarget(null, "member"), null);
  });

  const base = { cls: "member" as RouteClass, signedIn: true, md: paused, memberGate: true, accountV3: true };
  it("off: nothing, for every input", () => {
    for (const pathname of ["/@ann", "/play", "/u/ann"]) {
      for (const signedIn of [true, false]) {
        assert.equal(p10.p10EdgeRule({ ...base, pathname, signedIn, accountV3: false }), null);
      }
    }
  });
  it("on: the rewrite first, then the paused redirect (signed in, member gate on)", () => {
    assert.deepEqual(p10.p10EdgeRule({ ...base, pathname: "/@ann", cls: "public" }), { rewrite: "/u/ann" });
    assert.deepEqual(p10.p10EdgeRule({ ...base, pathname: "/@ann", cls: "public", signedIn: false }), { rewrite: "/p/ann" });
    assert.deepEqual(p10.p10EdgeRule({ ...base, pathname: "/play" }), { redirect: "/settings/membership" });
    assert.equal(p10.p10EdgeRule({ ...base, pathname: "/play", memberGate: false }), null);
    assert.equal(p10.p10EdgeRule({ ...base, pathname: "/play", signedIn: false }), null);
    assert.equal(p10.p10EdgeRule({ ...base, pathname: "/settings/membership", cls: "signed_in" }), null);
    assert.equal(p10.p10EdgeRule({ ...base, pathname: "/play", md: { entitled: true, role: "USER" } }), null);
  });
});

describe("middleware.ts makes the one P10 call", () => {
  it("imports p10EdgeRule once and gates it on accountV3AtEdge", () => {
    const src = readFileSync(path.resolve(HERE, "../../../middleware.ts"), "utf8");
    assert.equal(src.match(/p10EdgeRule\(/g)?.length, 1);
    assert.match(src, /const P10_EDGE = accountV3AtEdge\(process\.env\);/);
    assert.match(src, /if \(P10_EDGE && p\.cls !== "api"\) \{/);
  });
});
