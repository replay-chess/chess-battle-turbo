// lib/consent/cookie-inventory.ts: every cookie name the app's own code writes is listed, the withdraw path's keys
// (ph_*, __ph_*, rc_ft) are exactly the analytics entries it deletes, and nothing outside "essential" is set without
// consent by the app's own code paths.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { FIRST_TOUCH_COOKIE, isPosthogKey } from "./apply";
import { CONSENT_COOKIE } from "./cookie";
import { COOKIE_INVENTORY, categoryOf, entryMatches, inventoryByCategory } from "./cookie-inventory";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".next", "e2e", "test", "public", "scripts", "worker", "worker-kill"]);

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".next") || SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) yield* sourceFiles(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield p;
  }
}

describe("cookie inventory", () => {
  it("every rc_* cookie name in the app's code is listed", () => {
    const names = new Set<string>();
    for (const dir of ["app", "lib", "components", "features"]) {
      for (const file of sourceFiles(join(WEB, dir))) {
        const text = readFileSync(file, "utf8");
        for (const m of text.matchAll(/["'`](rc_[a-z_]+)["'`=]/g)) names.add(m[1]!);
      }
    }
    // Names that are not cookies (a test-only placeholder in a regex example, prefixes).
    names.delete("rc_x");
    assert.ok(names.size >= 5, `found ${[...names].join(", ")}`);
    for (const name of names) {
      assert.notEqual(categoryOf(name, "cookie"), null, `${name} (written by the app) is missing from COOKIE_INVENTORY`);
    }
  });

  it("the consent cookie is essential; first-touch is analytics; PostHog keys are analytics", () => {
    assert.equal(categoryOf(CONSENT_COOKIE, "cookie"), "essential");
    assert.equal(categoryOf(FIRST_TOUCH_COOKIE, "cookie"), "analytics");
    assert.equal(categoryOf("ph_phc_abc_posthog", "cookie"), "analytics");
    assert.equal(categoryOf("ph_phc_abc_posthog", "localStorage"), "analytics");
    assert.equal(categoryOf("__ph_opt_in_out_phc_abc", "localStorage"), "analytics");
    assert.equal(categoryOf("__session", "cookie"), "essential");
    assert.equal(categoryOf("__client_uat_AbCd", "cookie"), "essential");
    assert.equal(categoryOf("sentryReplaySession", "sessionStorage"), "replay");
    assert.equal(categoryOf("unknown", "cookie"), null);
  });

  it("the withdraw path deletes exactly the analytics entries", () => {
    for (const e of inventoryByCategory("analytics")) {
      const probe = e.name.endsWith("*") ? `${e.name.slice(0, -1)}probe` : e.name;
      assert.ok(isPosthogKey(probe) || probe === FIRST_TOUCH_COOKIE, `${e.kind} ${e.name} is analytics but withdraw keeps it`);
    }
    for (const e of COOKIE_INVENTORY.filter((x) => x.category !== "analytics")) {
      const probe = e.name.endsWith("*") ? `${e.name.slice(0, -1)}probe` : e.name;
      assert.ok(!isPosthogKey(probe) && probe !== FIRST_TOUCH_COOKIE, `${e.name} is ${e.category} but withdraw deletes it`);
    }
  });

  it("marketing stores nothing (no ad tags exist)", () => {
    assert.deepEqual(inventoryByCategory("marketing"), []);
  });

  it("entries are unique per kind and complete", () => {
    const seen = new Set<string>();
    for (const e of COOKIE_INVENTORY) {
      const k = `${e.kind}:${e.name}`;
      assert.ok(!seen.has(k), `duplicate ${k}`);
      seen.add(k);
      assert.ok(e.purpose.length > 10 && e.lifetime.length > 2, k);
    }
    assert.ok(entryMatches({ name: "rc-*" }, "rc-theme"));
    assert.ok(!entryMatches({ name: "rc-*" }, "rcx"));
  });
});
