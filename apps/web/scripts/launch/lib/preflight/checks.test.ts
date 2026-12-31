// Preflight check modules (P13-D3): the pure rules of each check on small fixture inputs and temporary file trees.
// The whole runs (offline on this tree, live against the loopback fake API) are preflight.test.ts; the database parts
// are preflight.int.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { loadTicks, tickPart, fakeUrlFor, assertLoopbackBase, TICK_MAX_AGE_DAYS } from "./context";
import { judgeRdap } from "./p00-domain";
import { migrationRuleParts, rulesOf, splitStatements, stripSqlComments } from "./p02-migrations";
import { judgeRoleState } from "./p03-production-branch";
import { judgeProbe } from "./p04-old-probe";
import { judgeCacheControl, defaultMediaSamples } from "./p07-r2";
import { judgeRecords, REQUIRED_RECORDS } from "./p09-dns";
import { judgeResend } from "./p12-email";
import { legalParts, ownerPlaceholders } from "./p13-legal";
import { judgeProject as judgeVercelProject, judgeTeam } from "./p16-vercel-plan";
import { judgeBranches, judgeProject as judgeNeonProject } from "./p17-neon";
import { deployedEngineDir, engineNoticeParts, thirdPartyParts } from "./p18-licences";
import { chesscomExposure, stripJsComments } from "./p19-chesscom";
import { claudeMdFindings, runbookFindings } from "./p20-repo-hygiene";
import { vercelJsonParts } from "./p21-coach-cancel";
import { scriptPathsOf, stepsOf } from "./p24-variant";
import { judgeBackups, judgeNightly } from "./p25-ci-tooling";
import { judgeOpenRouterKey } from "./p26-supporting";
import { ACTIVE_PAYMENTS_PROVIDER, PAYMENTS_PREFLIGHT_PROVIDERS, manifestProvider, providerRequiredWebNames } from "./payments";
import { judgeDeploymentEnv, judgeOrganization, judgeProduct, judgeServer, judgeToken, judgeWebhook, productionEnvEntries, serverFor, WEBHOOK_URLS } from "./payments-polar";
import { WEBHOOK_EVENTS } from "../../../billing/polar-setup";
import { ackOf, judgeRetiredBilling, retiredBillingSql, retiredCustomerColumn } from "./retired-billing";
import { result, worst } from "./types";
import { REPO_ROOT } from "../variant";

const tmp = mkdtempSync(path.join(tmpdir(), "p13-d3-checks-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const now = new Date("2026-12-16T12:00:00Z");
const noTicks = { ticks: { file: "t.json", present: false, problem: null, entries: {} }, now };

describe("types: result()", () => {
  it("the worst part wins; missing ticks and not-live parts are collapsed in the line", () => {
    assert.equal(worst(["pass", "needs-owner", "pass"]), "needs-owner");
    assert.equal(worst(["needs-owner", "fail"]), "fail");
    const r = result([
      { name: "a", status: "pass", detail: "fine" },
      { name: "P1.x", status: "needs-owner", detail: "long text", group: "tick" },
      { name: "P1.y", status: "needs-owner", detail: "long text", group: "tick" },
      { name: "live1", status: "needs-owner", detail: "not checked: off", group: "not-live" },
      { name: "live2", status: "needs-owner", detail: "not checked: off", group: "not-live" },
    ]);
    assert.equal(r.status, "needs-owner");
    assert.equal(r.detail, "live1, live2: not checked: off · owner ticks missing: P1.x, P1.y");
    assert.throws(() => result([]), /no parts/);
  });
});

describe("context: ticks and fake URLs", () => {
  it("a missing file, a malformed one, a stale tick, a future tick and a valid tick", () => {
    assert.equal(tickPart(noTicks, "P5.paths", "x").status, "needs-owner");
    const bad = path.join(tmp, "bad.json");
    writeFileSync(bad, JSON.stringify({ ticks: { "P5.paths": { by: "owner" } } }));
    const badState = loadTicks(REPO_ROOT, bad);
    assert.match(badState.problem!, /malformed/);
    assert.equal(tickPart({ ticks: badState, now }, "P5.paths", "x").status, "needs-owner");
    const good = path.join(tmp, "good.json");
    const old = new Date(now.getTime() - (TICK_MAX_AGE_DAYS + 2) * 86_400_000).toISOString().slice(0, 10);
    writeFileSync(good, JSON.stringify({ ticks: { "P5.paths": { by: "owner", at: "2026-12-10" }, "P5.webhooks": { by: "owner", at: old }, "P5.workspace": { by: "owner", at: "2027-01-30" } } }));
    const state = loadTicks(REPO_ROOT, good);
    assert.equal(state.problem, null);
    assert.equal(tickPart({ ticks: state, now }, "P5.paths", "x").status, "pass");
    assert.match(tickPart({ ticks: state, now }, "P5.webhooks", "x").detail, /days old/);
    assert.match(tickPart({ ticks: state, now }, "P5.workspace", "x").detail, /future/);
  });

  it("a ticks file tracked by git is refused (owner ticks stay gitignored)", () => {
    const state = loadTicks(REPO_ROOT, path.join(REPO_ROOT, "turbo.json"));
    assert.match(state.problem!, /tracked by git/);
  });

  it("fake URLs keep host and path under the loopback base; a non-loopback base is refused", () => {
    assert.equal(fakeUrlFor("http://127.0.0.1:9/", "https://api.vercel.com/v2/teams/t?x=1"), "http://127.0.0.1:9/api.vercel.com/v2/teams/t?x=1");
    assert.throws(() => assertLoopbackBase("https://api.vercel.com"), /loopback/);
    assert.equal(assertLoopbackBase("http://localhost:6925/"), "http://localhost:6925");
  });
});

describe("P0 RDAP", () => {
  const launch = new Date("2027-01-10T00:00:00Z");
  it("expiry ≥ launch + 2 years (D21) and the registrar lock pass; one year is not enough", () => {
    const parts = judgeRdap({ status: ["client transfer prohibited", "active"], events: [{ eventAction: "expiration", eventDate: "2029-02-02T00:00:00Z" }] }, launch);
    assert.deepEqual(parts.map((p) => p.status), ["pass", "pass"]);
    const oneYear = judgeRdap({ status: ["client transfer prohibited"], events: [{ eventAction: "expiration", eventDate: "2028-02-02T00:00:00Z" }] }, launch);
    assert.deepEqual(oneYear.map((p) => p.status), ["fail", "pass"], "renewed for one year only: launch + 730 d is 2029-01-09");
  });
  it("today's expiry (2027-02-02, under a year after launch) and no lock fail", () => {
    const parts = judgeRdap({ status: ["active"], events: [{ eventAction: "expiration", eventDate: "2027-02-02T00:00:00Z" }] }, launch);
    assert.deepEqual(parts.map((p) => p.status), ["fail", "fail"]);
    assert.match(parts[0]!.detail, /renew first/);
  });
});

describe("P2 migration rules", () => {
  it("comments are stripped but strings and dollar bodies kept; statements split outside them", () => {
    const sql = "-- key_moments in a comment\nSET lock_timeout = '5s';\n/* ALTER TABLE x */\nCREATE FUNCTION f() RETURNS void AS $$ BEGIN PERFORM 1; END $$ LANGUAGE plpgsql;\nSELECT 'a;b';";
    const st = splitStatements(stripSqlComments(sql));
    assert.equal(st.length, 3);
    assert.match(st[1]!, /\$\$ BEGIN PERFORM 1; END \$\$/);
    assert.equal(st[2], "SELECT 'a;b'");
  });

  it("rule 4: ALTER of an existing table before SET lock_timeout; a table created in the same file is not existing", () => {
    assert.equal(rulesOf("x", "ALTER TABLE users ADD COLUMN a int;").lockTimeoutMissing, true);
    assert.equal(rulesOf("x", "SET lock_timeout = '5s';\nALTER TABLE users ADD COLUMN a int;").lockTimeoutMissing, false);
    assert.equal(rulesOf("x", 'CREATE TABLE "t" (id int);\nALTER TABLE "t" ADD CONSTRAINT c CHECK (id > 0);').lockTimeoutMissing, false);
  });

  it("rule 5: ADD VALUE alone (with SET) passes, mixed fails; rule 1: contract marker or name, key_moments in a statement", () => {
    assert.equal(rulesOf("x", "SET lock_timeout = '5s';\nALTER TYPE \"JobKind\" ADD VALUE IF NOT EXISTS 'BACKUP';").addValueMixed, false);
    assert.equal(rulesOf("x", "ALTER TYPE \"JobKind\" ADD VALUE 'A';\nCREATE INDEX i ON t (a);").addValueMixed, true);
    assert.equal(rulesOf("20261202100200_c3_user_fk_set_null", "SELECT 1;").contract, true);
    assert.equal(rulesOf("20270101000000_m99", "-- kind: contract\nSELECT 1;").contract, true);
    assert.equal(rulesOf("x", "-- there is no key_moments table\nSELECT 1;").keyMoments, false);
    assert.equal(rulesOf("x", "CREATE TABLE key_moments (id int);").keyMoments, true);
  });

  it("on this tree: only C3/C3v as contracts, no key_moments, m10_billing_order waived, ADD VALUE files alone (interface check §5)", () => {
    const dir = path.join(REPO_ROOT, "packages/db/prisma/migrations");
    const parts = migrationRuleParts(dir, { id: "early", lockTimeoutWaivers: ["20261202100500_m10_billing_order"], reasons: {} });
    assert.deepEqual(parts.map((p) => [p.name, p.status]), [
      ["contract files", "pass"],
      ["key_moments", "pass"],
      ["lock_timeout", "pass"],
      ["ADD VALUE alone", "pass"],
    ]);
    assert.match(parts[2]!.detail, /waived .*20261202100500_m10_billing_order/);
    const noWaiver = migrationRuleParts(dir, { id: "early", lockTimeoutWaivers: [], reasons: {} });
    assert.match(noWaiver.find((p) => p.name === "lock_timeout")!.detail, /20261202100500_m10_billing_order/);
    assert.equal(noWaiver.find((p) => p.name === "lock_timeout")!.status, "fail");
    const stale = migrationRuleParts(dir, { id: "early", lockTimeoutWaivers: ["20261202100500_m10_billing_order", "20261216100000_m13a_jobkind_backup"], reasons: {} });
    assert.equal(stale.find((p) => p.name === "lock_timeout waivers")!.status, "fail");
  });
});

describe("P3 role state against the matrix", () => {
  const m = {
    roles: { replay_app: { settings: ["lock_timeout=5s", "statement_timeout=15s"] }, replay_realtime: { settings: [] }, replay_worker: { settings: [] }, replay_backup: { settings: ["statement_timeout=0"] } },
    defaults: { tables: { replay_app: "SIUD", replay_backup: "S" }, sequences: { replay_app: "AS" }, functions: {} },
  };
  const out = [
    "role|replay_app|lock_timeout=5s,statement_timeout=15s",
    "role|replay_realtime|",
    "role|replay_worker|",
    "role|replay_backup|statement_timeout=0",
    "default|replay_app|r|DELETE,INSERT,SELECT,UPDATE",
    "default|replay_backup|r|SELECT",
    "default|replay_app|S|SELECT,USAGE",
    "ext|pg_stat_statements",
  ].join("\n");
  it("matching state passes", () => assert.deepEqual(judgeRoleState(out, m).map((p) => p.status), ["pass", "pass", "pass", "pass"]));
  it("a missing role, a wrong setting, an extra default and no extension fail", () => {
    const bad = out.replace("role|replay_backup|statement_timeout=0", "").replace("statement_timeout=15s", "statement_timeout=30s").replace("ext|pg_stat_statements", "default|replay_worker|r|SELECT");
    assert.deepEqual(judgeRoleState(bad, m).map((p) => p.status), ["fail", "fail", "fail", "fail"]);
  });
});

describe("P4 probe", () => {
  const ok = { status: 0, stdout: "server|PostgreSQL 17|170004|db|u|1\nmigrations_vs_baseline|a|ok\ntables|users|3|1\n", stderr: "" };
  it("clean probe passes; drift fails until the owner's tick", () => {
    assert.equal(judgeProbe(ok, noTicks)[0]!.status, "pass");
    const drift = { status: 1, stdout: ok.stdout, stderr: 'psql:<stdin>:80: ERROR:  column "x" does not exist' };
    assert.equal(judgeProbe(drift, noTicks)[0]!.status, "fail");
    const ticked = { ticks: { file: "t", present: true, problem: null, entries: { "P4.drift-decided": { by: "owner", at: "2026-12-15" } } }, now };
    assert.equal(judgeProbe(drift, ticked)[0]!.status, "pass");
  });
});

describe("live judges", () => {
  it("P7 cache control, default media samples from the committed puzzle manifest", () => {
    assert.equal(judgeCacheControl("public, max-age=31536000, immutable"), true);
    assert.equal(judgeCacheControl("public, max-age=3600"), false);
    const keys = defaultMediaSamples(REPO_ROOT);
    assert.equal(keys.length, 5);
    assert.match(keys[0]!, /^puzzles\/v\d+\/manifest\.json$/);
    for (const k of keys.slice(1)) assert.match(k, /^puzzles\/v\d+\/[\w-]+\/\d+\.json$/);
  });
  it("P9 required records, P12 Resend, P16 Vercel, P17 Neon, P25 GitHub, P26 OpenRouter", () => {
    assert.equal(judgeRecords({ records: REQUIRED_RECORDS.map((name) => ({ name })) }).status, "pass");
    assert.match(judgeRecords({ records: [{ name: "www.playchess.tech" }] }).detail, /ws-next/);
    assert.equal(judgeResend({ data: [{ name: "playchess.tech", status: "verified" }] }).status, "pass");
    assert.equal(judgeResend({ data: [{ name: "playchess.tech", status: "pending" }] }).status, "fail");
    assert.equal(judgeTeam({ billing: { plan: "pro" } }).status, "pass");
    assert.equal(judgeTeam({ billing: { plan: "hobby" } }).status, "fail");
    assert.equal(judgeVercelProject({ skewProtectionMaxAge: 0 }).status, "fail");
    assert.equal(judgeNeonProject({ project: { history_retention_seconds: 86_400 } }).status, "fail");
    const branches = judgeBranches({ branches: [{ name: "production", created_at: "2026-11-01T00:00:00Z" }, { name: "dev", created_at: "2026-11-01T00:00:00Z" }, { name: "rehearsal-1", created_at: "2026-12-01T00:00:00Z" }] }, now);
    assert.deepEqual(branches.map((b) => b.status), ["pass", "fail", "fail"]);
    assert.equal(judgeNightly({ workflow_runs: [{ conclusion: "success", created_at: "2026-12-16T03:00:00Z" }] }).status, "pass");
    const nights = Array.from({ length: 7 }, (_, i) => ({ conclusion: "success", created_at: new Date(now.getTime() - (i + 0.5) * 86_400_000).toISOString() }));
    assert.equal(judgeBackups({ workflow_runs: nights }, now).status, "pass");
    assert.equal(judgeBackups({ workflow_runs: nights.slice(0, 5) }, now).status, "fail");
    assert.equal(judgeOpenRouterKey({ data: { limit: 25 } }).status, "pass");
    assert.equal(judgeOpenRouterKey({ data: { limit: null } }).status, "fail");
  });
});

describe("local file rules", () => {
  it("P13 placeholders and refund text on the real legal content", () => {
    assert.equal(ownerPlaceholders('[{ owner: "company" }, { kind: "owner", slot: "x" }]'), 2);
    const parts = legalParts(REPO_ROOT);
    assert.equal(parts.length, 3);
    assert.equal(parts.find((p) => p.name === "payment processor")?.status, "pass", "the Privacy names the processor from the provider info");
  });

  it("P18 THIRD_PARTY.md coverage, engine notices (temp tree)", () => {
    const web = path.join(tmp, "web18");
    mkdirSync(path.join(web, "public/sounds"), { recursive: true });
    mkdirSync(path.join(web, "public/workers/sf18-abc"), { recursive: true });
    writeFileSync(path.join(web, "public/sounds/move.webm"), "x");
    writeFileSync(path.join(web, "public/workers/sf18-abc/stockfish-18-lite-single.js"), "x");
    writeFileSync(path.join(web, "THIRD_PARTY.md"), "| public/sounds/ | Lichess sounds | AGPL? no: CC0 |\n");
    const parts = thirdPartyParts(web);
    assert.equal(parts.find((p) => p.name === "sounds")!.status, "pass");
    assert.equal(parts.find((p) => p.name === "engine files")!.status, "fail");
    assert.equal(engineNoticeParts(web)[0]!.status, "fail");
    writeFileSync(path.join(web, "public/workers/sf18-abc/COPYING"), "GPL");
    writeFileSync(path.join(web, "public/workers/sf18-abc/SOURCE.txt"), "src");
    assert.equal(engineNoticeParts(web)[0]!.status, "pass");
  });

  it("P18 deployed notices: the folder is ENGINE_HASH's, whatever is built in the checkout (CI run 51576800122)", () => {
    const web = path.join(tmp, "web18-hash");
    mkdirSync(path.join(web, "features/engine"), { recursive: true });
    assert.equal(deployedEngineDir(web), null, "no manifest");
    writeFileSync(path.join(web, "features/engine/manifest.ts"), '// x\nexport const ENGINE_HASH = "1a3515d5bd9d";\n');
    assert.equal(deployedEngineDir(web), "sf18-1a3515d5bd9d", "no public/workers folder needed");
    assert.match(deployedEngineDir(path.resolve(import.meta.dirname, "../../../.."))!, /^sf18-[0-9a-f]{12}$/, "the real manifest line still parses");
  });

  it("P19: a string glob is not a comment; the real next.config.js no longer lists the host (N37; avatars stay off)", () => {
    assert.equal(stripJsComments('const a = "/**"; // c\nconst b = "x"; /* y */'), 'const a = "/**"; \nconst b = "x"; ');
    assert.deepEqual(chesscomExposure(path.join(REPO_ROOT, "apps/web")), []);
    const web = path.join(tmp, "web19");
    mkdirSync(web, { recursive: true });
    writeFileSync(path.join(web, "next.config.js"), '// { hostname: "images.chesscomfiles.com" }\nmodule.exports = {};\n');
    assert.deepEqual(chesscomExposure(web), []);
    // The launch CSP: a literal host in config/build/csp.mjs is an exposure of its own (verify-1 re-run N3).
    mkdirSync(path.join(web, "config/build"), { recursive: true });
    writeFileSync(path.join(web, "config/build/csp.mjs"), 'const img = ["https://images.chesscomfiles.com"];\n');
    assert.deepEqual(chesscomExposure(web), ["config/build/csp.mjs CSP img-src"]);
    writeFileSync(path.join(web, "config/build/csp.mjs"), '// images.chesscomfiles.com comes from remotePatterns\nconst img = [];\n');
    assert.deepEqual(chesscomExposure(web), []);
  });

  it("P20 counts CLAUDE.md findings per kind without printing them", () => {
    const r = runbookFindings("ssh deploy@132.226.190.10; mail owner@gmail.com or x@example.test; Hostinger; VCN 10.42.0.30");
    assert.deepEqual(r, ["1 × e-mail address", "1 × registrar"], "runbooks: real addresses and the registrar only");
    assert.deepEqual(runbookFindings(readFileSync(path.join(REPO_ROOT, "docs/runbooks/monitoring.md"), "utf8")), [], "the P13 runbooks are clean");
    assert.deepEqual(runbookFindings(readFileSync(path.join(REPO_ROOT, "docs/runbooks/accounts.md"), "utf8")), []);
    const f = claudeMdFindings("ssh to 80.225.200.210, mail a@b.co, br-shiny-shape-b8lvr0f5, withered-cake-82837167, x.vercel.app, Hostinger");
    assert.deepEqual(f, ["1 × IP address", "1 × e-mail address", "1 × Neon branch id", "1 × Neon project id", "1 × dev URL", "1 × registrar"]);
    for (const line of f) assert.doesNotMatch(line, /80\.225|a@b|b8lvr0f5/);
  });

  it("P21 on the real vercel.json; P24 step discovery", () => {
    assert.deepEqual(vercelJsonParts(path.join(REPO_ROOT, "apps/web")).map((p) => p.status), ["pass", "pass"]);
    const steps = stepsOf({ BACKFILL_STEPS: [{ id: "a", script: "scripts/backfill/a.ts", args: ["--apply"] }], other: 3 });
    assert.deepEqual([...steps.keys()], ["a"]);
    assert.deepEqual(scriptPathsOf(steps.get("a")!), ["scripts/backfill/a.ts"]);
  });

  it("P6 payments seam: one provider module, the same provider as the env manifest", () => {
    assert.equal(ACTIVE_PAYMENTS_PROVIDER, manifestProvider());
    const p = PAYMENTS_PREFLIGHT_PROVIDERS[ACTIVE_PAYMENTS_PROVIDER]!;
    for (const t of [...p.ticks, p.checkoutProof, ...p.manualTicks]) assert.match(t.id, /^P6\./);
    assert.ok(providerRequiredWebNames().length >= 5);
  });

  it("P6 provider: the server and app env agree with the run (launch: production; --rehearsal: sandbox); the token is only checked for presence", () => {
    assert.equal(serverFor([]), "production");
    assert.equal(serverFor(["--rehearsal"]), "sandbox");
    assert.equal(judgeServer({ POLAR_SERVER: "production", APP_ENV: "production" }, "production").status, "pass");
    assert.equal(judgeServer({ POLAR_SERVER: "production", APP_ENV: "dev" }, "production").status, "fail");
    assert.equal(judgeServer({ POLAR_SERVER: "sandbox", APP_ENV: "production" }, "production").status, "fail");
    assert.equal(judgeServer({ POLAR_SERVER: "sandbox", APP_ENV: "dev" }, "sandbox").status, "pass");
    assert.equal(judgeServer({ POLAR_SERVER: "sandbox", APP_ENV: "production" }, "sandbox").status, "fail");
    assert.equal(judgeServer({}, "production").status, "needs-owner");
    const token = judgeToken({ POLAR_ACCESS_TOKEN: "polar_oat_canary_123" });
    assert.equal(token.status, "pass");
    assert.ok(!token.detail.includes("canary"), "the token value is never printed");
    assert.equal(judgeToken({}).status, "needs-owner");
  });

  it("P6 provider: products, webhook endpoint and organization against the catalogue", () => {
    const price = (cents: number, extra: Record<string, unknown> = {}) => ({ amount_type: "fixed", price_amount: cents, price_currency: "usd", tax_behavior: "inclusive", is_archived: false, ...extra });
    const monthly = { id: "p1", is_archived: false, recurring_interval: "month", trial_interval: "day", trial_interval_count: 7, prices: [price(500)] };
    assert.deepEqual(judgeProduct("monthly", monthly), []);
    assert.deepEqual(judgeProduct("yearly", { ...monthly, recurring_interval: "year", prices: [price(5000)] }), []);
    assert.deepEqual(judgeProduct("lifetime", { id: "p3", is_archived: false, recurring_interval: null, trial_interval: null, prices: [price(20000)] }), []);
    assert.match(judgeProduct("monthly", { ...monthly, prices: [price(499)] }).join(), /price 499 cents, needs 500/);
    assert.match(judgeProduct("monthly", { ...monthly, recurring_interval: "year" }).join(), /interval year, needs month/);
    assert.match(judgeProduct("monthly", { ...monthly, is_archived: true }).join(), /archived/);
    assert.match(judgeProduct("monthly", { ...monthly, prices: [price(500, { tax_behavior: "exclusive" })] }).join(), /tax_behavior exclusive/);
    assert.match(judgeProduct("monthly", { ...monthly, trial_interval: null }).join(), /trial none, needs 7 day/);
    assert.match(judgeProduct("monthly", { ...monthly, prices: [price(500, { is_archived: true })] }).join(), /no active fixed USD price/);

    const url = WEBHOOK_URLS.production;
    const endpoint = { id: "w1", url, enabled: true, api_version: "2027-01", format: "raw", events: [...WEBHOOK_EVENTS] };
    assert.equal(judgeWebhook({ items: [endpoint] }, url).status, "pass");
    assert.equal(judgeWebhook({ items: [] }, url).status, "fail");
    assert.match(judgeWebhook({ items: [{ ...endpoint, enabled: false }] }, url).detail, /disabled/);
    assert.match(judgeWebhook({ items: [{ ...endpoint, api_version: "2026-10" }] }, url).detail, /api_version 2026-10/);
    assert.match(judgeWebhook({ items: [{ ...endpoint, events: WEBHOOK_EVENTS.slice(1) }] }, url).detail, /missing events subscription\.created/);
    assert.match(judgeWebhook({ items: [endpoint, { ...endpoint, id: "w2" }] }, url).detail, /2 endpoints/);
    assert.equal(judgeWebhook({ items: [{ ...endpoint, url: "https://playchess.tech/api/webhook/billing" }] }, url).status, "fail", "the apex is not the endpoint");

    const org = {
      id: "o1",
      default_tax_behavior: "inclusive",
      subscription_settings: { allow_multiple_subscriptions: false, prevent_trial_abuse: true, proration_behavior: "invoice", benefit_revocation_grace_period: 7, allow_customer_updates: true },
      customer_portal_settings: { usage: { show: true }, subscription: { update_plan: false, update_seats: false, pause: false } },
    };
    assert.equal(judgeOrganization({ items: [org] }).status, "pass", judgeOrganization({ items: [org] }).detail);
    assert.match(judgeOrganization({ items: [{ ...org, default_tax_behavior: "location" }] }).detail, /default_tax_behavior location/);
    assert.equal(judgeOrganization({ items: [] }).status, "fail");
  });

  it("P6 provider: the production deployment's own env (read from the hosting project) passes the app's guard (security review L2)", () => {
    const good = { APP_ENV: "production", POLAR_SERVER: "production", BILLING_RETURN_ORIGIN: "https://www.playchess.tech" };
    assert.equal(judgeDeploymentEnv(good, []).status, "pass", judgeDeploymentEnv(good, []).detail);
    assert.equal(judgeDeploymentEnv({ NEXT_PUBLIC_APP_ENV: "production", POLAR_SERVER: "production" }, []).status, "pass", "no return origin: the canonical site");
    // The scenario of the review: APP_ENV missing on the production project, "fixed" with the sandbox.
    const missing = judgeDeploymentEnv({ POLAR_SERVER: "sandbox", BILLING_RETURN_ORIGIN: "https://www.playchess.tech" }, []);
    assert.equal(missing.status, "fail");
    assert.match(missing.detail, /APP_ENV=production/);
    assert.match(missing.detail, /sandbox/);
    assert.match(judgeDeploymentEnv({ APP_ENV: "production", POLAR_SERVER: "sandbox" }, []).detail, /POLAR_SERVER=production/);
    assert.match(judgeDeploymentEnv({ APP_ENV: "dev", POLAR_SERVER: "production" }, []).detail, /APP_ENV=production|only a production app/);
    assert.match(judgeDeploymentEnv({ ...good, BILLING_RETURN_ORIGIN: "https://replay-chess-dev.vercel.app" }, []).detail, /BILLING_RETURN_ORIGIN host replay-chess-dev\.vercel\.app is not the production site/);
    const hidden = judgeDeploymentEnv({ POLAR_SERVER: "production" }, ["APP_ENV"]);
    assert.equal(hidden.status, "needs-owner");
    assert.match(hidden.detail, /APP_ENV is a sensitive variable/);
  });

  it("P6 provider: the production entries of the hosting project's env list (branch-scoped and preview entries ignored)", () => {
    const list = {
      envs: [
        { id: "e1", key: "APP_ENV", type: "plain", target: ["production"] },
        { id: "e2", key: "APP_ENV", type: "plain", target: ["preview"] },
        { id: "e3", key: "POLAR_SERVER", type: "encrypted", target: ["production", "preview"] },
        { id: "e4", key: "POLAR_SERVER", type: "encrypted", target: ["production"], gitBranch: "launch" },
        { id: "e5", key: "BILLING_RETURN_ORIGIN", type: "sensitive", target: "production" },
        { id: "e6", key: "POLAR_ACCESS_TOKEN", type: "sensitive", target: ["production"] },
      ],
    };
    assert.deepEqual(productionEnvEntries(list), [
      { id: "e1", key: "APP_ENV", sensitive: false },
      { id: "e3", key: "POLAR_SERVER", sensitive: false },
      { id: "e5", key: "BILLING_RETURN_ORIGIN", sensitive: true },
    ]);
  });

  it("P6 provider: the production organization settings as polar-setup --org-settings applies them (security review L8)", () => {
    const sub = { allow_multiple_subscriptions: false, prevent_trial_abuse: true, proration_behavior: "invoice", benefit_revocation_grace_period: 7 };
    const org = (s: Record<string, unknown> = {}, portal: Record<string, unknown> = {}) => ({
      items: [{ id: "o1", default_tax_behavior: "inclusive", subscription_settings: { ...sub, ...s }, customer_portal_settings: { subscription: { update_plan: false, pause: false, ...portal } } }],
    });
    assert.equal(judgeOrganization(org()).status, "pass");
    const bad: [Record<string, unknown>, Record<string, unknown>, RegExp][] = [
      [{ allow_multiple_subscriptions: true }, {}, /allow_multiple_subscriptions true, needs false \(one subscription per customer\)/],
      [{ prevent_trial_abuse: false }, {}, /prevent_trial_abuse false, needs true/],
      [{ proration_behavior: "prorate" }, {}, /proration_behavior prorate, needs invoice/],
      [{ benefit_revocation_grace_period: 0 }, {}, /benefit_revocation_grace_period 0, needs 7/],
      [{}, { update_plan: true }, /portal subscription\.update_plan true, needs false/],
      [{}, { pause: true }, /portal subscription\.pause true, needs false/],
    ];
    for (const [s, p, re] of bad) {
      const r = judgeOrganization(org(s, p));
      assert.equal(r.status, "fail", re.source);
      assert.match(r.detail, re);
    }
    // A setting the API did not return is not a pass (absent = unknown).
    assert.match(judgeOrganization({ items: [{ id: "o1", default_tax_behavior: "inclusive", subscription_settings: { allow_multiple_subscriptions: false } }] }).detail, /prevent_trial_abuse missing/);
  });
});

describe("P6 retired billing (security review H1: no entitled member left on a retired provider)", () => {
  const OLD = new Set(["id", "referenceId", "subscriptionId", "subscriptionStatus", "cancelAtPeriodEnd", "currentPeriodEnd", "legacyCustomerId"]);
  const NEW = new Set([...OLD, "billingCustomerId", "billingProvider", "pausedFrom", "pausedUntil"]);

  it("finds the retired customer column by shape, never by name (any *CustomerId column but billingCustomerId)", () => {
    assert.equal(retiredCustomerColumn(OLD), "legacyCustomerId");
    assert.equal(retiredCustomerColumn(NEW), "legacyCustomerId");
    assert.equal(retiredCustomerColumn(new Set(["billingCustomerId"])), null);
  });

  it("counts entitled rows (the shared predicate) holding a subscription id or a retired customer ref and no current billing customer", () => {
    const n = retiredBillingSql(NEW);
    assert.equal(typeof n, "string");
    assert.match(n as string, /"subscriptionId" IS NOT NULL OR u\."legacyCustomerId" IS NOT NULL/);
    assert.match(n as string, /u\."billingCustomerId" IS NULL/);
    assert.match(n as string, /COALESCE\(u\."subscriptionStatus" = 'active'/, "the entitled predicate of @repo/db");
    assert.match(n as string, /"pausedFrom"/);
    // The old schema has no billing customer and no pause window: every row lacks the one, the other never applies.
    const o = retiredBillingSql(OLD) as string;
    assert.doesNotMatch(o, /"billingCustomerId" IS NULL/);
    assert.match(o, /NULL::timestamp\(3\) AS "pausedFrom"/);
    assert.match(o, /NULL::timestamp\(3\) AS "pausedUntil"/);
    const broken = retiredBillingSql(new Set(["id", "subscriptionId"]));
    assert.equal(typeof broken, "object");
    assert.match((broken as { error: string }).error, /subscriptionStatus/);
  });

  it("fails above 0 unless the owner acknowledges the exact count; a changed count fails again", () => {
    assert.equal(judgeRetiredBilling(0, null).status, "pass");
    const red = judgeRetiredBilling(2, null);
    assert.equal(red.status, "fail");
    assert.match(red.detail, /2 entitled member\(s\)/);
    assert.match(red.detail, /--ack-retired-billing=2/);
    assert.equal(judgeRetiredBilling(2, 2).status, "pass");
    assert.match(judgeRetiredBilling(2, 2).detail, /acknowledged/);
    const changed = judgeRetiredBilling(3, 2);
    assert.equal(changed.status, "fail");
    assert.match(changed.detail, /acknowledged 2 but the count is now 3/);
    assert.equal(judgeRetiredBilling(0, 2).status, "pass");
  });

  it("reads the acknowledgement from the command line (exact count only)", () => {
    assert.equal(ackOf([]), null);
    assert.equal(ackOf(["--ack-retired-billing=4"]), 4);
    assert.equal(ackOf(["--ack-retired-billing=0"]), 0);
    assert.equal(ackOf(["--ack-retired-billing=x"]), null);
    assert.equal(ackOf(["--ack-retired-billing=4", "--ack-retired-billing=5"]), 5);
  });
});
