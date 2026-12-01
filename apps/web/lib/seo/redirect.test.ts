// Phase 8 redirects (phase-08 plan §12.1 `redirect.test.ts`, D8-5, §7.5; IC §0.25): `catalogRedirect` is 307 on dev,
// test and an unset app env, 308 in production; the next.config.js rules (config/redirects/p08.mjs + P1's `/try`
// lines) are permanent exactly when APP_ENV=production, and exist only while LEARN_PUBLIC_V3=on.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { allRedirects } from "../../config/redirects/index.mjs";
import { ECO_FAMILY_LETTERS, learnRedirectsPermanent, redirects as p08Redirects, tryRedirects } from "../../config/redirects/p08.mjs";
import { learnPublicV3On } from "../../config/rewrites/p08.mjs";
import { catalogRedirect, learnPublicOn, permanentIn } from "./redirect";

type Redirect = { source: string; destination: string; permanent: boolean; has?: { type: string; key: string; value?: string }[] };

function statusOf(appEnv: string | undefined): { status: number; url: string } {
  try {
    catalogRedirect("/legends/paul-morphy", appEnv);
  } catch (error) {
    assert.ok(isRedirectError(error), "catalogRedirect throws Next's redirect error");
    return { status: getRedirectStatusCodeFromError(error), url: getURLFromRedirectError(error) };
  }
  assert.fail("catalogRedirect returned");
}

describe("catalogRedirect (D8-5)", () => {
  it("307 with NEXT_PUBLIC_APP_ENV=dev and test", () => {
    assert.deepEqual(statusOf("dev"), { status: 307, url: "/legends/paul-morphy" });
    assert.deepEqual(statusOf("test"), { status: 307, url: "/legends/paul-morphy" });
  });

  it("308 in production", () => {
    assert.deepEqual(statusOf("production"), { status: 308, url: "/legends/paul-morphy" });
  });

  it("307 when the app env is unset (a local or CI build that is not production)", () => {
    assert.equal(statusOf(undefined).status, 307);
    assert.equal(statusOf("").status, 307);
    assert.equal(statusOf("Production").status, 307, "exact value only, as lib/env.ts");
  });
});

describe("learnPublicOn ↔ config/rewrites/p08.mjs", () => {
  it("agrees with the rewrite switch for every value", () => {
    for (const v of [undefined, "", "on", " on ", "off", "ON", "1", "true"]) {
      assert.equal(learnPublicOn({ LEARN_PUBLIC_V3: v }), learnPublicV3On({ LEARN_PUBLIC_V3: v }), String(v));
    }
    assert.equal(learnPublicOn({ LEARN_PUBLIC_V3: "on" }), true);
    assert.equal(learnPublicOn({}), false);
  });
});

describe("config/redirects/p08.mjs permanent follows APP_ENV", () => {
  it("permanentIn and the .mjs rule agree", () => {
    for (const v of [undefined, "", "dev", "test", "production", "Production", " production"]) {
      assert.equal(permanentIn({ APP_ENV: v }), learnRedirectsPermanent({ APP_ENV: v }), String(v));
    }
    assert.equal(permanentIn({ APP_ENV: "production" }), true);
    assert.equal(permanentIn({ APP_ENV: "dev" }), false);
    assert.equal(permanentIn({ NEXT_PUBLIC_APP_ENV: "production" }), false, "the config reads APP_ENV, as p03.mjs");
  });

  it("switch off: no P8 rule, and /try keeps P1's permanent /pricing rules byte for byte", () => {
    for (const env of [{}, { LEARN_PUBLIC_V3: "off" }, { APP_ENV: "production" }, { APP_ENV: "dev", LEARN_PUBLIC_V3: "" }]) {
      assert.deepEqual(p08Redirects(env), []);
      assert.deepEqual(tryRedirects(env), [
        { source: "/try", destination: "/pricing", permanent: true },
        { source: "/try/:path*", destination: "/pricing", permanent: true },
      ]);
    }
  });

  for (const [appEnv, permanent] of [["dev", false], ["test", false], [undefined, false], ["production", true]] as const) {
    it(`switch on, APP_ENV=${appEnv ?? "unset"}: every rule ${permanent ? "308" : "307"}`, () => {
      const env = { LEARN_PUBLIC_V3: "on", APP_ENV: appEnv };
      const rules = [...(p08Redirects(env) as Redirect[]), ...(tryRedirects(env) as Redirect[])];
      assert.equal(rules.length, ECO_FAMILY_LETTERS.length + 1 + 2);
      for (const r of rules) assert.equal(r.permanent, permanent, r.source);
    });
  }

  it("switch on: /openings?eco=<letter> (either case) → /openings/eco/<letter>, /learn → /legends, /try → /legends/positions", () => {
    const rules = p08Redirects({ LEARN_PUBLIC_V3: "on" }) as Redirect[];
    const eco = rules.filter((r) => r.source === "/openings");
    assert.deepEqual(
      eco.map((r) => [r.has, r.destination]),
      ECO_FAMILY_LETTERS.map((l) => [[{ type: "query", key: "eco", value: `[${l.toUpperCase()}${l}]` }], `/openings/eco/${l}`]),
    );
    // Next anchors `has` values (^value$): a full ECO code or another letter does not match.
    for (const r of eco) {
      const re = new RegExp(`^${r.has![0]!.value}$`);
      const letter = r.destination.slice(-1);
      assert.ok(re.test(letter) && re.test(letter.toUpperCase()), r.destination);
      for (const other of ["C50", "f", "", "cc", ECO_FAMILY_LETTERS.find((l) => l !== letter)!]) assert.equal(re.test(other), false, `${r.destination} ${other}`);
    }
    // No path rule for an upper-case family letter: Next matches redirect sources case-insensitively, so
    // `/openings/eco/C` → `/openings/eco/c` would also match `/c` and loop (seen in FIX-1).
    assert.equal(rules.some((r) => r.source.startsWith("/openings/eco/")), false);
    assert.deepEqual(rules.filter((r) => r.source === "/learn").map((r) => r.destination), ["/legends"]);
    assert.deepEqual(
      (tryRedirects({ LEARN_PUBLIC_V3: "on" }) as Redirect[]).map((r) => [r.source, r.destination]),
      [["/try", "/legends/positions"], ["/try/:path*", "/legends/positions"]],
    );
  });

  it("the registry: P0's host rule first, the /try lines in P0's place, P8's after P3's, P9's after P8's", () => {
    const all = allRedirects({ LEARN_PUBLIC_V3: "on", APP_ENV: "dev" }) as Redirect[];
    assert.equal(all[0]?.has?.[0]?.type, "host");
    const sources = all.map((r) => r.source);
    assert.ok(sources.indexOf("/try") < sources.indexOf("/review"), "the /try rules stay in P0's block");
    assert.ok(sources.indexOf("/review") < sources.indexOf("/openings"), "P8 after P3");
    // Phase 9's rules come after P8's (config/redirects/index.mjs PHASES, oldest first): /learn is P8's last.
    assert.ok(sources.includes("/learn"));
    assert.ok(sources.lastIndexOf("/openings") < sources.lastIndexOf("/learn"), "/learn closes P8's block");
    const off = allRedirects({ APP_ENV: "dev" }) as Redirect[];
    assert.equal(off.some((r) => r.source === "/openings" || r.source === "/learn"), false);
    assert.equal(off.find((r) => r.source === "/try")?.destination, "/pricing");
  });
});
