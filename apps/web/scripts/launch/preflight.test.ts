// Launch preflight, whole runs (P13-D3; plan §8.1). Never contacts a real service:
//   1. the registry: 27 checks P0-P26 in order, P0 and P16 the only hard blockers, tick ids unique and owned;
//   2. an OFFLINE run on this tree (no LAUNCH_LIVE_READS): every check reports, every live part is needs-owner with no
//      request at all, the local results are the tree's (P2 rules green with the m10 waiver, P19 red while
//      images.chesscomfiles.com is in remotePatterns, P24 green), the table has 27 rows and the CLI exits 1;
//   3. a LIVE run against the loopback fake API (scripts/ops/lib/fake-api.ts, P13-I): every vendor read goes to the fake,
//      the allow-list is enforced on the real host names, I's monitoring `--check`s and H's dns.ts run in-process, the
//      verdicts follow the fake's answers (Hobby plan → P16 red, a dev branch in the production project → P17 red, …),
//      and no token is printed.
// gitleaks and `pnpm licenses` are local tools; here they are replaced by fixed answers (the acceptance run in the
// hand-back runs the real ones). Database parts: preflight.int.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { FakeApi, FetchGuard } from "../../../../scripts/ops/lib/fake-api";
import { createContext, type ExecResult, type PreflightContext } from "./lib/preflight/context";
import { PREFLIGHT_CHECKS, PREFLIGHT_STAGES } from "./lib/preflight/index";
import { REQUIRED_RECORDS } from "./lib/preflight/p09-dns";
import { main, parseArgs, renderReport, runPreflight, type PreflightReport } from "./preflight";
import { REPO_ROOT } from "./lib/variant";
import { ORG_SETTINGS, WEBHOOK_EVENTS } from "../billing/polar-setup";

// The repository root is a CommonJS package: its scripts/ops modules are imported dynamically (a static named import of
// them from this ESM package fails at link time).
const { UPTIMEROBOT_WRITE_METHODS, guardFetchToLoopback, installSentryFake, installUptimeRobotFake, startFakeApi } = (await import("../../../../scripts/ops/lib/fake-api")) as typeof import("../../../../scripts/ops/lib/fake-api");
const { main: sentryMain } = (await import("../../../../scripts/ops/sentry-alerts")) as typeof import("../../../../scripts/ops/sentry-alerts");
const { main: uptimeMain } = (await import("../../../../scripts/ops/uptimerobot")) as typeof import("../../../../scripts/ops/uptimerobot");

const tmp = mkdtempSync(path.join(tmpdir(), "p13-d3-preflight-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/**
 * Local tools: gitleaks writes an empty report, `pnpm licenses` answers a small clean tree, and the origin remote is the
 * project's GitHub repository (P25 reads it; a clone from a local path, a fork or an SSH alias would otherwise turn P25
 * into needs-owner: ci-resume 2026-12-24, a clean clone of the commit); everything else is real.
 */
function exec(cmd: string, args: readonly string[], o: { cwd?: string } = {}): ExecResult {
  if (cmd === "git" && args.join(" ") === "remote get-url origin") return { status: 0, stdout: "https://github.com/replay-chess/chess-battle-turbo.git\n", stderr: "" };
  if (cmd === "gitleaks") {
    const i = args.indexOf("--report-path");
    writeFileSync(args[i + 1]!, "[]");
    return { status: 0, stdout: "", stderr: "" };
  }
  if (cmd === "pnpm" && args[0] === "licenses") return { status: 0, stdout: JSON.stringify({ MIT: [{ name: "zod", versions: ["4.0.0"], license: "MIT" }], "GPL-3.0": [{ name: "stockfish", versions: ["18.0.5"], license: "GPL-3.0" }] }), stderr: "" };
  const r = spawnSync(cmd, [...args], { cwd: o.cwd ?? REPO_ROOT, encoding: "utf8" });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const allTicksFile = path.join(tmp, "ticks.json");
writeFileSync(
  allTicksFile,
  JSON.stringify({ ticks: Object.fromEntries(PREFLIGHT_CHECKS.flatMap((c) => c.ticks ?? []).map((t) => [t.id, { by: "owner", at: "2026-12-15" }])) }),
);
const noTicksFile = path.join(tmp, "none.json");
const NOW = new Date("2026-12-16T12:00:00Z");

const row = (r: PreflightReport, id: string) => r.rows.find((x) => x.id === id)!;
const part = (r: PreflightReport, id: string, name: string) => row(r, id).parts.find((p) => p.name === name);

describe("the check registry", () => {
  it("27 checks P0-P26 in plan order; P0 and P16 are the hard blockers; tick ids unique and per check", () => {
    assert.deepEqual(PREFLIGHT_CHECKS.map((c) => c.id), Array.from({ length: 27 }, (_, i) => `P${i}`));
    assert.deepEqual(PREFLIGHT_CHECKS.filter((c) => c.hardBlocker).map((c) => c.id), ["P0", "P16"]);
    const ids = PREFLIGHT_CHECKS.flatMap((c) => (c.ticks ?? []).map((t) => t.id));
    assert.equal(new Set(ids).size, ids.length);
    for (const c of PREFLIGHT_CHECKS) {
      assert.ok(c.title.length > 10, c.id);
      assert.ok(["local", "live", "owner"].includes(c.kind), c.id);
    }
    assert.deepEqual(PREFLIGHT_STAGES["t-21d"], ["P0", "P16", "P17", "P18", "P19", "P20"]);
  });

  it("parseArgs: stages, --only, inputs; refuses unknown arguments, bad dates and a non-loopback fake", async () => {
    assert.deepEqual(parseArgs(["--stage", "t-21d"]).only, ["P0", "P16", "P17", "P18", "P19", "P20"]);
    assert.equal(parseArgs(["--stage", "t-1d"]).only, null);
    assert.deepEqual(parseArgs(["--only", "p0,P16"]).only, ["P0", "P16"]);
    assert.equal(parseArgs(["--launch-date", "2027-01-10"]).context.inputs!.launchDate!.toISOString(), "2027-01-10T00:00:00.000Z");
    const out: string[] = [];
    assert.equal(await main(["--nope"], (s) => out.push(s)), 2);
    assert.equal(await main(["--only", "P99"], (s) => out.push(s)), 2);
    assert.equal(await main(["--launch-date", "tomorrow"], (s) => out.push(s)), 2);
    assert.equal(await main(["--fake-base", "https://api.vercel.com"], (s) => out.push(s)), 2);
    // P6's retired-billing acknowledgement names the exact count (security review H1).
    assert.doesNotThrow(() => parseArgs(["--ack-retired-billing=3"]));
    assert.equal(await main(["--ack-retired-billing=many"], (s) => out.push(s)), 2);
    assert.equal(await main(["--ack-retired-billing"], (s) => out.push(s)), 2);
  });

  it("--list-ticks prints every tick id with what it confirms", async () => {
    const out: string[] = [];
    assert.equal(await main(["--list-ticks"], (s) => out.push(s), { env: {}, ticksFile: noTicksFile }), 0);
    const ticks = PREFLIGHT_CHECKS.flatMap((c) => c.ticks ?? []);
    assert.equal(out.length, ticks.length + 1);
    for (const t of ticks) assert.ok(out.some((l) => l.includes(t.id) && l.includes(t.what)), t.id);
  });
});

describe("an offline run on this tree (no live reads)", () => {
  let guard: FetchGuard;
  let report: PreflightReport;

  before(async () => {
    guard = guardFetchToLoopback();
    const ctx = createContext({ env: {}, argv: [], now: NOW, exec, ticksFile: noTicksFile });
    report = await runPreflight(ctx);
  });
  after(() => guard.restore());

  it("reports all 27 checks and reaches no network", () => {
    assert.equal(report.rows.length, 27);
    assert.equal(report.live, false);
    assert.deepEqual(guard.urls, [], "an offline run sends no request");
    assert.deepEqual(guard.refused, []);
  });

  it("every live part is needs-owner (not checked), never a pass or a fail", () => {
    for (const r of report.rows) for (const p of r.parts) if (p.group === "not-live") assert.equal(p.status, "needs-owner", `${r.id} ${p.name}`);
    for (const id of ["P0", "P3", "P4", "P7", "P9", "P10", "P11", "P12", "P15", "P16", "P17", "P25"]) {
      assert.ok(row(report, id).parts.some((p) => p.group === "not-live"), `${id} has a live part`);
      assert.notEqual(row(report, id).status, "pass", id);
    }
  });

  it("local results are this tree's: P2 rules green (m10 waiver), P19 green (the Chess.com host removed), P21 local half and P24 green, P0/P16 hard blockers red", () => {
    for (const n of ["variant folders", "contract files", "key_moments", "lock_timeout", "ADD VALUE alone"]) assert.equal(part(report, "P2", n)?.status, "pass", n);
    assert.equal(part(report, "P2", "drift")?.status, "needs-owner");
    assert.equal(row(report, "P19").status, "pass");
    assert.match(row(report, "P19").detail, /images\.chesscomfiles\.com absent/);
    for (const r of ["app/api/coach/messages/route.ts", "app/api/coach/messages/[ref]/retry/route.ts"]) assert.equal(part(report, "P21", r)?.status, "pass");
    assert.equal(row(report, "P24").status, "pass");
    assert.equal(part(report, "P20", "gitleaks")?.status, "pass");
    assert.equal(part(report, "P18", "npm licences")?.status, "pass");
    assert.deepEqual(report.hardBlockersRed, ["P0", "P16"]);
    assert.equal(report.green, false);
  });

  it("prints one table with 27 rows and the summary; the CLI exits 1", async () => {
    const text = renderReport(report);
    for (let i = 0; i <= 26; i++) assert.match(text, new RegExp(`^P${i}\\s+(PASS|FAIL|OWNER)\\s`, "m"));
    assert.match(text, /HARD BLOCKER red: P0, P16/);
    assert.match(text, /preflight: NOT GREEN/);
    const out: string[] = [];
    // P0 (a hard blocker, red on this tree) keeps the CLI's exit 1; P19 is green now.
    assert.equal(await main(["--only", "P0,P19,P21"], (s) => out.push(s), { env: {}, exec, ticksFile: noTicksFile }), 1);
    assert.equal(await main(["--only", "P24", "--json"], (s) => out.push(s), { env: {}, exec, ticksFile: noTicksFile }), 0);
    assert.equal((JSON.parse(out.at(-1)!) as PreflightReport).rows[0]!.id, "P24");
  });
});

// ── live, against the loopback fake ───────────────────────────────────────────────────────────────────────────────
const TOKENS = {
  VERCEL_API_TOKEN: "vercel-token-canary-123",
  VERCEL_TEAM_ID: "team_rc",
  VERCEL_PROJECT_ID_PROD: "prj_rc",
  NEON_API_KEY: "neon-key-canary-456",
  NEON_PROJECT_ID: "withered-test-00000000",
  RESEND_API_KEY: "re_canary_789",
  OPENROUTER_API_KEY: "sk-or-canary-000",
  SENTRY_ALERTS_TOKEN: "sentry-canary",
  SENTRY_ALERT_EMAIL: "owner@example.test",
  UPTIMEROBOT_API_KEY: "ur-canary",
  UPTIME_ALERT_EMAIL: "owner@example.test",
  CLOUDFLARE_DNS_TOKEN: "cf-canary",
  POLAR_ACCESS_TOKEN: "polar-app-canary-111",
  POLAR_PREFLIGHT_READ_TOKEN: "polar-read-canary-222",
};
/** The payment provider's production env of the launch shell (P6): ids are not secret. */
const BILLING_ENV = {
  APP_ENV: "production",
  POLAR_SERVER: "production",
  POLAR_PRODUCT_ID_MONTHLY: "prod-monthly-id",
  POLAR_PRODUCT_ID_YEARLY: "prod-yearly-id",
  POLAR_PRODUCT_ID_LIFETIME: "prod-lifetime-id",
};
const HOSTS = [
  "rdap.org",
  "rdap.centralnic.com",
  "api.vercel.com",
  "console.neon.tech",
  "api.resend.com",
  "openrouter.ai",
  "api.github.com",
  "media.playchess.tech",
  "next.playchess.tech",
  "ws-next.playchess.tech",
  "status.playchess.tech",
  "www.playchess.tech",
  "api.cloudflare.com",
  "sentry.io",
  "api.uptimerobot.com",
  "api.polar.sh",
];

function installVendors(fake: FakeApi, state: { plan: string; branches: string[]; deployment: Record<string, string> }): void {
  const bearer = (h: Record<string, string>, t: string) => h.authorization === `Bearer ${t}`;
  fake.on("GET", "/rdap.org/domain/playchess.tech", () => ({ status: 302, headers: { location: "https://rdap.centralnic.com/tech/domain/playchess.tech" } }));
  fake.on("GET", "/rdap.centralnic.com/tech/domain/playchess.tech", () => ({
    body: { status: ["client transfer prohibited", "active"], events: [{ eventAction: "expiration", eventDate: "2029-02-02T00:00:00Z" }] },
  }));
  fake.on("GET", "/api.vercel.com/v2/teams/:id", (r) => (bearer(r.headers, TOKENS.VERCEL_API_TOKEN) && r.params.id === "team_rc" ? { body: { id: "team_rc", billing: { plan: state.plan } } } : { status: 403, body: {} }));
  fake.on("GET", "/api.vercel.com/v9/projects/:id", (r) => (r.query.teamId === "team_rc" ? { body: { id: r.params.id, skewProtectionMaxAge: 86_400 } } : { status: 404, body: {} }));
  fake.on("GET", "/console.neon.tech/api/v2/projects/:id", (r) => (bearer(r.headers, TOKENS.NEON_API_KEY) ? { body: { project: { id: r.params.id, history_retention_seconds: 604_800 } } } : { status: 401, body: {} }));
  fake.on("GET", "/console.neon.tech/api/v2/projects/:id/branches", () => ({ body: { branches: state.branches.map((name) => ({ name, created_at: "2026-12-14T00:00:00Z" })) } }));
  fake.on("GET", "/api.resend.com/domains", (r) => (bearer(r.headers, TOKENS.RESEND_API_KEY) ? { body: { data: [{ name: "playchess.tech", status: "verified" }] } } : { status: 401, body: {} }));
  fake.on("GET", "/openrouter.ai/api/v1/key", (r) => (bearer(r.headers, TOKENS.OPENROUTER_API_KEY) ? { body: { data: { limit: 25, usage: 1.5 } } } : { status: 401, body: {} }));
  fake.on("GET", "/api.github.com/repos/:owner/:repo/actions/workflows/:wf/runs", (r) => {
    const days = r.params.wf === "nightly.yml" ? 1 : 7;
    return { body: { workflow_runs: Array.from({ length: days }, (_, i) => ({ conclusion: "success", status: "completed", created_at: new Date(NOW.getTime() - (i + 0.4) * 86_400_000).toISOString() })) } };
  });
  fake.on("HEAD", "/media.playchess.tech/*", () => ({ status: 200, headers: { "cache-control": "public, max-age=31536000, immutable" } }));
  fake.on("HEAD", "/next.playchess.tech/workers/*", () => ({ status: 200 }));
  for (const h of ["next.playchess.tech", "status.playchess.tech", "media.playchess.tech"]) fake.on("GET", `/${h}/`, () => ({ status: 200, body: "ok" }));
  fake.on("GET", "/ws-next.playchess.tech/ready", () => ({ body: { ready: true, draining: false, restored: true, outboxOldestMs: 0 } }));
  fake.on("GET", "/ws-next.playchess.tech/worker/ready", () => ({ body: { ready: true } }));
  fake.on("POST", "/ws-next.playchess.tech/internal/analysis/kick", () => ({ status: 401, body: { error: "unauthorized" } }));
  fake.on("GET", "/www.playchess.tech/api/tournaments", () => ({ status: 404, body: { error: "not_found" } }));
  fake.on("GET", "/www.playchess.tech/api/tournament", () => ({ body: { success: true, data: { count: 0 } } }));
  // The payment provider (P6): read with the read-only token only (the app token has no products/webhooks/organizations
  // scope); the catalogue of scripts/billing/polar-setup.ts.
  const reader = (h: Record<string, string>) => bearer(h, TOKENS.POLAR_PREFLIGHT_READ_TOKEN);
  const price = (cents: number) => ({ amount_type: "fixed", price_amount: cents, price_currency: "usd", tax_behavior: "inclusive", is_archived: false });
  const products: Record<string, unknown> = {
    "prod-monthly-id": { id: "prod-monthly-id", is_archived: false, recurring_interval: "month", trial_interval: "day", trial_interval_count: 7, prices: [price(500)] },
    "prod-yearly-id": { id: "prod-yearly-id", is_archived: false, recurring_interval: "year", trial_interval: "day", trial_interval_count: 7, prices: [price(5000)] },
    "prod-lifetime-id": { id: "prod-lifetime-id", is_archived: false, recurring_interval: null, trial_interval: null, prices: [price(20000)] },
  };
  fake.on("GET", "/api.polar.sh/v1/products/:id", (r) => {
    const product = products[r.params.id ?? ""];
    return !reader(r.headers) ? { status: 403, body: { error: "NotPermitted" } } : product ? { body: product } : { status: 404, body: { error: "ResourceNotFound" } };
  });
  fake.on("GET", "/api.polar.sh/v1/webhooks/endpoints", (r) =>
    reader(r.headers) ? { body: { items: [{ id: "we1", url: "https://www.playchess.tech/api/webhook/billing", enabled: true, api_version: "2027-01", format: "raw", events: [...WEBHOOK_EVENTS] }], pagination: { total_count: 1, max_page: 1 } } } : { status: 403, body: { error: "NotPermitted" } },
  );
  fake.on("GET", "/api.polar.sh/v1/organizations/", (r) =>
    reader(r.headers)
      ? {
          body: {
            items: [{ id: "org1", default_tax_behavior: "inclusive", subscription_settings: { ...ORG_SETTINGS.subscription }, customer_portal_settings: { subscription: { ...ORG_SETTINGS.portalSubscription } } }],
            pagination: { total_count: 1, max_page: 1 },
          },
        }
      : { status: 403, body: { error: "NotPermitted" } },
  );
  // The production project's env (P6 deployment env, security review L2): the list, then one value per name.
  fake.on("GET", "/api.vercel.com/v10/projects/:id/env", (r) =>
    bearer(r.headers, TOKENS.VERCEL_API_TOKEN) && r.query.teamId === "team_rc"
      ? { body: { envs: Object.entries(state.deployment).map(([key], i) => ({ id: `env${i}`, key, type: "encrypted", target: ["production"], value: "encrypted-blob" })).concat([{ id: "envS", key: "POLAR_ACCESS_TOKEN", type: "sensitive", target: ["production"], value: "" }]) } }
      : { status: 403, body: {} },
  );
  fake.on("GET", "/api.vercel.com/v1/projects/:id/env/:envId", (r) => {
    const entry = Object.entries(state.deployment)[Number((r.params.envId ?? "").replace("env", ""))];
    return bearer(r.headers, TOKENS.VERCEL_API_TOKEN) && entry ? { body: { key: entry[0], value: entry[1], decrypted: true } } : { status: 404, body: {} };
  });
  const cf = (result: unknown, info?: unknown) => ({ body: { success: true, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) } });
  fake.on("GET", "/client/v4/zones", (r) => (bearer(r.headers, TOKENS.CLOUDFLARE_DNS_TOKEN) ? cf([{ id: "zone1", name: "playchess.tech" }]) : { status: 403, body: { success: false, errors: [] } }));
  fake.on("GET", "/client/v4/zones/:zone/dns_records", () =>
    cf(
      REQUIRED_RECORDS.map((name, i) => ({ id: `r${i}`, type: name.startsWith("_") ? "TXT" : "CNAME", name, content: "target.example.test", ttl: 300, proxied: false })),
      { page: 1, per_page: 100, total_pages: 1, count: REQUIRED_RECORDS.length },
    ),
  );
}

describe("a live run against the loopback fake API", () => {
  let fake: FakeApi;
  let guard: FetchGuard;
  const state = { plan: "hobby", branches: ["production", "dev"], deployment: { APP_ENV: "production", POLAR_SERVER: "production", BILLING_RETURN_ORIGIN: "https://www.playchess.tech" } as Record<string, string> };
  let env: Record<string, string>;
  const ctxFor = (e: Record<string, string>): PreflightContext => createContext({ env: e, argv: [], now: NOW, exec, ticksFile: allTicksFile, fakeBase: fake.url, inputs: { launchDate: new Date("2027-01-10T00:00:00Z") } });

  before(async () => {
    guard = guardFetchToLoopback();
    fake = await startFakeApi();
    installVendors(fake, state);
    installSentryFake(fake, { ownerEmail: TOKENS.SENTRY_ALERT_EMAIL });
    installUptimeRobotFake(fake, { ownerEmail: TOKENS.UPTIME_ALERT_EMAIL });
    const io = { out: () => {}, err: () => {} };
    // The owner's T-10 d `--apply` (I's scripts), against the fake, so the preflight `--check`s find everything.
    assert.equal(await sentryMain(["--apply", "--env", "production"], { NODE_ENV: "test", SENTRY_API_BASE: fake.url, SENTRY_ALERTS_TOKEN: TOKENS.SENTRY_ALERTS_TOKEN, SENTRY_ALERT_EMAIL: TOKENS.SENTRY_ALERT_EMAIL, OPS_APPLY: "1" }, io), 0);
    assert.equal(await uptimeMain(["--apply", "--env", "production"], { NODE_ENV: "test", UPTIMEROBOT_API_BASE: fake.url, UPTIMEROBOT_API_KEY: TOKENS.UPTIMEROBOT_API_KEY, UPTIME_ALERT_EMAIL: TOKENS.UPTIME_ALERT_EMAIL, OPS_APPLY: "1" }, io), 0);
    fake.clearRequests();
    env = { LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: HOSTS.join(","), ...TOKENS };
  });
  after(async () => {
    guard.restore();
    await fake.close();
    assert.deepEqual(guard.refused, [], "no request left loopback");
    for (const u of guard.urls) assert.equal(new URL(u).hostname, "127.0.0.1", u);
  });

  it("vendor verdicts follow the fake's answers; ticked owner items pass; database parts wait for PROD_DIRECT_URL", async () => {
    const r = await runPreflight(ctxFor(env));
    const st = (id: string) => row(r, id).status;
    assert.equal(st("P0"), "pass", row(r, "P0").detail);
    assert.equal(st("P16"), "fail", row(r, "P16").detail); // Hobby
    assert.match(row(r, "P16").detail, /hobby/);
    assert.equal(st("P17"), "fail", row(r, "P17").detail); // a dev branch in the production project
    assert.match(row(r, "P17").detail, /dev/);
    for (const id of ["P5", "P7", "P9", "P11", "P12", "P14", "P15", "P25"]) assert.equal(st(id), "pass", `${id}: ${row(r, id).detail}`);
    assert.equal(part(r, "P10", "unsigned kick")?.status, "pass");
    assert.equal(part(r, "P10", "metrics hidden")?.status, "pass");
    assert.equal(part(r, "P10", "health")?.group, "not-live"); // PROD_DIRECT_URL unset: the queue half waits
    assert.equal(part(r, "P26", "openrouter key")?.status, "pass");
    for (const p of row(r, "P18").parts.filter((x) => x.name.startsWith("deployed notices "))) assert.equal(p.status, "pass", p.name);
    // The folder named by ENGINE_HASH (features/engine/manifest.ts), built locally or not (CI run 51576800122: a fresh clone).
    assert.ok(row(r, "P18").parts.some((x) => x.name.startsWith("deployed notices sf18-")), "the deployed engine folder is asked for");
    assert.deepEqual(r.hardBlockersRed, ["P16"]);
    const text = renderReport(r);
    for (const v of Object.values(TOKENS)) if (v.includes("canary")) assert.ok(!text.includes(v), "no token in the table");
    // Every vendor host was asked through the fake, with the real host in the path.
    const hosts = new Set(fake.requests.map((q) => q.path.split("/")[1]));
    for (const h of ["rdap.org", "rdap.centralnic.com", "api.vercel.com", "console.neon.tech", "api.resend.com", "openrouter.ai", "api.github.com", "media.playchess.tech", "ws-next.playchess.tech", "www.playchess.tech"]) assert.ok(hosts.has(h), h);
    // UptimeRobot's v2 API reads with POST (getMonitors, getAlertContacts, getPSPs): only its write methods count.
    const writes = fake.writes().filter((w) => !w.path.endsWith("/internal/analysis/kick") && !(w.path.startsWith("/v2/") && !UPTIMEROBOT_WRITE_METHODS.has(w.path.slice(4))));
    assert.deepEqual(writes.map((w) => `${w.method} ${w.path}`), [], "preflight writes nothing (the unsigned kick is the one deliberate refused POST)");
  });

  it("the plan on Pro and no stray branch turn P16 and P17 green", async () => {
    state.plan = "pro";
    state.branches = ["production", "rehearsal-2"];
    const r = await runPreflight(ctxFor(env), ["P16", "P17"]);
    assert.equal(row(r, "P16").status, "pass", row(r, "P16").detail);
    assert.equal(row(r, "P17").status, "pass", row(r, "P17").detail);
    assert.deepEqual(r.hardBlockersRed, []);
  });

  it("a host missing from LAUNCH_ALLOWED_HOSTS is not contacted (needs-owner), and the RDAP redirect target needs listing too", async () => {
    fake.clearRequests();
    const narrowed = { ...env, LAUNCH_ALLOWED_HOSTS: HOSTS.filter((h) => h !== "api.vercel.com" && h !== "rdap.centralnic.com").join(",") };
    const r = await runPreflight(ctxFor(narrowed), ["P0", "P16"]);
    assert.equal(part(r, "P16", "vercel")?.status, "needs-owner");
    assert.match(part(r, "P16", "vercel")!.detail, /api\.vercel\.com is not listed/);
    assert.equal(part(r, "P0", "rdap")?.status, "needs-owner");
    assert.ok(!fake.requests.some((q) => q.path.startsWith("/api.vercel.com/") || q.path.startsWith("/rdap.centralnic.com/")));
  });

  it("P6: the provider's production server, products, webhook endpoint and organization through the read-only token", async () => {
    fake.clearRequests();
    const r = await runPreflight(ctxFor({ ...env, ...BILLING_ENV }), ["P6"]);
    for (const name of ["provider", "server", "access token", "deployment env", "products", "webhook", "organization"]) assert.equal(part(r, "P6", name)?.status, "pass", `${name}: ${part(r, "P6", name)?.detail}`);
    // The retired-billing count needs the old database (preflight.int.test.ts): without OLD_DIRECT_URL it waits.
    assert.equal(part(r, "P6", "retired billing")?.status, "needs-owner");
    assert.equal(part(r, "P6", "retired billing")?.group, "not-live");
    const text = renderReport(r);
    for (const v of [TOKENS.POLAR_ACCESS_TOKEN, TOKENS.POLAR_PREFLIGHT_READ_TOKEN]) assert.ok(!text.includes(v), "no token in the table");
    const polar = fake.requests.filter((q) => q.path.startsWith("/api.polar.sh/"));
    assert.equal(polar.length, 5, "three products, the endpoints, the organization");
    assert.ok(polar.every((q) => q.method === "GET"), "reads only");
  });

  it("P6: without the read token each read is a manual owner tick; a sandbox server on the launch path fails", async () => {
    const rest = Object.fromEntries(Object.entries({ ...env, ...BILLING_ENV }).filter(([k]) => k !== "POLAR_PREFLIGHT_READ_TOKEN"));
    const none = createContext({ env: rest, argv: [], now: NOW, exec, ticksFile: noTicksFile, fakeBase: fake.url });
    const r = await runPreflight(none, ["P6"]);
    for (const name of ["products", "webhook", "organization"]) {
      assert.equal(part(r, "P6", name)?.status, "needs-owner", name);
      assert.match(part(r, "P6", name)!.detail, /manual: POLAR_PREFLIGHT_READ_TOKEN is not set/);
    }
    const ticked = await runPreflight(ctxFor(rest), ["P6"]);
    for (const name of ["products", "webhook", "organization"]) assert.equal(part(ticked, "P6", name)?.status, "pass", `${name}: the manual tick stands in`);
    const sandbox = await runPreflight(ctxFor({ ...env, ...BILLING_ENV, POLAR_SERVER: "sandbox" }), ["P6"]);
    assert.equal(part(sandbox, "P6", "server")?.status, "fail");
  });

  it("P6 deployment env (security review L2): the production project's own values are judged by the app's guard, not the shell's", async () => {
    const saved = { ...state.deployment };
    try {
      // The review's scenario: APP_ENV missing on the production project and POLAR_SERVER "fixed" to sandbox. The launch
      // shell's env is fine; the deployment's is not.
      state.deployment = { POLAR_SERVER: "sandbox", BILLING_RETURN_ORIGIN: "https://www.playchess.tech" };
      const r = await runPreflight(ctxFor({ ...env, ...BILLING_ENV }), ["P6"]);
      assert.equal(part(r, "P6", "server")?.status, "pass", "the shell");
      const dep = part(r, "P6", "deployment env")!;
      assert.equal(dep.status, "fail");
      assert.match(dep.detail, /APP_ENV=production/);
      assert.ok(!renderReport(r).includes(TOKENS.VERCEL_API_TOKEN));
      // Only the names P6 needs were read back, one GET each; never the sensitive token.
      const reads = fake.requests.filter((q) => q.path.startsWith("/api.vercel.com/v1/projects/"));
      assert.ok(reads.every((q) => q.method === "GET" && !q.path.endsWith("/envS")));
      // Without the Vercel token the part is a manual owner tick (ticked in allTicksFile → pass).
      const rest = Object.fromEntries(Object.entries({ ...env, ...BILLING_ENV }).filter(([k]) => k !== "VERCEL_API_TOKEN"));
      const none = createContext({ env: rest, argv: [], now: NOW, exec, ticksFile: noTicksFile, fakeBase: fake.url });
      assert.match(part(await runPreflight(none, ["P6"]), "P6", "deployment env")!.detail, /manual: .*P6\.polar-deployment-env-manual/);
      assert.equal(part(await runPreflight(ctxFor(rest), ["P6"]), "P6", "deployment env")?.status, "pass");
      // A rehearsal judges the sandbox lane, not the production deployment.
      const rehearsal = createContext({ env: { ...env, ...BILLING_ENV, APP_ENV: "dev", POLAR_SERVER: "sandbox" }, argv: ["--rehearsal"], now: NOW, exec, ticksFile: allTicksFile, fakeBase: fake.url });
      assert.equal(part(await runPreflight(rehearsal, ["P6"]), "P6", "deployment env"), undefined);
    } finally {
      state.deployment = saved;
    }
  });

  it("a missing token is needs-owner, not a crash", async () => {
    const rest = Object.fromEntries(Object.entries(env).filter(([k]) => k !== "RESEND_API_KEY"));
    const r = await runPreflight(ctxFor(rest), ["P12"]);
    assert.equal(part(r, "P12", "domain")?.status, "needs-owner");
    assert.match(part(r, "P12", "domain")!.detail, /RESEND_API_KEY is not set/);
  });
});
