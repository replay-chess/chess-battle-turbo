// Phase 12 route classes (phase-12 plan §4.0, §11.1, §11.2, D12-9; interface check D-A, D-B). Both edge states of
// `tournaments-v3`: with the P12 lists off the classifier must answer every path exactly as the classifier without P12
// does (the flags-off project, today's site); with them on, the tournament pages are public, the public tournament
// reads skip Clerk, the session routes keep `api`, and `/admin` stays signed in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { classify, compilePattern, createClassifier, type RouteClass, type RouteClassSet } from "./index";
import * as p01 from "./p01";
import * as p03 from "./p03";
import * as p05 from "./p05";
import * as p08 from "./p08";
import * as p09 from "./p09";
import * as p10 from "./p10";
import * as p11 from "./p11";
import * as p12 from "./p12";

/** The phase sets in index.ts order, with P12's lists for one flag state. */
const withP12 = (set: RouteClassSet | null): RouteClassSet[] => [p01, p03, p05, p08, p09, p10, p11, ...(set ? [set] : [])];
const TODAY = createClassifier(withP12(null));
const OFF = createClassifier(withP12(p12.p12RouteClasses(false)));
const ON = createClassifier(withP12(p12.p12RouteClasses(true)));

const SLUG = "sunday-fischer-cup-7q2";
/** Every path P12 touches, plus its neighbours. */
const PATHS = [
  "/tournaments",
  "/tournaments/",
  `/tournaments/${SLUG}`,
  "/tournament",
  "/tournament/cm3k9x2p10007slzpqa8hd4fe",
  "/join-tournament/7Q2KX9MD",
  "/join-tournament",
  "/t",
  `/t/${SLUG}`,
  `/t/${SLUG}/join`,
  `/t/${SLUG}/results`,
  "/tea",
  "/admin",
  "/admin/positions",
  "/admin/tournaments/new",
  `/admin/tournaments/${SLUG}/edit`,
  "/admin/reports",
  "/api/tournaments",
  `/api/tournaments/${SLUG}`,
  `/api/tournaments/${SLUG}/participants`,
  `/api/tournaments/${SLUG}/participants/me`,
  `/api/tournaments/${SLUG}/standings`,
  `/api/tournaments/${SLUG}/me`,
  `/api/tournaments/${SLUG}/start`,
  `/api/tournaments/${SLUG}/end`,
  `/api/tournaments/${SLUG}/results`,
  `/api/tournaments/${SLUG}/results/me`,
  "/api/tournament-invites/7Q2KX9MD",
  "/api/tournament-invites/7Q2KX9MD/x",
  "/api/me/tournaments",
  "/api/tournament",
  "/api/tournament/join",
  "/api/internal/tournaments/schedule",
  "/api/admin/tournaments",
  "/play",
  "/join/8KQ2XM7P",
  "/",
];

describe("P12 classes with tournaments-v3 off: exactly today's classifier", () => {
  for (const p of PATHS) it(`${p}`, () => assert.equal(OFF(p), TODAY(p)));

  it("adds no pattern at all", () => {
    const off = p12.p12RouteClasses(false);
    for (const list of [off.publicPages, off.staticPages ?? [], off.memberPages, off.signedInPages, off.noClerkApi]) {
      assert.deepEqual(list, []);
    }
  });

  it("today the legacy tournament pages are member pages and /admin is signed in", () => {
    assert.equal(TODAY("/tournaments"), "member");
    assert.equal(TODAY("/tournament/cm3k9x2p10007slzpqa8hd4fe"), "member");
    assert.equal(TODAY("/join-tournament/7Q2KX9MD"), "member");
    assert.equal(TODAY("/admin"), "signed_in");
  });
});

describe("P12 classes with tournaments-v3 on (plan §11.2)", () => {
  const rows: [string, RouteClass][] = [
    ["/tournaments", "public"],
    ["/tournaments/", "public"],
    [`/tournaments/${SLUG}`, "public"],
    ["/tournament/cm3k9x2p10007slzpqa8hd4fe", "public"],
    ["/join-tournament/7Q2KX9MD", "public"],
    // The bare legacy prefixes follow P1's `(.*)` patterns (a 404 page either way).
    ["/tournament", "public"],
    ["/join-tournament", "public"],
    [`/t/${SLUG}`, "public"],
    [`/t/${SLUG}/join`, "public"],
    [`/t/${SLUG}/results`, "public"],
    // `/t` itself is not a page and `/tea` is not below it.
    ["/t", "signed_in"],
    ["/tea", "signed_in"],
    // D-B: the admin console keeps P1's signed-in class; pages and APIs check the DB role.
    ["/admin", "signed_in"],
    ["/admin/positions", "signed_in"],
    [`/admin/tournaments/${SLUG}/edit`, "signed_in"],
    // The public reads skip Clerk; the routes that share a path with a session method, and every session route, do not.
    ["/api/tournaments", "api_no_clerk"],
    [`/api/tournaments/${SLUG}`, "api_no_clerk"],
    [`/api/tournaments/${SLUG}/standings`, "api_no_clerk"],
    [`/api/tournaments/${SLUG}/results`, "api_no_clerk"],
    ["/api/tournament-invites/7Q2KX9MD", "api_no_clerk"],
    ["/api/tournament-invites/7Q2KX9MD/x", "api"],
    [`/api/tournaments/${SLUG}/participants`, "api"],
    [`/api/tournaments/${SLUG}/participants/me`, "api"],
    [`/api/tournaments/${SLUG}/me`, "api"],
    [`/api/tournaments/${SLUG}/results/me`, "api"],
    [`/api/tournaments/${SLUG}/start`, "api"],
    [`/api/tournaments/${SLUG}/end`, "api"],
    ["/api/me/tournaments", "api"],
    ["/api/internal/tournaments/schedule", "api"],
    ["/api/admin/tournaments", "api"],
    // The legacy APIs are untouched.
    ["/api/tournament", "api"],
    ["/api/tournament/join", "api"],
  ];
  for (const [p, cls] of rows) it(`${p} → ${cls}`, () => assert.equal(ON(p), cls));

  it("changes only the P12 paths", () => {
    const p12Paths = new Set(rows.filter(([p, cls]) => TODAY(p) !== cls).map(([p]) => p));
    for (const p of PATHS) {
      if (!p12Paths.has(p)) assert.equal(ON(p), TODAY(p), p);
    }
    assert.equal(ON("/play"), "member");
    assert.equal(ON("/join/8KQ2XM7P"), "public");
  });

  it("every P12 pattern compiles", () => {
    const on = p12.p12RouteClasses(true);
    for (const pattern of [...on.publicPages, ...on.noClerkApi]) assert.doesNotThrow(() => compilePattern(pattern), pattern);
  });

  it("the module's own lists follow the process env (unit tests run without an override: the pages decide)", () => {
    assert.equal(classify("/tournaments"), "public");
    assert.equal(classify(`/t/${SLUG}`), "public");
    assert.equal(classify("/admin"), "signed_in");
  });
});

describe("tournamentsV3AtEdge()", () => {
  const hooks = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" };
  it("is true wherever the override is not honoured (deployed sites: the pages decide)", () => {
    assert.equal(p12.tournamentsV3AtEdge({}), true);
    assert.equal(p12.tournamentsV3AtEdge({ NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "tournaments-v3:off" }), true);
    assert.equal(p12.tournamentsV3AtEdge({ NEXT_PUBLIC_APP_ENV: "dev", FLAGS_OVERRIDE: "tournaments-v3:off" }), true);
  });
  it("reads the honoured override, last entry wins, other flags ignored", () => {
    assert.equal(p12.tournamentsV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "tournaments-v3:off" }), false);
    assert.equal(p12.tournamentsV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "account-v3:off,admin-v3:off" }), true);
    assert.equal(p12.tournamentsV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "tournaments-v3:off,tournaments-v3:on" }), true);
    assert.equal(p12.tournamentsV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "tournaments-v3:on, tournaments-v3: false" }), false);
    assert.equal(p12.tournamentsV3AtEdge({ ...hooks, FLAGS_OVERRIDE: "tournaments-v3:maybe" }), true);
  });

  it("the tournament invite pages send no Referer (verify-1-cycle-2 security 1): next.config.js headers()", () => {
    const config = readFileSync(new URL("../../../next.config.js", import.meta.url), "utf8");
    for (const source of ["/join-tournament/:code", "/t/:slug/join"]) {
      const at = config.indexOf(`source: "${source}"`);
      assert.ok(at >= 0, `${source} has a headers() entry`);
      const next = config.indexOf("source:", at + 8);
      assert.ok(config.slice(at, next < 0 ? undefined : next).includes(`{ key: "Referrer-Policy", value: "no-referrer" }`), `${source} sends no referrer`);
    }
  });
});
