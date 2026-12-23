// The launch copy and the annotate script (verify-1 plan-completeness F10, UI F2).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { main as annotate, parseAnnotateArgs } from "./annotate";
import { ANNOTATIONS, L1_NOTICE, L3_RESOLVED, l2Announcement } from "./lib/launch-copy";
import { REPO_ROOT } from "./lib/variant";

const LAUNCH_MD = readFileSync(path.join(REPO_ROOT, "docs/runbooks/launch.md"), "utf8");

test("L1 fits the notice, names no duration, and is the runbook's line", () => {
  assert.ok(L1_NOTICE.length <= 160);
  assert.doesNotMatch(L1_NOTICE, /hour|minute|back in/i, "the maintenance page shows the time itself");
  assert.ok(LAUNCH_MD.includes(`L1='${L1_NOTICE}'`));
  assert.equal((LAUNCH_MD.match(/--message "<text>"/g) ?? []).length, 0, "no placeholder message left");
});

test("L2 and L3 are the runbook's status-page copy; one brand spelling", () => {
  assert.ok(LAUNCH_MD.includes(l2Announcement("2027-01-20").replace("2027-01-20", "<YYYY-MM-DD>")));
  assert.ok(LAUNCH_MD.includes(L3_RESOLVED));
  assert.throws(() => l2Announcement("20 Jan"), /YYYY-MM-DD/);
  for (const s of [L1_NOTICE, l2Announcement("2027-01-20"), L3_RESOLVED]) assert.doesNotMatch(s, /Replay Chess/);
});

test("annotate: only the listed texts; dry run prints the request; apply posts once with the key in the header", async () => {
  assert.throws(() => parseAnnotateArgs(["--text", "anything"]), /must be one of/);
  assert.deepEqual(parseAnnotateArgs(["--text", "Launch freeze", "--apply"]), { text: "Launch freeze", apply: true });
  assert.ok(ANNOTATIONS.includes("Launch freeze"));
  const lines: string[] = [];
  const at = () => new Date("2027-01-20T04:00:00Z");
  assert.equal(await annotate(["--text", "Launch freeze"], { env: { POSTHOG_API_HOST: "http://127.0.0.1:6911", POSTHOG_PROJECT_ID: "1" }, out: (l) => lines.push(l), now: at, variant: "early" }), 0);
  assert.match(lines.join("\n"), /dry run POST 127\.0\.0\.1:6911\/api\/projects\/1\/annotations\/ .*"content":"Launch freeze \(early\)"/);
  const calls: { url: string; auth: string | null }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    return new Response("{}", { status: 201 });
  }) as unknown as typeof fetch;
  const env = { POSTHOG_API_HOST: "http://127.0.0.1:6911", POSTHOG_PROJECT_ID: "1", POSTHOG_PERSONAL_API_KEY: "phx_test_key" };
  const out: string[] = [];
  assert.equal(await annotate(["--text", "Launch freeze", "--apply"], { env, fetchImpl, now: at, variant: "early", out: (l) => out.push(l) }), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.auth, "Bearer phx_test_key");
  assert.ok(!out.join("\n").includes("phx_test_key"), "the key is never printed");
  assert.equal(await annotate(["--text", "Launch freeze"], { env: { POSTHOG_API_HOST: "https://evil.example.com" }, out: () => undefined }), 2, "a foreign host is refused");
});
