// The production smoke's reporter must never print or store the protection-bypass secret, the smoke account's cookies
// or Playwright's call log (verify-1 security F1). The error texts below are the exact shape Playwright 1.58 produces
// for a failed APIRequestContext call (playwright-core/lib/server/fetch.js: "Call log:" + one line per header).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import SafeReporter, { type SafeResults } from "./safe-reporter";
import { leaks, redactText, secretsFromEnv } from "./redact";
import type { FullConfig, FullResult, Suite, TestCase, TestResult } from "@playwright/test/reporter";

const BYPASS = "FAKE_BYPASS_SECRET_0123";
// A fake JWT, joined at run time so secret scanners do not read the fixture as a token.
const SESSION = ["eyJhbGciOiJSUzI1NiJ9", "eyJzdWIiOiJ1c2VyXzEyMyJ9", "c2lnbmF0dXJlLXZhbHVlLWZha2U"].join(".");
const CLIENT = "client_cookie_value_abcdef";

function tmpState(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-reporter-"));
  const file = path.join(dir, "state.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      cookies: [
        { name: "__session", value: SESSION, domain: "www.playchess.tech" },
        { name: "__client", value: CLIENT, domain: "clerk.playchess.tech" },
        { name: "__client_uat", value: "1700000000", domain: "www.playchess.tech" },
      ],
      origins: [],
    }),
  );
  return file;
}

const CALL_LOG_ERROR = [
  "Error: apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:6929",
  "Call log:",
  "  - → GET http://127.0.0.1:6929/api/health",
  "    - user-agent: Playwright/1.58.2",
  `    - x-vercel-protection-bypass: ${BYPASS}`,
  "    - x-vercel-set-bypass-cookie: true",
  `    - cookie: __session=${SESSION}; __client_uat=1700000000`,
].join("\n");

const EXPECT_ERROR = [
  "\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).\u001b[22mtoBe\u001b[2m(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m",
  "Expected: 200",
  "Received: 503",
  `    at /repo/apps/web/e2e/prod/authz-probes.spec.ts:60:5 (bypass in a query ?x-vercel-protection-bypass=${BYPASS})`,
  `Set-Cookie: __client=${CLIENT}; Path=/`,
].join("\n");

test("secretsFromEnv: the bypass secret and every cookie value of the storage state (short values left out)", () => {
  const s = secretsFromEnv({ VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS, PROD_SMOKE_STORAGE_STATE: tmpState() });
  assert.deepEqual(new Set(s), new Set([SESSION, CLIENT, BYPASS, "1700000000"]));
  assert.deepEqual(secretsFromEnv({ PROD_SMOKE_STORAGE_STATE: "/nonexistent/state.json" }), []);
});

test("redactText: drops the call log, header lines and every secret value; keeps the assertion", () => {
  const secrets = [BYPASS, SESSION, CLIENT];
  const a = redactText(CALL_LOG_ERROR, secrets);
  assert.equal(a, "Error: apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:6929");
  const b = redactText(EXPECT_ERROR, secrets);
  assert.match(b, /Expected: 200/);
  assert.match(b, /Received: 503/);
  assert.ok(!b.includes(BYPASS) && !b.includes(CLIENT));
  assert.match(b, /\[redacted header\]/);
  // Shape rules catch a session token the run did not know about.
  const unknown = redactText(`token __session=abc.def.ghi and ${["eyJabcdefghij", "klmnopqrstu", "vwxyz012345"].join(".")}`, []);
  assert.equal(unknown, "token __session=[redacted] and [redacted]");
  assert.equal(leaks(a, secrets), null);
  assert.equal(leaks(b, secrets), null);
  assert.equal(leaks(CALL_LOG_ERROR, secrets), "a secret value");
});

function fakeTest(id: string, title: string, outcome: ReturnType<TestCase["outcome"]>): TestCase {
  return {
    id,
    title,
    titlePath: () => ["", "prod-desktop-1440", "authz-probes.spec.ts", title],
    location: { file: "/repo/apps/web/e2e/prod/authz-probes.spec.ts", line: 60, column: 1 },
    parent: { project: () => ({ name: "prod-desktop-1440" }) },
    outcome: () => outcome,
  } as unknown as TestCase;
}

function fakeResult(status: TestResult["status"], message?: string): TestResult {
  return {
    status,
    retry: 0,
    duration: 12,
    errors: message ? [{ message }] : [],
  } as unknown as TestResult;
}

test("the reporter's log lines and results file carry no secret, header or call log", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-reporter-out-"));
  const outputFile = path.join(dir, "prod-results.json");
  const lines: string[] = [];
  const env = { VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS, PROD_SMOKE_STORAGE_STATE: tmpState() };
  const r = new SafeReporter({ outputFile, env, write: (l) => lines.push(l) });
  r.onBegin({ rootDir: "/repo/apps/web/e2e" } as FullConfig, { allTests: () => [1, 2, 3] } as unknown as Suite);
  r.onTestEnd(fakeTest("a", "api/health: production", "unexpected"), fakeResult("failed", CALL_LOG_ERROR));
  r.onTestEnd(fakeTest("b", "smoke account: /api/me", "unexpected"), fakeResult("failed", EXPECT_ERROR));
  r.onTestEnd(fakeTest("c", "robots", "expected"), fakeResult("passed"));
  r.onStdOut(`debug cookie: __session=${SESSION}\n`);
  r.onError({ message: CALL_LOG_ERROR });
  r.onEnd({ status: "failed" } as FullResult);

  const raw = fs.readFileSync(outputFile, "utf8");
  const secrets = [BYPASS, SESSION, CLIENT];
  assert.equal(leaks(raw, secrets), null, "results file");
  assert.equal(leaks(lines.join("\n"), secrets), null, "log");
  assert.ok(!/cookie:/i.test(raw) && !/x-vercel-[\w-]+\s*:/i.test(raw), "no header lines either");
  const parsed = JSON.parse(raw) as SafeResults;
  assert.equal(parsed.version, 1);
  assert.deepEqual(
    parsed.tests.map((t) => [t.title, t.outcome, t.file]),
    [
      ["api/health: production", "unexpected", "prod/authz-probes.spec.ts"],
      ["smoke account: /api/me", "unexpected", "prod/authz-probes.spec.ts"],
      ["robots", "expected", "prod/authz-probes.spec.ts"],
    ],
  );
  assert.equal(parsed.tests[0]!.error, "Error: apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:6929");
  assert.match(parsed.tests[1]!.error ?? "", /Received: 503/);
  assert.equal(parsed.redactionFallback, undefined);
});

test("the results self-check withholds error texts when a value slipped past the rules", () => {
  // The error is stored before the value is known to be secret (as if a rule missed it); the final check sees it.
  const lines: string[] = [];
  const r = new SafeReporter({ outputFile: path.join(os.tmpdir(), "unused.json"), env: {}, write: (l) => lines.push(l) });
  r.onBegin({ rootDir: "/repo" } as FullConfig, { allTests: () => [] } as unknown as Suite);
  r.onTestEnd(fakeTest("a", "x", "unexpected"), fakeResult("failed", "value tiny-secret-value echoed"));
  (r as unknown as { secrets: string[] }).secrets.push("tiny-secret-value");
  const out = r.results("failed");
  assert.equal(out.tests[0]!.error, "(error text withheld)");
  assert.match(out.redactionFallback ?? "", /a secret value/);
});
