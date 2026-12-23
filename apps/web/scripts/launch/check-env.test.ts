// check-env (phase-13 plan §7.9, §12.1): the code scan finds process.env.X in TS and JS (and the loader forms), forbidden
// names and value rules fail a production input, every retired alias fails wherever it appears, turbo.json covers the
// manifest, the OCI examples (and their fallback) are checked, and no value ever reaches the output.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { INTERNAL_KIDS, WORKER_ACCEPTED_KIDS, WORKER_FORBIDDEN_KIDS } from "@repo/contracts/internal/auth";
import {
  ENV_MANIFEST,
  findEnvEntry,
  FORBIDDEN_IN_PRODUCTION,
  IGNORED,
  INTERNAL_KID_LAYOUT,
  PAYMENTS_PROVIDER_BLOCK,
  requiredInProduction,
  RETIRED_ALIASES,
  turboRequiredNames,
  VALUE_RULES,
} from "../../../../ops/env/manifest";
import {
  checkCode,
  checkInput,
  checkManifest,
  checkOciExamples,
  checkTurbo,
  DEFAULT_ROOT,
  envNamesIn,
  listSourceFiles,
  OCI_EXAMPLES,
  readEnvFacts,
  readNameList,
  scanCode,
  stripComments,
  type Finding,
} from "./check-env";

const REPO = DEFAULT_ROOT;
const CHECK_ENV = path.join(import.meta.dirname, "check-env.ts");
/** A value that must never appear in any output (stands in for a secret). */
const CANARY = "s3cr3t-CANARY-value-9f8e7d";

const fails = (findings: readonly Finding[]) => findings.filter((f) => f.level === "fail").map((f) => `${f.where}: ${f.message}`);

function tempTree(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "check-env-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  }
  return root;
}

// ── code scan ─────────────────────────────────────────────────────────────────────────────────────────────────────

test("stripComments drops line and block comments but keeps strings (a URL's // stays) and bounds stray quotes", () => {
  const src = [
    'const a = process.env.KEEP_ME; // process.env.LINE_COMMENT',
    "/* process.env.BLOCK_COMMENT */ const u = \"https://x.test//p\";",
    "const t = `${process.env.IN_TEMPLATE}//not-a-comment`;",
    "<p>Don't</p>",
    "const b = process.env.AFTER_APOSTROPHE_LINE;",
  ].join("\n");
  const out = stripComments(src);
  assert.deepEqual(envNamesIn(out), ["KEEP_ME", "IN_TEMPLATE", "AFTER_APOSTROPHE_LINE"]);
  assert.match(out, /https:\/\/x\.test\/\/p/);
  assert.equal(out.split("\n").length, src.split("\n").length, "line count kept");
});

test("envNamesIn finds process.env.X, ?.X, [\"X\"], and the loader forms env.X, raw[\"X\"], str(raw, \"X\")", () => {
  const code = [
    "process.env.DOT_NAME",
    "process.env?.OPTIONAL_NAME",
    'process.env["BRACKET_NAME"]',
    "process.env['SINGLE_QUOTED']",
    "env.ENV_OBJECT_NAME",
    'raw["RAW_BRACKET"]',
    'str(raw, "LOADER_NAME")',
    'int(env, "LOADER_INT")',
    "env.camelCase",
    'workerSignature(env, "POST", path)',
    "process.env[dynamicName]",
  ].join("\n");
  assert.deepEqual(envNamesIn(code).sort(), [
    "BRACKET_NAME", "DOT_NAME", "ENV_OBJECT_NAME", "LOADER_INT", "LOADER_NAME", "OPTIONAL_NAME", "RAW_BRACKET", "SINGLE_QUOTED",
  ]);
});

test("scanCode reads TS and JS under the four roots, skipping tests, e2e, fixtures, node_modules, dist and public", () => {
  const root = tempTree({
    "apps/web/lib/a.ts": "export const a = process.env.WEB_TS_NAME;",
    "apps/web/app/b.tsx": "export const b = process.env.NEXT_PUBLIC_TSX_NAME;",
    "apps/web/config/c.mjs": "export const c = process.env.MJS_NAME;",
    "apps/web-socket/src/d.js": "module.exports = process.env['JS_NAME'];",
    "apps/analysis-worker/src/config/env.ts": 'const x = str(raw, "WORKER_LOADER_NAME");',
    "packages/db/src/e.cts": "export = process.env.CTS_NAME;",
    "apps/web/lib/a.test.ts": "process.env.IN_A_TEST",
    "apps/web/e2e/specs/x.spec.ts": "process.env.IN_E2E",
    "apps/web/playwright.config.ts": "process.env.IN_PW_CONFIG",
    "apps/web/test/api/y.ts": "process.env.IN_TEST_DIR",
    "apps/web/node_modules/z/index.js": "process.env.IN_NODE_MODULES",
    "apps/analysis-worker/dist/main.cjs": "process.env.IN_DIST",
    "apps/web/public/sw.js": "process.env.IN_PUBLIC",
    "packages/chess-fixtures/fixtures/f.ts": "process.env.IN_FIXTURES",
    "apps/web/lib/types.d.ts": "process.env.IN_DTS",
    "scripts/ops/outside.ts": "process.env.OUTSIDE_THE_ROOTS",
  });
  try {
    const files = listSourceFiles(root);
    assert.deepEqual(files, [
      "apps/analysis-worker/src/config/env.ts", "apps/web-socket/src/d.js", "apps/web/app/b.tsx", "apps/web/config/c.mjs",
      "apps/web/lib/a.ts", "packages/db/src/e.cts",
    ]);
    const scan = scanCode(root);
    assert.deepEqual([...scan.names.keys()].sort(), [
      "CTS_NAME", "JS_NAME", "MJS_NAME", "NEXT_PUBLIC_TSX_NAME", "WEB_TS_NAME", "WORKER_LOADER_NAME",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("code: an unknown name fails (unless IGNORED); a known one passes", () => {
  const root = tempTree({
    "apps/web/lib/a.ts": "export const a = [process.env.DATABASE_URL, process.env.PATH, process.env.NOT_IN_THE_MANIFEST];",
  });
  try {
    const out = fails(checkCode(scanCode(root)));
    assert.equal(out.length, 1);
    assert.match(out[0]!, /^code: NOT_IN_THE_MANIFEST is not in ops\/env\/manifest\.ts \(apps\/web\/lib\/a\.ts\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("code: every retired alias fails wherever it appears in code (a read, a string, an identifier), never in a comment", () => {
  const root = tempTree({
    "apps/web/lib/read.ts": "export const a = process.env.ANTHROPIC_API_KEY;",
    "apps/web-socket/src/str.ts": 'export const names = ["INTERNAL_HMAC_SECRET"];',
    "packages/domain/src/ident.ts": "const APP_URL = 1; export default APP_URL;",
    "apps/web/lib/comment.ts": "// LINK_TOKEN_KEYS was replaced by ACCOUNT_DATA_KEYS\nexport {};",
    "apps/web/lib/suffix.ts": "export const u = process.env.WEB_APP_URL;",
  });
  try {
    const out = fails(checkCode(scanCode(root)));
    assert.equal(out.length, 3, out.join("\n"));
    assert.ok(out.some((l) => /ANTHROPIC_API_KEY is a retired alias \(use OPENROUTER_API_KEY/.test(l)));
    assert.ok(out.some((l) => /INTERNAL_HMAC_SECRET is a retired alias/.test(l)));
    assert.ok(out.some((l) => /APP_URL is a retired alias/.test(l)), "APP_URL as a bare identifier; WEB_APP_URL is not a match");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the repository: every env name the code reads is in the manifest and no retired alias appears in code", () => {
  const scan = scanCode(REPO);
  assert.ok(scan.files > 1000, `scanned ${scan.files} files`);
  assert.ok(scan.names.has("OPENROUTER_API_KEY") && scan.names.has("COACH_TEXT_REASONING_TOKENS"), "loader forms found");
  assert.deepEqual(fails(checkCode(scan)), []);
  // The root launch tooling (`--scan scripts/ops --scan scripts/db`) is covered by the manifest's launch section too.
  assert.deepEqual(fails(checkCode(scanCode(REPO, ["scripts/ops", "scripts/db"]))), []);
});

// ── manifest ──────────────────────────────────────────────────────────────────────────────────────────────────────

test("manifest: self-consistent (no duplicate, no name both live and retired/ignored, required ⇒ production)", () => {
  assert.deepEqual(fails(checkManifest()), []);
});

test("manifest: OpenRouter names and breaker names; ANTHROPIC_API_KEY is retired, never a live name", () => {
  for (const name of [
    "OPENROUTER_API_KEY", "COACH_LLM_PROVIDER", "COACH_CHAT_MODEL", "COACH_TEXT_MODEL", "COACH_CHAT_FALLBACK_MODELS",
    "COACH_TEXT_FALLBACK_MODELS", "COACH_OPENROUTER_PROVIDER_PREFS", "COACH_MODEL_PRICES", "COACH_EFFORT", "COACH_TEXT_EFFORT",
    "COACH_TEXT_REASONING_TOKENS", "COACH_DAILY_BUDGET_FLOOR_USD", "COACH_BUDGET_PER_MEMBER_USD", "COACH_DAILY_BUDGET_MAX_USD",
  ]) {
    assert.ok(findEnvEntry(name), name);
  }
  assert.equal(findEnvEntry("OPENROUTER_API_KEY")?.kind, "secret");
  assert.deepEqual([...(findEnvEntry("OPENROUTER_API_KEY")?.requiredInProduction ?? [])].sort(), ["web", "worker"]);
  assert.equal(findEnvEntry("ANTHROPIC_API_KEY"), undefined);
  assert.match(RETIRED_ALIASES.ANTHROPIC_API_KEY ?? "", /OPENROUTER_API_KEY/);
});

test("manifest: retired aliases are the plan's list plus ANTHROPIC_API_KEY", () => {
  for (const name of [
    "INTERNAL_HMAC_SECRET", "RC_INTERNAL_KEYS", "INTERNAL_API_TOKEN", "TRIAL_LEDGER_PEPPER", "EMAIL_HASH_PEPPER",
    "LINKED_ACCOUNT_KEY", "TOKEN_ENC_KEY", "LINK_TOKEN_KEYS", "WORKER_INTERNAL_URL", "WORKER_BASE_URL", "APP_URL", "POSTHOG_KEY",
    "ANTHROPIC_API_KEY",
  ]) {
    assert.ok(name in RETIRED_ALIASES, name);
  }
});

test("manifest: forbidden in production = the plan's list plus E2E_ALLOW_REMOTE_DB, IMPORT_FAULTS_ALLOWED, NEXT_PUBLIC_TELEMETRY_SINK, OPENROUTER_BASE_URL", () => {
  for (const name of [
    "PERF_AUTH_BYPASS", "PERF_TOKEN", "FLAGS_OVERRIDE", "OPS_OVERRIDE", "ALLOW_TEST_HOOKS", "E2E_CLEANUP_SECRET",
    "COACH_FAKE_UPSTREAM", "COACH_FAKE_LLM", "COACH_FAULT_INJECTION", "CONTACT_EMAIL_DRY_RUN", "WORKER_FAULT", "R2_PRESIGN_MODE",
    "ROUTE_VALIDATE_RESPONSES", "INTERNAL_TOKEN_COMPAT", "SW_KILL_SWITCH", "NEXT_PUBLIC_GA_MEASUREMENT_ID",
    "POLAR_API_BASE_URL", "E2E_ALLOW_REMOTE_DB", "IMPORT_FAULTS_ALLOWED", "NEXT_PUBLIC_TELEMETRY_SINK",
    "OPENROUTER_BASE_URL",
  ]) {
    assert.ok(name in FORBIDDEN_IN_PRODUCTION, name);
  }
  const rules = Object.fromEntries(VALUE_RULES.map((r) => [r.name, r.refused]));
  assert.deepEqual(rules, { COACH_LLM_PROVIDER: ["mock"], ENGINE: ["fake"], POLAR_SERVER: ["sandbox"] });
});

test("manifest: every payment-provider name sits in the one provider block (a provider change replaces one block)", () => {
  const blockNames = new Set(PAYMENTS_PROVIDER_BLOCK.entries.map((e) => e.name));
  for (const e of ENV_MANIFEST) {
    if (/^(?:NEXT_PUBLIC_)?POLAR_/.test(e.name)) {
      assert.ok(blockNames.has(e.name), `${e.name} outside the provider block`);
      assert.equal(e.provider, "polar", e.name);
    } else {
      assert.equal(e.provider, undefined, e.name);
    }
  }
  for (const name of Object.keys(PAYMENTS_PROVIDER_BLOCK.forbiddenInProduction)) assert.ok(name in FORBIDDEN_IN_PRODUCTION, name);
  for (const rule of PAYMENTS_PROVIDER_BLOCK.valueRules) assert.ok(VALUE_RULES.includes(rule), rule.name);
  assert.equal(findEnvEntry("BILLING_PAYWALL")?.provider, undefined, "the paywall switch is provider-neutral");
  assert.equal(findEnvEntry("BILLING_RETURN_ORIGIN")?.provider, undefined, "the return origin is provider-neutral");
  for (const name of ["POLAR_ACCESS_TOKEN", "POLAR_SERVER", "POLAR_WEBHOOK_SECRET", "POLAR_PRODUCT_ID_MONTHLY", "POLAR_PRODUCT_ID_YEARLY", "POLAR_PRODUCT_ID_LIFETIME", "BILLING_RETURN_ORIGIN"]) {
    assert.ok(requiredInProduction("web").includes(name), `${name} is required on the web in production`);
  }
  assert.ok(!requiredInProduction("web").includes("POLAR_WEBHOOK_SECRET_PREVIOUS"), "the previous secret is for a rotation only");
});

test("manifest: the INTERNAL_API_SECRET kid layout is the real one (CT/internal/auth.ts, interface check N10)", () => {
  assert.deepEqual(INTERNAL_KID_LAYOUT.web, { signs: ["web", "webwk"], accepts: ["wk", "ws"] });
  assert.deepEqual(INTERNAL_KID_LAYOUT.socket, { signs: ["ws"], accepts: ["web", "wk", "ops"] });
  assert.deepEqual(INTERNAL_KID_LAYOUT.worker, { signs: ["wk"], accepts: ["ws", "webwk", "opswk"] });
  assert.deepEqual([...INTERNAL_KID_LAYOUT.worker.accepts].sort(), [...WORKER_ACCEPTED_KIDS].sort());
  for (const kid of WORKER_FORBIDDEN_KIDS) {
    assert.equal(([...INTERNAL_KID_LAYOUT.worker.signs, ...INTERNAL_KID_LAYOUT.worker.accepts] as string[]).includes(kid), false, kid);
  }
  const used = new Set(Object.values(INTERNAL_KID_LAYOUT).flatMap((l) => [...l.signs, ...l.accepts]));
  for (const kid of used) assert.ok((INTERNAL_KIDS as readonly string[]).includes(kid), kid);
});

// ── turbo.json and vercel.json ─────────────────────────────────────────────────────────────────────────────────────

test("turbo.json globalEnv covers every manifest name that can change a build, and holds nothing unknown or retired", () => {
  const turbo = JSON.parse(readFileSync(path.join(REPO, "turbo.json"), "utf8")) as { globalEnv: string[] };
  assert.deepEqual(fails(checkTurbo(turbo.globalEnv)), []);
  const have = new Set(turbo.globalEnv);
  for (const name of turboRequiredNames()) assert.ok(have.has(name), name);
  for (const name of ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_SENTRY_DSN", "NEXT_PUBLIC_LAUNCH_EDGE"]) {
    assert.ok(have.has(name), `${name}: a cached build must never carry another environment's public key (AQ B-03)`);
  }
});

test("checkTurbo: a missing build name, an unknown name and a retired alias each fail", () => {
  const complete = turboRequiredNames();
  assert.deepEqual(fails(checkTurbo(complete)), []);
  const out = fails(checkTurbo([...complete.filter((n) => n !== "NEXT_PUBLIC_POSTHOG_KEY"), "NOT_A_NAME", "POSTHOG_KEY"]));
  assert.equal(out.length, 3, out.join("\n"));
  assert.ok(out.some((l) => /NEXT_PUBLIC_POSTHOG_KEY can change a build/.test(l)));
  assert.ok(out.some((l) => /NOT_A_NAME is in globalEnv but not in ops\/env\/manifest\.ts/.test(l)));
  assert.ok(out.some((l) => /POSTHOG_KEY is a retired alias/.test(l)));
});

test("apps/web/vercel.json: main never auto-deploys; regions, cron and P7's functions untouched", () => {
  const v = JSON.parse(readFileSync(path.join(REPO, "apps", "web", "vercel.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(v.git, { deploymentEnabled: { main: false } });
  assert.deepEqual(v.regions, ["iad1"]);
  assert.deepEqual(v.crons, [{ path: "/api/cron/daily", schedule: "0 4 * * *" }]);
  assert.deepEqual(v.functions, {
    "app/api/coach/messages/route.ts": { maxDuration: 60, supportsCancellation: true },
    "app/api/coach/messages/[ref]/retry/route.ts": { maxDuration: 60, supportsCancellation: true },
    "app/api/me/games/export.pgn/route.ts": { maxDuration: 30, supportsCancellation: true },
  });
});

// ── env files ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A complete production env file for one service (every required name, placeholder values). */
function productionFile(service: "web" | "socket" | "worker", extra: Record<string, string> = {}): string {
  const values: Record<string, string> = {};
  for (const name of requiredInProduction(service)) values[name] = CANARY;
  if ("COACH_LLM_PROVIDER" in values) values.COACH_LLM_PROVIDER = "openrouter";
  if ("POLAR_SERVER" in values) values.POLAR_SERVER = "production";
  const rings = { web: "web:AAAA,webwk:BBBB,wk:CCCC,ws:DDDD", socket: "ws:AAAA,web:BBBB,wk:CCCC,ops:DDDD", worker: "wk:AAAA,ws:BBBB,webwk:CCCC,opswk:DDDD" };
  values.INTERNAL_API_SECRET = rings[service];
  Object.assign(values, extra);
  return Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n");
}

const prod = (service: "web" | "socket" | "worker") => ({ label: `${service}.env`, environment: "production" as const, services: [service], example: false });

test("env file: a complete production file per service passes, and no finding ever carries a value", () => {
  for (const service of ["web", "socket", "worker"] as const) {
    const findings = checkInput(readEnvFacts(productionFile(service)), prod(service));
    assert.deepEqual(fails(findings), [], service);
  }
  const noisy = checkInput(readEnvFacts(`${productionFile("web")}\nPERF_TOKEN=${CANARY}\nUNKNOWN_THING=${CANARY}`), prod("web"));
  assert.ok(fails(noisy).length >= 2);
  for (const f of noisy) assert.equal(f.message.includes(CANARY), false);
});

test("env file: a forbidden name fails in production and the launch preview, not in dev", () => {
  for (const name of ["E2E_ALLOW_REMOTE_DB", "OPENROUTER_BASE_URL", "NEXT_PUBLIC_TELEMETRY_SINK", "ALLOW_TEST_HOOKS", "POLAR_API_BASE_URL"]) {
    const facts = readEnvFacts(`${productionFile("web")}\n${name}=1`);
    assert.ok(fails(checkInput(facts, prod("web"))).some((l) => l.includes(`${name} must be absent in production`)), name);
    assert.ok(fails(checkInput(facts, { ...prod("web"), environment: "preview-launch" })).some((l) => l.includes(`${name} must be absent`)), name);
  }
  const worker = readEnvFacts(`${productionFile("worker")}\nIMPORT_FAULTS_ALLOWED=1\nWORKER_FAULT=x`);
  assert.equal(fails(checkInput(worker, prod("worker"))).filter((l) => /must be absent in production/.test(l)).length, 2);
  // In dev the same names are normal.
  assert.deepEqual(fails(checkInput(readEnvFacts("ALLOW_TEST_HOOKS=1\nOPENROUTER_BASE_URL=http://localhost:6913"), { label: "dev", environment: "dev", services: [], example: false })), []);
});

test("env file: a retired alias fails in every environment, active or commented", () => {
  for (const environment of ["dev", "production"] as const) {
    const out = fails(checkInput(readEnvFacts("ANTHROPIC_API_KEY=x\n# INTERNAL_HMAC_SECRET=\nSOCKET_AUTH_REQUIRED=false"), { label: "f", environment, services: [], example: false }));
    assert.equal(out.length, 3, out.join("\n"));
  }
});

test("env file: value rules (COACH_LLM_PROVIDER=mock, ENGINE=fake, the provider's sandbox) fail in production; names only in output", () => {
  const web = fails(checkInput(readEnvFacts(productionFile("web", { COACH_LLM_PROVIDER: "mock", POLAR_SERVER: "sandbox" })), prod("web")));
  assert.ok(web.some((l) => /^web\.env: COACH_LLM_PROVIDER: value refused in production/.test(l)), web.join("\n"));
  assert.ok(web.some((l) => /^web\.env: POLAR_SERVER: value refused in production/.test(l)), web.join("\n"));
  const worker = fails(checkInput(readEnvFacts(productionFile("worker", { ENGINE: '"FAKE"' })), prod("worker")));
  assert.ok(worker.some((l) => /ENGINE: value refused in production/.test(l)), worker.join("\n"));
  // The launch preview keeps the provider's sandbox but never the mock LLM.
  const preview = fails(checkInput(readEnvFacts("POLAR_SERVER=sandbox\nCOACH_LLM_PROVIDER=mock"), { label: "p", environment: "preview-launch", services: ["web"], example: false }));
  assert.deepEqual(preview.filter((l) => /value refused/.test(l)), ["p: COACH_LLM_PROVIDER: value refused in preview-launch (the mock LLM refuses to start in production; production uses openrouter)"]);
  // Dev: all three are normal.
  assert.deepEqual(fails(checkInput(readEnvFacts("COACH_LLM_PROVIDER=mock\nENGINE=fake\nPOLAR_SERVER=sandbox"), { label: "d", environment: "dev", services: [], example: false })), []);
});

test("env file: a missing or empty required name fails; a name of another service fails; a dev-only name fails in production", () => {
  const missing = productionFile("socket").split("\n").filter((l) => !l.startsWith("ALLOWED_ORIGINS=")).join("\n");
  assert.ok(fails(checkInput(readEnvFacts(missing), prod("socket"))).some((l) => /ALLOWED_ORIGINS is required for the socket in production but is missing/.test(l)));
  const empty = productionFile("socket", { ALLOWED_ORIGINS: "" });
  assert.ok(fails(checkInput(readEnvFacts(empty), prod("socket"))).some((l) => /ALLOWED_ORIGINS is required for the socket in production but is empty/.test(l)));
  const other = fails(checkInput(readEnvFacts(`${productionFile("worker")}\nCLERK_SECRET_KEY=${CANARY}`), prod("worker")));
  assert.ok(other.some((l) => /CLERK_SECRET_KEY is not read by worker/.test(l)), other.join("\n"));
  const devOnly = fails(checkInput(readEnvFacts(`${productionFile("worker")}\nR2_ENDPOINT=http://127.0.0.1:6924`), prod("worker")));
  assert.ok(devOnly.some((l) => /R2_ENDPOINT/.test(l)), devOnly.join("\n"));
  // An example needs the line only (values are blank there).
  const example = requiredInProduction("socket").map((n) => `${n}=`).join("\n");
  assert.deepEqual(fails(checkInput(readEnvFacts(example), { ...prod("socket"), example: true })), []);
});

test("env file: the INTERNAL_API_SECRET kid layout per service (first kid signs; a worker never holds web or ops)", () => {
  const worker = (ring: string) => fails(checkInput(readEnvFacts(productionFile("worker", { INTERNAL_API_SECRET: ring })), prod("worker")));
  assert.deepEqual(worker("wk:a,ws:b,webwk:c,opswk:d"), []);
  assert.ok(worker("ws:b,wk:a,webwk:c,opswk:d").some((l) => /must sign with kid wk first \(has ws\)/.test(l)));
  const withWeb = worker("wk:a,ws:b,webwk:c,opswk:d,web:e");
  assert.ok(withWeb.some((l) => /a worker must never hold kid web/.test(l)), withWeb.join("\n"));
  assert.ok(worker("wk:a,ws:b,webwk:c").some((l) => /lacks kid opswk/.test(l)));
  const socket = fails(checkInput(readEnvFacts(productionFile("socket", { INTERNAL_API_SECRET: "ws:a,web:b,wk:c" })), prod("socket")));
  assert.ok(socket.some((l) => /lacks kid ops/.test(l)));
  for (const f of checkInput(readEnvFacts(productionFile("worker", { INTERNAL_API_SECRET: `wk:${CANARY},web:${CANARY}` })), prod("worker"))) {
    assert.equal(f.message.includes(CANARY), false, "kids only, never key material");
  }
});

test("names-only lists: plain lines, a JSON array, Vercel's { envs: [{ key, value }] } (values ignored)", () => {
  assert.deepEqual([...readNameList("DATABASE_URL\n# comment\nCRON_SECRET=whatever\n\n").names], ["DATABASE_URL", "CRON_SECRET"]);
  assert.deepEqual([...readNameList('["APP_ENV","NEXT_PUBLIC_APP_ENV"]').names], ["APP_ENV", "NEXT_PUBLIC_APP_ENV"]);
  const vercel = readNameList(JSON.stringify({ envs: [{ key: "CLERK_SECRET_KEY", value: CANARY, target: ["production"] }, { key: "PERF_TOKEN" }] }));
  assert.deepEqual([...vercel.names], ["CLERK_SECRET_KEY", "PERF_TOKEN"]);
  assert.equal(vercel.hasValues, false);
  const out = checkInput(vercel, { label: "vercel", environment: "production", services: ["web"], example: false });
  assert.ok(fails(out).some((l) => /PERF_TOKEN must be absent in production/.test(l)));
  assert.ok(fails(out).some((l) => /CRON_SECRET is required for the web in production but is missing/.test(l)));
  for (const f of out) assert.equal(f.message.includes(CANARY), false);
});

// ── OCI examples (P13-C) and the fallback ──────────────────────────────────────────────────────────────────────────

test("OCI examples: the repository's files pass (C's production examples, or the app examples while C's are absent)", () => {
  const findings = checkOciExamples(REPO);
  assert.deepEqual(fails(findings), []);
  const notes = findings.filter((f) => f.level === "note").map((f) => f.message);
  assert.equal(notes.length, OCI_EXAMPLES.length);
  for (const ex of OCI_EXAMPLES) {
    const expected = existsSync(path.join(REPO, ex.file)) ? `${ex.file}: checked as the ${ex.service}'s production example` : `${ex.file} is absent`;
    assert.ok(notes.some((n) => n.startsWith(expected)), expected);
  }
});

test("OCI examples: fallback to the app examples (dev) when absent; a forbidden or retired line in C's example fails", () => {
  const appExamples = tempTree({
    "apps/web-socket/.env.example": "APP_ENV=local\nTIMING_PROFILE=\n",
    "apps/analysis-worker/.env.example": "APP_ENV=local\nENGINE=fake\nWORKER_FAULT=\n",
  });
  const neither = tempTree({ "README.md": "" });
  const bad = tempTree({
    "deploy/oci/.env.socket.example": `${requiredInProduction("socket").map((n) => `${n}=`).join("\n")}\nTIMING_PROFILE=\n`,
    "deploy/oci/.env.worker.example": `${requiredInProduction("worker").map((n) => `${n}=`).join("\n")}\nANTHROPIC_API_KEY=\n`,
  });
  try {
    const fb = checkOciExamples(appExamples);
    assert.deepEqual(fails(fb), [], "dev examples may carry dev-only names");
    assert.equal(fb.filter((f) => f.level === "note" && /is absent: checked the fallback/.test(f.message)).length, 2);
    const none = checkOciExamples(neither);
    assert.deepEqual(fails(none), []);
    assert.equal(none.filter((f) => /are absent: nothing to check/.test(f.message)).length, 2);
    const out = fails(checkOciExamples(bad));
    assert.ok(out.some((l) => /^deploy\/oci\/\.env\.socket\.example: TIMING_PROFILE must be absent in production/.test(l)), out.join("\n"));
    assert.ok(out.some((l) => /^deploy\/oci\/\.env\.worker\.example: ANTHROPIC_API_KEY is a retired alias/.test(l)), out.join("\n"));
  } finally {
    for (const r of [appExamples, neither, bad]) rmSync(r, { recursive: true, force: true });
  }
});

test("the committed app .env.example files use known, non-retired names only", () => {
  for (const file of ["apps/web/.env.example", "apps/web-socket/.env.example", "apps/analysis-worker/.env.example"]) {
    const full = path.join(REPO, file);
    if (!existsSync(full)) continue;
    assert.deepEqual(fails(checkInput(readEnvFacts(readFileSync(full, "utf8")), { label: file, environment: "dev", services: [], example: true })), [], file);
  }
});

test("IGNORED names are platform or build names, each with a reason", () => {
  for (const [name, reason] of Object.entries(IGNORED)) {
    assert.match(name, /^[A-Z][A-Z0-9_]*$/);
    assert.ok(reason.length > 10, name);
  }
});

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function cli(args: string[]) {
  const tsx = path.join(REPO, "apps", "web", "node_modules", ".bin", "tsx");
  // A clean environment: the checker must not depend on (or ever see) the caller's variables.
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NODE_ENV: "test" as const };
  return spawnSync(tsx, [CHECK_ENV, ...args], { encoding: "utf8", env });
}

test("CLI: exit 0 on the repository; exit 1 with names only for a forbidden name in a production env file", () => {
  const ok = cli([]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /check-env: ok/);

  const dir = mkdtempSync(path.join(tmpdir(), "check-env-cli-"));
  try {
    const file = path.join(dir, "worker.env");
    writeFileSync(file, `${productionFile("worker")}\nE2E_ALLOW_REMOTE_DB=${CANARY}\nENGINE=fake\n`);
    const bad = cli(["--no-code", "--no-oci", "--env-file", file, "--service", "worker", "--environment", "production"]);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, /FAIL worker\.env: E2E_ALLOW_REMOTE_DB must be absent in production/);
    assert.match(bad.stdout, /FAIL worker\.env: ENGINE: value refused in production/);
    assert.equal(`${bad.stdout}${bad.stderr}`.includes(CANARY), false, "a value reached the output");
    const usage = cli(["--environment", "staging"]);
    assert.equal(usage.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
