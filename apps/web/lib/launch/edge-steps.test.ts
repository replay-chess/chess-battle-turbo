// lib/launch/edge-steps.ts (phase-13 plan §7.1 order "prelaunch → tombstone", §11.3 no oracle; QA package).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { launchEdgeEntry } from "./edge-steps";
import { LEGACY_TOMBSTONES } from "./legacy-tombstones";

const HOSTS = ["www.playchess.tech", "playchess.tech", "replay-chess-git-launch-x.vercel.app", "localhost"];

describe("launchEdgeEntry", () => {
  it("regression: prelaunch-before-tombstone — on the lane a legacy path meets the gate, never the 410 first", () => {
    for (const prefix of LEGACY_TOMBSTONES) {
      assert.equal(launchEdgeEntry("next.playchess.tech", prefix, {}), "gate");
      assert.equal(launchEdgeEntry("NEXT.playchess.tech:443", `${prefix}/x`, {}), "gate");
    }
  });

  it("other hosts: a legacy path is a tombstone, anything else continues", () => {
    for (const host of HOSTS) {
      for (const prefix of LEGACY_TOMBSTONES) assert.equal(launchEdgeEntry(host, prefix, {}), "tombstone", `${host}${prefix}`);
      assert.equal(launchEdgeEntry(host, "/api/me", {}), "continue");
      assert.equal(launchEdgeEntry(host, "/home", {}), "continue");
      assert.equal(launchEdgeEntry(host, "/api/user/syncx", {}), "continue");
    }
  });

  it("the lane's open paths continue (sign-in, SSO callback, internal routes, Next assets)", () => {
    for (const p of ["/sign-in", "/sign-in/factor-one", "/sso-callback", "/api/internal/revalidate", "/_next/static/a.js"]) {
      assert.equal(launchEdgeEntry("next.playchess.tech", p, {}), "continue", p);
    }
    // A static file never reaches the middleware (its matcher); a dotted path that does is gated (verify-1 security F2).
    assert.equal(launchEdgeEntry("next.playchess.tech", "/icon.png", {}), "gate");
  });

  it("PRELAUNCH_HOST moves the lane; the default host is then an ordinary host", () => {
    const env = { PRELAUNCH_HOST: "rehearsal.playchess.tech" };
    assert.equal(launchEdgeEntry("rehearsal.playchess.tech", "/home", env), "gate");
    assert.equal(launchEdgeEntry("next.playchess.tech", "/home", env), "continue");
    assert.equal(launchEdgeEntry("next.playchess.tech", "/api/user/sync", env), "tombstone");
  });
});
