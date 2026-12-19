/**
 * open.ts without a database (phase-13 plan §7.12, window step 17): the dry run runs P11's notice.ts for real in its
 * `--dry-run` mode and prints the audit row and the PostHog request without connecting anywhere; the refusals (PostHog
 * host allow-list, missing key, unknown flags) happen before step 1; `--apply` asks before each step and a wrong answer
 * stops it; a failing notice step stops the run before the database is opened. The audit write and the annotation POST
 * on a real Postgres and a loopback server: open.int.test.ts.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { annotationRequest, main, noticeArgs, openedEntry, parseArgs, type Io } from "./open";

const sink = (answers: string[] = []) => {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), ask: async (p) => (asked.push(p), answers.shift() ?? "") };
  return { io, out, err, asked };
};

const never = {
  openDb: async () => {
    throw new Error("the database must not be opened");
  },
  fetchImpl: (async () => {
    throw new Error("nothing may be fetched");
  }) as typeof fetch,
};

describe("plan", () => {
  it("notice.ts arguments: clear, the target, the channel, --dry-run unless applying", () => {
    assert.deepEqual(noticeArgs(parseArgs([])), ["clear", "--target", "production", "--via", "ssh", "--dry-run"]);
    assert.deepEqual(noticeArgs(parseArgs(["--apply", "--target", "dev", "--via", "gh"])), ["clear", "--target", "dev", "--via", "gh"]);
  });
  it("the audit row is SYSTEM launch.opened with counts-free meta that passes P4's PII rules", () => {
    assert.deepEqual(openedEntry("early", "production"), { category: "SYSTEM", action: "launch.opened", actorKind: "SYSTEM", targetType: "launch", targetId: "early", meta: { variant: "early", target: "production" } });
  });
  it("the PostHog request: default US host, project id placeholder in a dry run, allow-listed hosts only", () => {
    const at = new Date("2027-03-14T04:55:00Z");
    const r = annotationRequest({}, at, "early");
    assert.equal(r.url, "https://us.posthog.com/api/projects/<POSTHOG_PROJECT_ID>/annotations/");
    assert.deepEqual(JSON.parse(r.body), { content: "Launch opened (early)", date_marker: "2027-03-14T04:55:00.000Z", scope: "project", creation_type: "USR" });
    assert.equal(annotationRequest({ POSTHOG_API_HOST: "https://eu.posthog.com/", POSTHOG_PROJECT_ID: "123" }, at, "full").url, "https://eu.posthog.com/api/projects/123/annotations/");
    assert.throws(() => annotationRequest({ POSTHOG_API_HOST: "https://evil.example.com" }, at, "early"), /not allowed/);
    assert.throws(() => annotationRequest({ POSTHOG_API_HOST: "http://us.posthog.com" }, at, "early"), /not allowed/);
    assert.throws(() => annotationRequest({ POSTHOG_PROJECT_ID: "12; DROP" }, at, "early"), /must be a number/);
  });
});

describe("dry run (default)", () => {
  it("runs P11's notice.ts clear --dry-run for real, prints the row and the request, opens no database, sends nothing", async () => {
    const { io, out } = sink();
    const code = await main([], { env: {}, io, ...never, variant: "early" });
    assert.equal(code, 0, out.join("\n"));
    assert.ok(out.includes("1 notice   notice.ts clear --target production --via ssh --dry-run"));
    assert.ok(out.some((l) => l.startsWith("2 audit    audit_logs SYSTEM launch.opened target launch/early")));
    assert.ok(out.some((l) => l.startsWith("3 annotate POST https://us.posthog.com/api/projects/<POSTHOG_PROJECT_ID>/annotations/")));
    assert.equal(out.at(-1), "open: dry run done; nothing was changed");
  });
});

describe("refusals and stops", () => {
  it("--apply without the PostHog key or project is refused before step 1", async () => {
    let ran = 0;
    const { io, err } = sink();
    const code = await main(["--apply", "--yes"], { env: {}, io, ...never, variant: "early", runNotice: async () => (ran++, 0) });
    assert.equal(code, 2);
    assert.match(err.join(), /POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID/);
    assert.equal(ran, 0);
  });
  it("unknown flags, --yes without --apply, a bad PostHog host → exit 2", async () => {
    for (const [argv, env, re] of [
      [["--force"], {}, /unknown argument/],
      [["--yes"], {}, /only goes with --apply/],
      [[], { POSTHOG_API_HOST: "https://posthog.example.com" }, /not allowed/],
    ] as const) {
      const { io, err } = sink();
      assert.equal(await main([...argv], { env: { ...env }, io, ...never, variant: "early" }), 2);
      assert.match(err.join(), re);
    }
  });
  it("--apply asks before a step; a wrong answer stops before anything runs", async () => {
    let ran = 0;
    const s = sink(["yes"]);
    const code = await main(["--apply"], { env: { POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" }, io: s.io, ...never, variant: "early", runNotice: async () => (ran++, 0) });
    assert.equal(code, 2);
    assert.match(s.asked[0]!, /Type "notice" to run step notice, or "skip"/);
    assert.equal(ran, 0);
  });
  it("a failing notice step stops the run (exit 1) before the database is opened", async () => {
    const s = sink(["notice"]);
    const code = await main(["--apply"], { env: { POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" }, io: s.io, ...never, variant: "early", runNotice: async () => 1 });
    assert.equal(code, 1);
    assert.match(s.err.join(), /notice\.ts exited 1/);
  });
});
