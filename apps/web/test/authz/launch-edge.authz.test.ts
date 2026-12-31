// The launch-edge authorisation rows (test/authz/launch-edge.ts; phase-13 plan §12.2, §11.3; QA package).
//
// Unit: every row's outcome is what middleware.ts does with lib/launch/* (the matcher compiled by Next, then the
// launch-edge entry, the gate with the row's session, the tombstones after the gate), and the noindex table is what
// a production build adds. HTTP (opt-in): with AUTHZ_BASE_URL (a running NEXT_PUBLIC_LAUNCH_EDGE=on build, e.g. the
// harness' `next start` of .next-p13edge) and AUTHZ_LAUNCH_EDGE=1, every anonymous row is called with the row's host as
// `x-forwarded-host` and must answer its status and outcome. The signed-in rows run in e2e/specs/launch/launch-edge.spec.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { classify } from "@/lib/auth/route-classes";
import { nonCanonicalNoindex, requestHostOf, requestHostsOf } from "@/lib/launch/canonical-host";
import { launchEdgeEntry } from "@/lib/launch/edge-steps";
import { LEGACY_NOT_FOUND, LEGACY_TOMBSTONES, RELOAD_HEADER, isLegacyTombstone } from "@/lib/launch/legacy-tombstones";
import { allowListOf, isPrelaunchHost, prelaunchStep, prelaunchViewerAllowed } from "@/lib/launch/prelaunch-gate";
import { LANE_REWRITES, LANE_REWRITE_SOURCES, rewrites as p13Rewrites } from "../../config/rewrites/p13.mjs";
import {
  ACTOR_SESSIONS,
  LAUNCH_EDGE_HOSTS,
  LAUNCH_EDGE_REQUEST_HEADERS,
  LAUNCH_EDGE_ROWS,
  NOINDEX_IN_PRODUCTION,
  UNIT_ALLOWLIST,
  type LaunchEdgeOutcome,
  type LaunchEdgeRow,
} from "./launch-edge";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENV = { PRELAUNCH_ALLOWLIST: UNIT_ALLOWLIST } as const;

/** The middleware matcher, compiled by Next exactly as the build does (route-classes.test.ts does the same). */
function middlewareRuns(): (pathname: string) => boolean {
  const require = createRequire(import.meta.url);
  const { getMiddlewareMatchers } = require(path.join(WEB, "node_modules/next/dist/build/analysis/get-page-static-info.js")) as {
    getMiddlewareMatchers: (m: string[], cfg: Record<string, unknown>) => { regexp: string }[];
  };
  const src = readFileSync(path.join(WEB, "middleware.ts"), "utf8");
  const block = src.slice(src.indexOf("matcher: ["));
  const sources = [...block.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]!.replace(/\\\\/g, "\\"));
  const matchers = getMiddlewareMatchers(sources, {}).map((m) => new RegExp(m.regexp));
  return (p) => matchers.some((re) => re.test(p));
}
const runs = middlewareRuns();

/** config/rewrites/p13.mjs's lane rewrites, compiled with Next's own path-to-regexp (a LAUNCH_EDGE build). */
function laneRewrites(): (pathname: string) => boolean {
  const require = createRequire(import.meta.url);
  const { pathToRegexp } = require(path.join(WEB, "node_modules/next/dist/compiled/path-to-regexp/index.js")) as {
    pathToRegexp: (source: string, keys?: unknown[], opts?: Record<string, unknown>) => RegExp;
  };
  const res = LANE_REWRITES.map(({ source, query }) => ({
    re: pathToRegexp(source, [], { strict: true, sensitive: false, delimiter: "/" }),
    query: query ? { key: query.key, re: new RegExp(`^${query.value}$`) } : null,
  }));
  return (p) => {
    const url = new URL(p, "http://x");
    return res.some(({ re, query }) => re.test(url.pathname) && (!query || query.re.test(url.searchParams.get(query.key) ?? "\u0000")));
  };
}
const laneRewritten = laneRewrites();

/** The hosts a row's request names (Host and every X-Forwarded-Host entry), as the middleware reads them. */
const hostsOf = (row: LaunchEdgeRow) => requestHostsOf(new Headers(LAUNCH_EDGE_REQUEST_HEADERS[row.host]));

/** middleware.ts's launch-edge decision for a row (a LAUNCH_EDGE build). */
function decide(row: LaunchEdgeRow): LaunchEdgeOutcome {
  const host = hostsOf(row);
  if (isPrelaunchHost(host, ENV) && laneRewritten(row.path)) return "lane_rewrite";
  const pathname = new URL(row.path, "http://x").pathname;
  if (!runs(pathname)) return "unmatched";
  const entry = launchEdgeEntry(host, row.path, ENV);
  if (entry === "tombstone") return "gone";
  if (entry === "gate") {
    const s = ACTOR_SESSIONS[row.actor];
    if (!prelaunchViewerAllowed(s.userId, s.claims, allowListOf(ENV))) return "lane_404";
    return isLegacyTombstone(row.path) ? "gone" : "pass";
  }
  return prelaunchStep(host, row.path, ENV) === "open" ? "lane_open" : "pass";
}

describe("launch-edge authorisation rows (unit)", () => {
  it("ids are unique", () => {
    const ids = LAUNCH_EDGE_ROWS.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  for (const row of LAUNCH_EDGE_ROWS) {
    it(`${row.id}: ${row.actor} ${row.method} ${LAUNCH_EDGE_HOSTS[row.host]}${row.path} → ${row.outcome}`, () => {
      assert.equal(decide(row), row.outcome);
    });
  }

  it("every tombstone prefix has a `gone` row and every kept-as-404 prefix a `pass` row", () => {
    for (const prefix of LEGACY_TOMBSTONES) {
      assert.ok(LAUNCH_EDGE_ROWS.some((r) => r.outcome === "gone" && r.path === prefix), `no gone row for ${prefix}`);
    }
    for (const prefix of Object.keys(LEGACY_NOT_FOUND)) {
      assert.ok(LAUNCH_EDGE_ROWS.some((r) => r.outcome === "pass" && r.path.startsWith(`${prefix}/`)), `no pass row for ${prefix}`);
    }
  });

  it("the lane rows cover every actor and every route class the gate sees", () => {
    const lane = LAUNCH_EDGE_ROWS.filter((r) => r.host === "next");
    for (const actor of Object.keys(ACTOR_SESSIONS)) assert.ok(lane.some((r) => r.actor === actor), `no lane row for ${actor}`);
    const gated = new Set(lane.filter((r) => r.outcome === "lane_404").map((r) => classify(r.path)));
    for (const cls of ["public", "signed_in", "member", "api", "api_no_clerk", "public_static"] as const) {
      assert.ok(gated.has(cls), `no gated ${cls} row on the lane`);
    }
  });

  it("a legacy path on the lane: 404 before the gate lets the viewer in, 410 after (no oracle)", () => {
    const before = LAUNCH_EDGE_ROWS.filter((r) => r.host === "next" && isLegacyTombstone(r.path) && r.actor !== "allowListed");
    assert.ok(before.length >= 2);
    for (const r of before) assert.equal(r.outcome, "lane_404", r.id);
    assert.ok(LAUNCH_EDGE_ROWS.some((r) => r.host === "next" && r.actor === "allowListed" && r.outcome === "gone"));
  });

  it("an allowed viewer's cross-site API mutation on the lane is a row (403, P1 step 4)", () => {
    const row = LAUNCH_EDGE_ROWS.find((r) => r.crossSite && r.host === "next");
    assert.ok(row && row.status === 403 && row.actor === "allowListed" && classify(row.path) === "api");
  });

  it("the lane rewrites exist only on a LAUNCH_EDGE build, for every spelling of the lane host and no other host", () => {
    assert.deepEqual(p13Rewrites({}), { beforeFiles: [], afterFiles: [], fallback: [] });
    const on = p13Rewrites({ NEXT_PUBLIC_LAUNCH_EDGE: "on" }).beforeFiles;
    assert.equal(on.length, LANE_REWRITE_SOURCES.length * 2);
    const hostRule = (r: (typeof on)[number]) => r.has!.find((h) => h.type === "host" || h.type === "header")!;
    const matches = (r: (typeof on)[number], value: string) => new RegExp(`^${hostRule(r).value}$`).test(value);
    for (const r of on) {
      assert.equal(r.destination, "/_rc/not-found");
      // Next lower-cases `Host` and drops its port before matching; a header keeps what the client sent.
      const lane = hostRule(r).type === "host" ? ["next.playchess.tech", "next.playchess.tech."] : ["next.playchess.tech", "NEXT.PlayChess.Tech.:443", "www.playchess.tech, next.playchess.tech", " next.playchess.tech ,proxy"];
      for (const v of lane) assert.ok(matches(r, v), `${r.source} ${v}`);
      for (const v of ["www.playchess.tech", "notnext.playchess.tech", "next.playchess.tech.evil.com", "www.playchess.tech, proxy"]) assert.ok(!matches(r, v), `${r.source} ${v}`);
    }
    // A preview deployment of the production project is the lane: its rewrites carry no host condition at all.
    const preview = p13Rewrites({ NEXT_PUBLIC_LAUNCH_EDGE: "on", VERCEL_ENV: "preview", NEXT_PUBLIC_APP_ENV: "production" }).beforeFiles;
    assert.equal(preview.length, LANE_REWRITE_SOURCES.length);
    for (const r of preview) assert.ok(!(r.has ?? []).some((h) => h.type === "host" || h.type === "header"), r.source);
    const prod = p13Rewrites({ NEXT_PUBLIC_LAUNCH_EDGE: "on", VERCEL_ENV: "production", NEXT_PUBLIC_APP_ENV: "production" }).beforeFiles;
    assert.ok(prod.every((r) => !matches(r, "replay-chess-abc.vercel.app")), "the production deployment URL is not a lane");
  });

  it("noindex: a production build adds it on every host but the public one (www.playchess.tech)", () => {
    // The public host is the build's NEXT_PUBLIC_SITE_URL: named here, so the table does not depend on the runner's own
    // value (CI's e2e job sets http://localhost:3000, which made the public host non-canonical: run 53001453692).
    const production = { NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_SITE_URL: `https://${LAUNCH_EDGE_HOSTS.www}` };
    for (const [key, host] of Object.entries(LAUNCH_EDGE_HOSTS)) {
      // The production hosts as Vercel sends them: the forwarded host and the same `Host`.
      const hostOf = requestHostOf(new Headers(LAUNCH_EDGE_REQUEST_HEADERS[key as keyof typeof LAUNCH_EDGE_HOSTS]));
      assert.equal(nonCanonicalNoindex(hostOf, production), NOINDEX_IN_PRODUCTION[key as keyof typeof LAUNCH_EDGE_HOSTS], host);
      // Outside production every response already carries it (lib/auth/route-classes/rules.ts), so nothing is added.
      assert.equal(nonCanonicalNoindex(hostOf, { ...production, NEXT_PUBLIC_APP_ENV: "test" }), false, host);
    }
  });
});

// ── HTTP: the anonymous rows against a running LAUNCH_EDGE build ─────────────────────────────────────────────────────

/** One request with exactly these headers (node:http: fetch never sends a `Host` of its own), redirects not followed. */
function send(method: string, url: string, headers: Record<string, string>, body?: string): Promise<{ status: number; headers: Headers; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : v);
        resolve({ status: res.statusCode ?? 0, headers: h, text: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}
const BASE_URL = process.env.AUTHZ_BASE_URL?.replace(/\/$/, "");
const EDGE = process.env.AUTHZ_LAUNCH_EDGE === "1";

describe("launch-edge authorisation rows over HTTP (AUTHZ_BASE_URL + AUTHZ_LAUNCH_EDGE=1)", { skip: !BASE_URL || !EDGE }, () => {
  const rows = LAUNCH_EDGE_ROWS.filter((r) => r.layer === "http");

  for (const row of rows) {
    it(`${row.id}: ${row.method} ${LAUNCH_EDGE_HOSTS[row.host]}${row.path}`, async () => {
      const api = row.path.startsWith("/api/");
      const res = await send(row.method, `${BASE_URL}${row.path}`, {
        ...LAUNCH_EDGE_REQUEST_HEADERS[row.host],
        // Not `text/html`: Clerk's development instance answers a cookie-less HTML request with its handshake
        // redirect (a production instance does not), which would hide the gate's answer.
        accept: api ? "application/json" : "*/*",
        ...(row.method === "POST" ? { "content-type": "application/json" } : {}),
      }, row.method === "POST" ? "{}" : undefined);
      const text = res.text;
      if (row.status !== undefined) assert.equal(res.status, row.status, `${row.id}: status ${res.status}`);

      if (row.outcome === "gone") {
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.equal(res.headers.get(RELOAD_HEADER), "1");
        const env = ErrorEnvelope.parse(JSON.parse(text));
        assert.equal(env.error.code, "gone");
      }
      if (row.outcome === "lane_404") {
        assert.equal(res.status, 404);
        assert.match(res.headers.get("cache-control") ?? "", /no-store/);
        assert.match(res.headers.get("x-robots-tag") ?? "", /noindex/);
        if (api) assert.equal(ErrorEnvelope.parse(JSON.parse(text)).error.code, "not_found");
        // The not-found page, with no product content of the lane and no sign of a staging site.
        else assert.doesNotMatch(text, /next\.playchess\.tech|staging|pre-launch/i);
      }
      if (row.outcome === "lane_rewrite") {
        assert.equal(res.status, 404);
        // The root not-found page (Next marks it noindex), with nothing of the lane.
        assert.match(text, /<meta name="robots" content="noindex"/);
        assert.doesNotMatch(text, /next\.playchess\.tech|staging|pre-launch|Create Your Account/i);
      }
      if (row.outcome === "unmatched" || row.outcome === "lane_open" || row.outcome === "pass") {
        // Never the gate's answer.
        assert.ok(!(res.status === 404 && /"code":"not_found","message":"Not found\."/.test(text)), `${row.id} got the lane 404`);
        assert.notEqual(res.status, 410, `${row.id} got a tombstone`);
        // Never a server error either (verify-1 re-run security finding 3: dotted page paths answered 500).
        assert.ok(res.status < 500, `${row.id}: status ${res.status}`);
      }
      if (row.id === "lane-unmatched-robots") assert.match(text, /Disallow: \/\s*$/m);
    });
  }
});
