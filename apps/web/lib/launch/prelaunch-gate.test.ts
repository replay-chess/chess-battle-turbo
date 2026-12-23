// lib/launch/prelaunch-gate.ts (phase-13 plan §12.1 row prelaunch-gate, §7.1 R3, §11.3): host × viewer × path → allow
// or 404, and the gate never runs on www.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import {
  PRELAUNCH_HOST_DEFAULT,
  PRELAUNCH_NOT_FOUND_PATH,
  allowListOf,
  bareHost,
  isPrelaunchHost,
  isProductionPreview,
  prelaunchDenied,
  prelaunchStep,
  prelaunchViewerAllowed,
  requestHostsOf,
} from "./prelaunch-gate";

const ENV = { PRELAUNCH_ALLOWLIST: " user_owner1 ,user_owner2,user_smoke ,," };
const HOSTS = {
  www: "www.playchess.tech",
  apex: "playchess.tech",
  next: "next.playchess.tech",
  vercel: "replay-chess-git-launch-replaychess007.vercel.app",
} as const;
type Viewer = { userId: string | null; claims: { md?: unknown } | null };
const VIEWERS: Record<string, Viewer> = {
  anonymous: { userId: null, claims: null },
  allowListed: { userId: "user_smoke", claims: { md: { role: "MEMBER", entitled: true } } },
  admin: { userId: "user_admin9", claims: { md: { role: "ADMIN" } } },
  otherMember: { userId: "user_member7", claims: { md: { role: "MEMBER", entitled: true } } },
};
const PATHS = ["/sign-in", "/sso-callback", "/", "/home", "/api/health", "/api/webhook/clerk", "/api/me"] as const;
const OPEN_PATHS = new Set<string>(["/sign-in", "/sso-callback", "/api/health", "/api/webhook/clerk"]);

/** What the middleware does for one request: pass (no gate), or the gate's allow / 404. */
function outcome(host: string, viewer: Viewer, pathname: string): "pass" | "allow" | "404" {
  const step = prelaunchStep(host, pathname, ENV);
  if (step === "skip") return "pass";
  if (step === "open") return "allow";
  return prelaunchViewerAllowed(viewer.userId, viewer.claims, allowListOf(ENV)) ? "allow" : "404";
}

describe("prelaunch gate: host × viewer × path", () => {
  for (const [hostName, host] of Object.entries(HOSTS)) {
    for (const [viewerName, viewer] of Object.entries(VIEWERS)) {
      for (const pathname of PATHS) {
        const expected =
          hostName !== "next" ? "pass" : OPEN_PATHS.has(pathname) || viewerName === "allowListed" || viewerName === "admin" ? "allow" : "404";
        it(`${hostName} · ${viewerName} · ${pathname} → ${expected}`, () => {
          assert.equal(outcome(host, viewer, pathname), expected);
        });
      }
    }
  }

  it("the gate never runs on www (any path, any viewer)", () => {
    for (const pathname of [...PATHS, "/review/x", "/api/review/x", "/admin"]) {
      assert.equal(prelaunchStep(HOSTS.www, pathname, ENV), "skip", pathname);
      assert.equal(prelaunchStep("WWW.PlayChess.tech:443", pathname, ENV), "skip", pathname);
    }
  });

  it("open paths on the lane: sign-in steps, Next assets, health, webhooks, internal", () => {
    for (const p of ["/sign-in", "/sign-in/factor-one", "/sso-callback/x", "/_next/static/chunks/a.js", "/api/health", "/api/webhook/dodo-payments", "/api/internal/revalidate"]) {
      assert.equal(prelaunchStep(HOSTS.next, p, ENV), "open", p);
    }
    for (const p of ["/sign-up", "/pricing", "/legends/paul-morphy", "/api/games", "/api/webhooks", "/api/healthz", "/sign-inx", "/admin"]) {
      assert.equal(prelaunchStep(HOSTS.next, p, ENV), "check", p);
    }
  });

  it("no file extension opens a path: a dotted path that reaches the middleware is a page or a route (verify-1 security F2)", () => {
    // Real static files never reach the gate (the middleware matcher leaves them out); these do, and must be checked.
    for (const p of ["/sitemap.xml", "/sitemap-openings.xml", "/blog/rss.xml", "/sign-up/x.js", "/sign-in/x.js", "/api/me.json", "/home.css", "/icons/x.png"]) {
      assert.equal(prelaunchStep(HOSTS.next, p, ENV), "check", p);
    }
  });

  it("a production project's preview deployment is gated for every host, fail closed; dev previews and production are not (verify-1 security F3, re-run finding 1)", () => {
    const preview = { ...ENV, VERCEL_ENV: "preview", NEXT_PUBLIC_APP_ENV: "production" };
    assert.equal(isProductionPreview(preview), true);
    for (const host of ["replay-chess-git-launch-replaychess007.vercel.app", "replay-chess-abc123.vercel.app:443", "www.playchess.tech", "next.playchess.tech.", "anything.example", "", null]) {
      assert.equal(isPrelaunchHost(host, preview), true, String(host));
      assert.equal(prelaunchStep(host, "/legends", preview), "check");
      assert.equal(prelaunchStep(host, "/api/health", preview), "open");
    }
    assert.equal(isPrelaunchHost("replay-chess-abc.vercel.app", { ...preview, VERCEL_ENV: "production" }), false, "the production deployment URL (release smoke target)");
    assert.equal(isPrelaunchHost("replay-chess-dev-abc.vercel.app", { ...preview, NEXT_PUBLIC_APP_ENV: "dev" }), false, "the dev project's previews");
    assert.equal(isPrelaunchHost("www.playchess.tech", { ...preview, VERCEL_ENV: "production" }), false);
    assert.equal(isPrelaunchHost("www.playchess.tech", { ...preview, APP_ENV: "production", NEXT_PUBLIC_APP_ENV: undefined }), true, "APP_ENV fallback");
  });

  it("every spelling of the lane host is gated: trailing-dot FQDN, case, port, and any forwarded entry (verify-1 re-run security finding 1)", () => {
    for (const host of ["next.playchess.tech.", "NEXT.PlayChess.Tech.:443", "next.playchess.tech..", " next.playchess.tech "]) {
      assert.equal(isPrelaunchHost(host, ENV), true, host);
      assert.equal(prelaunchStep(host, "/legends", ENV), "check", host);
    }
    const cases: [Record<string, string>, boolean][] = [
      [{ host: "next.playchess.tech", "x-forwarded-host": "www.playchess.tech" }, true],
      [{ host: "next.playchess.tech.", "x-forwarded-host": "www.playchess.tech" }, true],
      [{ host: "internal:3000", "x-forwarded-host": "www.playchess.tech, next.playchess.tech" }, true],
      [{ host: "www.playchess.tech", "x-forwarded-host": "next.playchess.tech." }, true],
      [{ host: "www.playchess.tech", "x-forwarded-host": "www.playchess.tech" }, false],
      [{ host: "www.playchess.tech" }, false],
    ];
    for (const [headers, gated] of cases) {
      assert.equal(prelaunchStep(requestHostsOf(new Headers(headers)), "/legends", ENV) === "check", gated, JSON.stringify(headers));
    }
  });
});

describe("prelaunch gate: configuration", () => {
  it("the host defaults to next.playchess.tech and PRELAUNCH_HOST overrides it", () => {
    assert.equal(isPrelaunchHost("next.playchess.tech:443", {}), true);
    assert.equal(isPrelaunchHost(PRELAUNCH_HOST_DEFAULT, { PRELAUNCH_HOST: "next.example.test" }), false);
    assert.equal(isPrelaunchHost("Next.Example.Test", { PRELAUNCH_HOST: "next.example.test" }), true);
    assert.equal(isPrelaunchHost(null, {}), false);
    assert.equal(bareHost(" Next.PlayChess.Tech:8443 "), "next.playchess.tech");
    assert.equal(bareHost("next.playchess.tech.:443"), "next.playchess.tech");
  });

  it("the allow-list is a trimmed comma list; empty means only admins", () => {
    assert.deepEqual([...allowListOf(ENV)], ["user_owner1", "user_owner2", "user_smoke"]);
    assert.equal(allowListOf({}).size, 0);
    assert.equal(prelaunchViewerAllowed("user_owner1", null, allowListOf({})), false);
    assert.equal(prelaunchViewerAllowed(null, { md: { role: "ADMIN" } }, allowListOf({})), true);
    assert.equal(prelaunchViewerAllowed(null, { md: { role: "admin" } }, allowListOf(ENV)), false, "the role is exact");
  });
});

describe("prelaunch gate: the denied answers", () => {
  it("an API call gets 404 not_found JSON, no-store, noindex", async () => {
    const res = prelaunchDenied(new NextRequest("https://next.playchess.tech/api/me"), "req_9");
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    const body = ErrorEnvelope.parse(await res.json());
    assert.equal(body.error.code, "not_found");
    assert.equal(body.error.requestId, "req_9");
  });

  it("a document is rewritten to the not-found route with 404 (the URL stays)", () => {
    const res = prelaunchDenied(new NextRequest("https://next.playchess.tech/home?x=1"), "req_9");
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("x-middleware-rewrite"), `https://next.playchess.tech${PRELAUNCH_NOT_FOUND_PATH}`);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.ok(PRELAUNCH_NOT_FOUND_PATH.split("/")[1]!.startsWith("_"), "a private folder name: never a route");
  });
});
