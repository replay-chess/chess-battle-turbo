// The launch CSP (config/build/csp.mjs; plan §7.10, decision P13-D31; verify-1 plan-completeness F3).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cspHeaders, cspPolicy } from "../../config/build/csp.mjs";

const PROD = {
  NEXT_PUBLIC_LAUNCH_EDGE: "on",
  NEXT_PUBLIC_SITE_URL: "https://www.playchess.tech",
  NEXT_PUBLIC_MEDIA_URL: "https://media.playchess.tech/x",
  NEXT_PUBLIC_WEBSOCKET_URL: "https://ws-chess.playchess.tech",
  CSP_REPORT_URI: "https://o1.ingest.sentry.io/api/2/security/?sentry_key=abc",
};

test("no header unless the launch switch is on (off: today's headers exactly)", () => {
  assert.deepEqual(cspHeaders({}), []);
  assert.deepEqual(cspHeaders({ ...PROD, NEXT_PUBLIC_LAUNCH_EDGE: "off" }), []);
});

test("report-only at launch with its reporting endpoint; CSP_ENFORCE=on makes it enforcing", () => {
  const [entry] = cspHeaders(PROD);
  assert.equal(entry!.source, "/(.*)");
  assert.equal(entry!.headers[0]!.key, "Content-Security-Policy-Report-Only");
  assert.deepEqual(entry!.headers[1], { key: "Reporting-Endpoints", value: `csp="${PROD.CSP_REPORT_URI}"` });
  assert.ok(!entry!.headers[0]!.value.includes("frame-ancestors"), "ignored (with a warning) in report-only");
  const enforced = cspHeaders({ ...PROD, CSP_ENFORCE: "on" })[0]!.headers[0]!;
  assert.equal(enforced.key, "Content-Security-Policy");
  assert.match(enforced.value, /frame-ancestors 'none'/);
});

test("no endpoint, no report-only header (it would have no effect and warn on every page); enforce needs none", () => {
  assert.deepEqual(cspHeaders({ ...PROD, CSP_REPORT_URI: "" }), []);
  assert.deepEqual(cspHeaders({ ...PROD, CSP_REPORT_URI: "http://evil.example.com/r" }), []);
  assert.equal(cspHeaders({ ...PROD, CSP_REPORT_URI: "http://127.0.0.1:6911/csp" })[0]!.headers.length, 2, "the local sink on loopback");
  assert.equal(cspHeaders({ ...PROD, CSP_REPORT_URI: "", CSP_ENFORCE: "on" })[0]!.headers.length, 1);
});

test("the policy names what the app loads and refuses framing, plugins and foreign forms", () => {
  const p = cspPolicy(PROD);
  const d = Object.fromEntries(p.split("; ").map((x) => [x.split(" ")[0], x.split(" ").slice(1)]));
  assert.deepEqual(d["default-src"], ["'self'"]);
  assert.ok(d["script-src"]!.includes("https://clerk.playchess.tech") && d["script-src"]!.includes("'wasm-unsafe-eval'"));
  assert.ok(d["connect-src"]!.includes("wss://ws-chess.playchess.tech"), "the socket origin as wss");
  assert.ok(d["img-src"]!.includes("https://media.playchess.tech"), "the media origin (no path)");
  assert.deepEqual(d["worker-src"], ["'self'", "blob:"]);
  assert.deepEqual(d["object-src"], ["'none'"]);
  assert.deepEqual(d["report-uri"], [PROD.CSP_REPORT_URI]);
  assert.deepEqual(d["report-to"], ["csp"]);
  assert.ok(d["script-src"]!.includes("https://*.protect.clerk.com") && d["connect-src"]!.includes("https://*.protect.clerk.com") && d["connect-src"]!.includes("https://*.protect.clerk.com:*"), "Clerk's bot protection, its probe ports too");
  assert.deepEqual(cspPolicy(PROD, { enforce: true }).split("; ").find((x) => x.startsWith("frame-ancestors")), "frame-ancestors 'none'");
  // no report-uri for a missing or non-https (non-loopback) value
  assert.ok(!cspPolicy({ ...PROD, CSP_REPORT_URI: "" }).includes("report-uri"));
  assert.ok(!cspPolicy({ ...PROD, CSP_REPORT_URI: "http://x" }).includes("report-uri"));
  // a local build: a ws:// socket origin
  assert.ok(cspPolicy({ NEXT_PUBLIC_WEBSOCKET_URL: "ws://localhost:5902" }).includes("ws://localhost:5902"));
});

test("img-src allows exactly next.config.js remotePatterns' hosts: none of its own (verify-1 re-run N3, P4 D4-26)", async () => {
  const policy = (hosts?: string[]) => {
    const p = cspHeaders(PROD, hosts ? { imageHosts: hosts } : {})[0]!.headers[0]!.value;
    return p.split("; ").find((x) => x.startsWith("img-src"))!.split(" ").slice(1);
  };
  assert.deepEqual(policy(), ["'self'", "data:", "blob:", "https://media.playchess.tech"]);
  assert.deepEqual(policy(["img.clerk.com", "images.clerk.dev"]), ["'self'", "data:", "blob:", "https://img.clerk.com", "https://images.clerk.dev", "https://media.playchess.tech"]);
  assert.ok(policy(["images.chesscomfiles.com"]).includes("https://images.chesscomfiles.com"), "only while remotePatterns has it");
  // The built config: the CSP's img-src hosts are remotePatterns' hosts.
  const prev = { ...process.env };
  Object.assign(process.env, { NEXT_PUBLIC_LAUNCH_EDGE: "on", CSP_REPORT_URI: "https://csp.example.test/r" });
  try {
    const cfg = (await import("../../next.config.js")).default as { images: { remotePatterns: { hostname: string }[] }; headers: () => Promise<{ headers: { key: string; value: string }[] }[]> };
    const all = (await cfg.headers()).flatMap((h) => h.headers);
    const csp = all.find((h) => h.key === "Content-Security-Policy-Report-Only")!.value;
    const img = csp.split("; ").find((x) => x.startsWith("img-src"))!.split(" ").filter((x) => x.startsWith("https://"));
    assert.deepEqual(img.map((u) => new URL(u).hostname).sort(), cfg.images.remotePatterns.map((p) => p.hostname).sort());
  } finally {
    for (const k of ["NEXT_PUBLIC_LAUNCH_EDGE", "CSP_REPORT_URI"]) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
});
