// lib/launch/canonical-host.ts (phase-13 plan §12.1 row canonical-host, §7.1 R5): X-Robots-Tag on next. and
// *.vercel.app, never on www.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isCanonicalHost, nonCanonicalNoindex, requestHostOf, requestHostsOf } from "./canonical-host";

const PROD = { NEXT_PUBLIC_APP_ENV: "production" };
const DEV = { NEXT_PUBLIC_APP_ENV: "dev" };

describe("non-canonical noindex", () => {
  it("production: next. and *.vercel.app get the header", () => {
    for (const host of ["next.playchess.tech", "replay-chess-abc123-replaychess007.vercel.app", "replay-chess.vercel.app", "localhost:5900"]) {
      assert.equal(nonCanonicalNoindex(host, PROD), true, host);
    }
  });

  it("production: www (and the apex, before Vercel's redirect) never do", () => {
    for (const host of ["www.playchess.tech", "WWW.PLAYCHESS.TECH", "www.playchess.tech:443", "playchess.tech"]) {
      assert.equal(nonCanonicalNoindex(host, PROD), false, host);
      assert.equal(isCanonicalHost(host), true, host);
    }
  });

  it("outside production the existing rule already says noindex for every host, so this adds nothing", () => {
    for (const host of ["next.playchess.tech", "www.playchess.tech", "x.vercel.app"]) assert.equal(nonCanonicalNoindex(host, DEV), false, host);
    assert.equal(nonCanonicalNoindex("next.playchess.tech", { VERCEL_ENV: "production" }), true, "VERCEL_ENV fallback");
  });

  it("noindex reads the forwarded host first, then Host (the trailing dot of an FQDN dropped)", () => {
    assert.equal(requestHostOf(new Headers({ host: "internal:3000", "x-forwarded-host": "Next.PlayChess.tech., proxy" })), "next.playchess.tech");
    assert.equal(requestHostOf(new Headers({ host: "www.playchess.tech." })), "www.playchess.tech");
    assert.equal(requestHostOf(new Headers()), "");
    assert.equal(nonCanonicalNoindex(requestHostOf(new Headers()), PROD), true, "no host at all is not canonical");
    assert.equal(nonCanonicalNoindex(requestHostOf(new Headers({ host: "www.playchess.tech." })), PROD), false, "the FQDN form of www is www");
  });

  it("the gate's view: every host the request names (verify-1 re-run security finding 1)", () => {
    assert.deepEqual(requestHostsOf(new Headers({ host: "internal:3000", "x-forwarded-host": "Next.PlayChess.tech., proxy" })), ["internal", "next.playchess.tech", "proxy"]);
    assert.deepEqual(requestHostsOf(new Headers({ host: "www.playchess.tech." })), ["www.playchess.tech"]);
    assert.deepEqual(requestHostsOf(new Headers()), []);
  });
});
