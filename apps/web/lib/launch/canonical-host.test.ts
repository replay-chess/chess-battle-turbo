// lib/launch/canonical-host.ts (phase-13 plan §12.1 row canonical-host, §7.1 R5): X-Robots-Tag on every host but the
// public one. fix-r22 A: the public host is the host of NEXT_PUBLIC_SITE_URL (production https://www.playchess.tech,
// fix-r32), not a fixed list.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalHost, isCanonicalHost, nonCanonicalNoindex, requestHostOf, requestHostsOf } from "./canonical-host";

const SITE = "https://www.playchess.tech";
const PROD = { NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_SITE_URL: SITE };
const DEV = { NEXT_PUBLIC_APP_ENV: "dev", NEXT_PUBLIC_SITE_URL: "https://replay-chess-dev-replaychess007-1069.vercel.app" };

describe("non-canonical noindex", () => {
  it("production: the public host (www.playchess.tech, as NEXT_PUBLIC_SITE_URL names it) never gets the header", () => {
    assert.equal(canonicalHost(PROD), "www.playchess.tech");
    for (const host of ["www.playchess.tech", "WWW.PLAYCHESS.TECH", "www.playchess.tech:443", "www.playchess.tech."]) {
      assert.equal(nonCanonicalNoindex(host, PROD), false, host);
      assert.equal(isCanonicalHost(host, PROD), true, host);
    }
    // A CLI production deploy without NEXT_PUBLIC_APP_ENV, only Vercel's own VERCEL_ENV: the same answer.
    assert.equal(nonCanonicalNoindex("www.playchess.tech", { VERCEL_ENV: "production", NEXT_PUBLIC_SITE_URL: SITE }), false);
  });

  it("production: every other host gets it (*.vercel.app, www (Vercel redirects it to the apex), the old playchess.tech)", () => {
    for (const host of ["replay-chess-abc123-replaychess007.vercel.app", "replay-chess.vercel.app", "www.shatranj.tech", "shatranj.life", "shatranj.tech", "playchess.tech", "localhost:5900"]) {
      assert.equal(nonCanonicalNoindex(host, PROD), true, host);
    }
  });

  it("the canonical host follows the deployment's own NEXT_PUBLIC_SITE_URL (no www assumed); without it, production's", () => {
    assert.equal(isCanonicalHost("www.example.org", { NEXT_PUBLIC_SITE_URL: "https://www.example.org" }), true);
    assert.equal(isCanonicalHost("example.org", { NEXT_PUBLIC_SITE_URL: "https://www.example.org" }), false);
    assert.equal(canonicalHost({}), "www.playchess.tech");
  });

  it("outside production the existing rule already says noindex for every host, so this adds nothing", () => {
    for (const host of ["www.playchess.tech", "replay-chess-dev-replaychess007-1069.vercel.app", "x.vercel.app"]) assert.equal(nonCanonicalNoindex(host, DEV), false, host);
  });

  it("noindex reads the forwarded host first, then Host (the trailing dot of an FQDN dropped)", () => {
    assert.equal(requestHostOf(new Headers({ host: "internal:3000", "x-forwarded-host": "WWW.PlayChess.Tech., proxy" })), "www.playchess.tech");
    assert.equal(requestHostOf(new Headers({ host: "www.playchess.tech." })), "www.playchess.tech");
    assert.equal(requestHostOf(new Headers()), "");
    assert.equal(nonCanonicalNoindex(requestHostOf(new Headers()), PROD), true, "no host at all is not canonical");
    assert.equal(nonCanonicalNoindex(requestHostOf(new Headers({ host: "www.playchess.tech." })), PROD), false, "the FQDN form is the host");
  });

  it("the gate's view: every host the request names (verify-1 re-run security finding 1)", () => {
    assert.deepEqual(requestHostsOf(new Headers({ host: "internal:3000", "x-forwarded-host": "Next.PlayChess.tech., proxy" })), ["internal", "next.playchess.tech", "proxy"]);
    assert.deepEqual(requestHostsOf(new Headers({ host: "www.playchess.tech." })), ["www.playchess.tech"]);
    assert.deepEqual(requestHostsOf(new Headers()), []);
  });
});
