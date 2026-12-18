// Phase 9 route classes (phase-09 plan §7.6, §11.1; interface check §0.1–§0.3): the challenge accept page and the shared
// position are public (they have signed-out states); the Play hub stays a member page; the P9 APIs keep the default
// "api" class (Clerk runs: CHL-3/4/5 and SP-3 share the public GETs' paths and need a session).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { classify, compilePattern, SCANNER } from "./index";
import * as p09 from "./p09";

describe("P9 route classes", () => {
  const rows: [string, ReturnType<typeof classify>][] = [
    // Public: the accept page (8-character codes and legacy cuids share the segment) and the shared position.
    ["/join/8KQ2XM7P", "public"],
    ["/join/8kq2xm7p", "public"],
    ["/join/cm3k9x2p10007slzpqa8hd4fe", "public"],
    ["/join/8KQ2XM7P/", "public"],
    ["/s/8kq2xh4m", "public"],
    ["/s/8KQ2XH4M", "public"],
    // Unchanged around them.
    ["/join", "member"],
    // P12 (p12.ts): the tournament invite page is public while tournaments-v3 may be on at the edge.
    ["/join-tournament/ABC123", "public"],
    ["/joinx", "signed_in"],
    ["/s", "signed_in"],
    ["/settings", "signed_in"],
    ["/sitemap.xml", "public"],
    // The hub and its pages stay member pages (P1's `/play(.*)`).
    ["/play", "member"],
    ["/play/online", "member"],
    ["/play/friend/8KQ2XM7P", "member"],
    ["/playlist", "signed_in"],
    ["/queue", "member"],
    ["/challenge/new", "member"],
    ["/game/cm3k9x2p10007slzpqa8hd4fe", "member"],
    // The P9 APIs keep the default class: Clerk runs, route() answers 401/402 (and the public GETs never read it).
    ["/api/challenges", "api"],
    ["/api/challenges/8KQ2XM7P", "api"],
    ["/api/challenges/8KQ2XM7P/accept", "api"],
    ["/api/challenges/8KQ2XM7P/decline", "api"],
    ["/api/shared-positions", "api"],
    ["/api/shared-positions/8kq2xh4m", "api"],
    ["/api/me/preferences", "api"],
    // The OG images are already public and outside the matcher (P1 `/og(.*)`).
    ["/og/challenge/8KQ2XM7P", "public"],
    ["/og/position/8kq2xh4m", "public"],
  ];
  for (const [path, cls] of rows) it(`${path} → ${cls}`, () => assert.equal(classify(path), cls));

  it("lists exactly the two public patterns and nothing else", () => {
    assert.deepEqual(p09.publicPages, ["/join/(.*)", "/s/(.*)"]);
    assert.deepEqual(p09.memberPages, []);
    assert.deepEqual(p09.signedInPages, []);
    assert.deepEqual(p09.noClerkApi, []);
  });

  it("`/join/(.*)` covers paths below /join/ only, so P1's `/join` and `/join-tournament` keep their class", () => {
    const join = compilePattern("/join/(.*)");
    assert.equal(join.test("/join"), false);
    assert.equal(join.test("/join-tournament/x"), false);
    assert.equal(join.test("/join/8KQ2XM7P"), true);
    assert.equal(compilePattern("/s/(.*)").test("/settings"), false);
  });

  it("no P9 path looks like a scanner probe", () => {
    for (const p of ["/join/8KQ2XM7P", "/s/8kq2xh4m", "/play/online", "/api/challenges/8KQ2XM7P/accept", "/api/me/preferences"]) {
      assert.equal(SCANNER.test(p), false, p);
    }
  });

  it("the bearer pages answer noindex and Referrer-Policy: no-referrer from next.config.js headers() (plan §7.6, §11.3)", () => {
    const config = readFileSync(new URL("../../../next.config.js", import.meta.url), "utf8");
    /** The header entry of one `source` (up to the next entry). */
    const entryOf = (source: string) => {
      const at = config.indexOf(`source: "${source}"`);
      assert.ok(at >= 0, `${source} has a headers() entry`);
      const next = config.indexOf("source:", at + 8);
      return config.slice(at, next < 0 ? undefined : next);
    };
    for (const source of ["/join/:code", "/s/:code"]) {
      assert.ok(entryOf(source).includes(`{ key: "X-Robots-Tag", value: "noindex" }`), `${source} is noindex`);
    }
    // regression: p09-bearer-codes-in-telemetry (verify-1 security F1): the code never leaves in a Referer header.
    for (const source of ["/join/:code", "/s/:code", "/play/friend/:code"]) {
      assert.ok(entryOf(source).includes(`{ key: "Referrer-Policy", value: "no-referrer" }`), `${source} sends no referrer`);
    }
    assert.match(config, /transpilePackages: \[[^\]]*"@repo\/domain"/, "@repo/domain ships TypeScript source");
  });
});
