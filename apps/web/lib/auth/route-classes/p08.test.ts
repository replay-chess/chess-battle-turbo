// Phase 8 route classes (phase-08 plan §7.2 variant B, §12.1 `matcher` row; IC §0.10): the catalogue reads skip Clerk
// (`/api/legends` exactly, so the admin routes under it keep Clerk), the public Learn pages are session-free only while
// LEARN_PUBLIC_V3=on, the member Learn surfaces need a session, the legacy copies keep their old classes. The middleware
// matcher itself is P1's and unchanged: route-classes.test.ts compiles it with Next; the rows below that need Clerk are
// also checked to reach middleware at all.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { learnPublicOn } from "@/lib/seo/redirect";
import { classify, compilePattern, createClassifier, SCANNER, type RouteClass } from "./index";
import * as p01 from "./p01";
import * as p03 from "./p03";
import * as p05 from "./p05";
import * as p08 from "./p08";

const OFF = createClassifier([p01, p03, p05, p08.p08RouteClasses(false)]);
const ON = createClassifier([p01, p03, p05, p08.p08RouteClasses(true)]);

describe("P8 API classes (plan §7.2: the exact /api/legends exclusion)", () => {
  const rows: [string, RouteClass][] = [
    ["/api/legends", "api_no_clerk"],
    ["/api/legends/", "api_no_clerk"],
    // P1's admin routes under the same prefix keep Clerk until P12 deletes them.
    ["/api/legends/search", "api"],
    ["/api/legends/create", "api"],
    ["/api/legends/cabcdefghijklmnopqrstuvwx", "api"],
    ["/api/legendsx", "api"],
    ["/api/openings", "api_no_clerk"],
    ["/api/openings/italian-game", "api_no_clerk"],
    ["/api/openings/index", "api_no_clerk"],
    ["/api/legacy/pickers", "api_no_clerk"],
    ["/api/legacy/pickersx", "api"],
    ["/api/positions", "api_no_clerk"],
    ["/api/positions/kasparov-topalov-1999", "api_no_clerk"],
    ["/api/catalog/legends/paul-morphy", "api_no_clerk"],
    ["/api/catalog/lessons", "api_no_clerk"],
    ["/api/catalogx", "api"],
    // The legacy page's own read (singular) and every member/admin Learn API keep Clerk.
    ["/api/position/cabcdefghijklmnopqrstuvwx", "api"],
    ["/api/learn/progress", "api"],
    ["/api/learn/lessons/morphy-opera-game", "api"],
    ["/api/play/legend/opera-game/resume", "api"],
    ["/api/learn/lessons/morphy-opera-game/progress", "api"],
    ["/api/learn/openings/italian-game/drill", "api"],
    ["/api/admin/legends", "api"],
    ["/api/admin/positions/opera-game/verify", "api"],
    ["/api/internal/revalidate", "api"],
    ["/api/openingsx", "api"],
  ];
  for (const [p, cls] of rows) {
    it(`${p} → ${cls} (switch off and on)`, () => {
      assert.equal(OFF(p), cls);
      assert.equal(ON(p), cls);
    });
  }
});

describe("P8 page classes, LEARN_PUBLIC_V3=on (the new public pages)", () => {
  const rows: [string, RouteClass][] = [
    ["/legends", "public_static"],
    ["/legends/paul-morphy", "public_static"],
    ["/legends/positions", "public_static"],
    ["/legends/positions/kasparov-topalov-1999", "public_static"],
    ["/openings", "public_static"],
    ["/openings/eco/c", "public_static"],
    ["/openings/italian-game", "public_static"],
    ["/learn/legends", "public_static"],
    ["/learn/openings", "public_static"],
    ["/learn/openings/drill/italian-game", "public_static"],
    ["/position/cabcdefghijklmnopqrstuvwx", "public_static"],
    ["/sitemap-positions.xml", "public_static"],
    ["/learn/lessons/morphy-opera-game", "member"],
    ["/learn/lessons/morphy-opera-game/complete", "member"],
    ["/play/legend/kasparov-topalov-1999", "member"],
    ["/legacy/legends", "public"],
    ["/legacy/openings/cabcdefghijklmnopqrstuvwx", "public"],
    ["/legacy/learn/openings", "public"],
    ["/legacy/position/cabcdefghijklmnopqrstuvwx", "member"],
    // Unchanged neighbours.
    ["/learn", "public"],
    ["/learnx", "signed_in"],
    ["/legendsx", "signed_in"],
    ["/positions", "signed_in"],
    ["/play", "member"],
    ["/game/x", "member"],
    ["/r/8kq2xh4m", "public_static"],
    ["/legends/x.php", "scanner"],
  ];
  for (const [p, cls] of rows) it(`${p} → ${cls}`, () => assert.equal(ON(p), cls));
});

describe("P8 page classes, LEARN_PUBLIC_V3 off (today's site: the legacy pages answer and read the session)", () => {
  const rows: [string, RouteClass][] = [
    ["/legends", "public"],
    ["/legends/paul-morphy", "public"],
    ["/openings", "public"],
    ["/openings/cabcdefghijklmnopqrstuvwx", "public"],
    ["/learn/legends", "public"],
    ["/learn/openings", "public"],
    ["/position/cabcdefghijklmnopqrstuvwx", "member"],
    ["/sitemap-positions.xml", "public_static"],
    ["/learn/lessons/morphy-opera-game", "member"],
    ["/play/legend/opera-game", "member"],
    ["/legacy/legends/cabcdefghijklmnopqrstuvwx", "public"],
    ["/legacy/position/cabcdefghijklmnopqrstuvwx", "member"],
  ];
  for (const [p, cls] of rows) it(`${p} → ${cls}`, () => assert.equal(OFF(p), cls));

  it("the live classifier follows the process's switch (unset in unit runs → off)", () => {
    const expected = learnPublicOn() ? ON : OFF;
    for (const p of ["/legends", "/openings/italian-game", "/position/cabcdefghijklmnopqrstuvwx", "/api/legends", "/learn/lessons/x"]) {
      assert.equal(classify(p), expected(p), p);
    }
  });
});

describe("P8 data", () => {
  it("every pattern compiles and none looks like a scanner probe", () => {
    for (const on of [false, true]) {
      const set = p08.p08RouteClasses(on);
      for (const list of [set.publicPages, set.staticPages ?? [], set.memberPages, set.signedInPages, set.noClerkApi]) {
        for (const pattern of list) {
          assert.doesNotThrow(() => compilePattern(pattern), pattern);
          assert.equal(SCANNER.test(pattern.replace(/\(\.\*\)$/, "")), false, pattern);
        }
      }
    }
  });

  it("the switch only adds the static Learn pages; nothing else depends on it", () => {
    const off = p08.p08RouteClasses(false);
    const on = p08.p08RouteClasses(true);
    assert.deepEqual({ ...on, staticPages: undefined }, { ...off, staticPages: undefined });
    assert.deepEqual(
      (on.staticPages ?? []).filter((p) => !(off.staticPages ?? []).includes(p)),
      [...p08.LEARN_STATIC_PAGES],
    );
  });

  it("p08.ts reads the same switch spelling as config/rewrites/p08.mjs", () => {
    const src = readFileSync(fileURLToPath(new URL("./p08.ts", import.meta.url)), "utf8");
    assert.match(src, /return \(env\.LEARN_PUBLIC_V3 \?\? ""\)\.trim\(\) === "on";/);
    assert.match(src, /p08RouteClasses\(learnPublicV3On\(process\.env\)\)/);
    const rewrites = readFileSync(fileURLToPath(new URL("../../../config/rewrites/p08.mjs", import.meta.url)), "utf8");
    assert.match(rewrites, /return \(env\.LEARN_PUBLIC_V3 \?\? ""\)\.trim\(\) === "on";/);
  });

  it("the Clerk-skipping API paths that are not in the matcher's exclusions still reach middleware (so the class decides)", () => {
    const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const require = createRequire(import.meta.url);
    const { getMiddlewareMatchers } = require(path.join(WEB, "node_modules/next/dist/build/analysis/get-page-static-info.js")) as {
      getMiddlewareMatchers: (m: string[], cfg: Record<string, unknown>) => { regexp: string }[];
    };
    const src = readFileSync(path.join(WEB, "middleware.ts"), "utf8");
    const block = src.slice(src.indexOf("matcher: ["));
    const sources = [...block.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]!.replace(/\\\\/g, "\\"));
    const matchers = getMiddlewareMatchers(sources, {}).map((m) => new RegExp(m.regexp));
    const runs = (p: string) => matchers.some((re) => re.test(p));
    for (const p of ["/api/legends", "/api/legends/search", "/api/legends/create", "/api/openings/italian-game", "/api/positions", "/api/positions/opera-game", "/legends", "/learn/lessons/x", "/position/x", "/sitemap-positions.xml"]) {
      assert.equal(runs(p), true, p);
    }
    assert.equal(runs("/api/openings"), false, "P1 already excludes the exact /api/openings from the matcher");
  });
});
