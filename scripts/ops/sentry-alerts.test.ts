// sentry-alerts.ts against the local Sentry simulator in lib/fake-api.ts (build plan P13-I): print offline, check
// finds everything missing, apply refuses without OPS_APPLY / on a foreign host, creates once, the second run is a
// no-op, check detects drift (and apply repairs it with one write), extras are reported and pruned only on request,
// Q7's monitor limit, and no request ever leaves loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { guardFetchToLoopback, installSentryFake, startFakeApi, type FakeApi, type FetchGuard, type SentryFakeState } from "./lib/fake-api";
import type { Io } from "./lib/monitoring-cli";
import { cronMonitors, desiredSentry, issueRules, main, metricRules, ruleName, sentryConfig } from "./sentry-alerts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const TOKEN = "sntrys_fake_token_for_tests_only_0123456789";
const OWNER = "owner@example.test";

function capture(): { io: Io; out: string[]; err: string[]; text: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l) => out.push(l), err: (l) => err.push(l) }, out, err, text: () => [...out, ...err].join("\n") };
}

const counts = () => {
  const issues = issueRules().reduce((n, r) => n + r.projects.length * r.envs.length, 0);
  const metrics = metricRules({ coachSpendAlertUsd: 4 }).reduce((n, r) => n + r.envs.length, 0);
  return { issues, metrics, monitors: cronMonitors().length };
};

describe("sentry-alerts.ts against the fake Sentry API", () => {
  let fake: FakeApi;
  let st: SentryFakeState;
  let guard: FetchGuard;
  let env: NodeJS.ProcessEnv;

  before(async () => {
    guard = guardFetchToLoopback();
    fake = await startFakeApi();
    // Small pages so every list call has to follow Sentry's Link-header pagination.
    st = installSentryFake(fake, { ownerEmail: OWNER, pageSize: 4 });
    env = { SENTRY_API_BASE: fake.url, SENTRY_ALERTS_TOKEN: TOKEN, SENTRY_ALERT_EMAIL: OWNER };
  });

  after(async () => {
    guard.restore();
    await fake.close();
    // No request of the code under test left loopback.
    assert.deepEqual(guard.refused, []);
    assert.ok(guard.urls.length > 0);
    for (const u of guard.urls) assert.equal(new URL(u).hostname, "127.0.0.1", u);
  });

  test("one list: every rule exists for dev and production, differing only in name and environment", () => {
    const cfg = sentryConfig({});
    const d = desiredSentry(cfg, ["dev", "production"], "1001");
    for (const r of issueRules()) {
      const dev = d.issues.filter((i) => i.body.name === ruleName("dev", r.title));
      const prod = d.issues.filter((i) => i.body.name === ruleName("production", r.title));
      assert.equal(dev.length, r.projects.length);
      assert.equal(prod.length, r.projects.length);
      for (let k = 0; k < dev.length; k++) {
        const strip = (b: Record<string, unknown>) => Object.fromEntries(Object.entries(b).filter(([key]) => key !== "name" && key !== "environment"));
        assert.deepEqual(strip(dev[k]!.body), strip(prod[k]!.body));
        assert.equal(dev[k]!.body.environment, "dev");
        assert.equal(prod[k]!.body.environment, "production");
      }
    }
    const c = counts();
    assert.equal(d.issues.length, c.issues);
    assert.equal(d.metrics.length, c.metrics);
    // OpenRouter, never Anthropic, in the coach rules.
    const all = JSON.stringify([d, issueRules(), metricRules({ coachSpendAlertUsd: 4 })]);
    assert.match(all, /OpenRouter/);
    assert.doesNotMatch(all, /anthropic/i);
    // The plan's metric names, corrected to what the code emits.
    for (const name of ["api.duration_ms", "ws.persist.fail", "ws.outbox.oldest_ms", "ws.loop_lag_ms.p99", "worker.queue.oldest_s", "worker.review_ready_ms", "coach.first_sentence_ms", "coach.cost_micro_usd"])
      assert.ok(d.metrics.some((m) => String(m.body.aggregate).includes(`,${name},`)), name);
    // No rule on a metric the code does not emit (legacy.api_call: the middleware tombstones count in Vercel's logs).
    assert.ok(!d.metrics.some((m) => String(m.body.aggregate).includes("legacy.api_call")));
    // worker-backup is the first cron monitor (Q7).
    assert.equal(d.monitors[0]!.slug, "worker-backup");
    assert.equal((d.monitors[0]!.body.config as Record<string, unknown>).schedule, "0 21 * * *");
  });

  test("--print is offline: no token, no request", async () => {
    const before = fake.requests.length;
    const c = capture();
    const code = await main(["--print"], {}, c.io);
    assert.equal(code, 0);
    assert.equal(fake.requests.length, before);
    assert.match(c.text(), /RC production · Error spike/);
    assert.match(c.text(), /worker-backup/);
  });

  test("--check on an empty org: every item missing, exit 1, no write", async () => {
    fake.clearRequests();
    const c = capture();
    const code = await main(["--check"], env, c.io);
    assert.equal(code, 1);
    const t = c.text();
    assert.match(t, /^VENDOR\s+KIND\s+ENV\s+NAME\s+STATUS\s+DETAIL/m);
    const c0 = counts();
    assert.match(t, new RegExp(`summary: ${c0.issues + c0.metrics + c0.monitors} missing, 1 info`));
    assert.equal(fake.writes().length, 0);
    // Pagination was followed (members, rules, alert rules, monitors are all paged at 4).
    assert.ok(fake.requests.every((r) => r.method === "GET"));
  });

  test("--apply without OPS_APPLY=1 is refused before any request", async () => {
    fake.clearRequests();
    const c = capture();
    assert.equal(await main(["--apply"], env, c.io), 2);
    assert.match(c.text(), /OPS_APPLY=1/);
    assert.equal(fake.requests.length, 0);
  });

  test("a host outside the allow-list (or plain http on a public host) is refused before any request", async () => {
    const urlsBefore = guard.urls.length;
    for (const base of ["https://sentry.example.com", "http://sentry.io", "https://evil.sentry.io.example.net"]) {
      const c = capture();
      assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1", SENTRY_API_BASE: base }, c.io), 2, base);
      assert.match(c.text(), /refused/);
      const c2 = capture();
      assert.equal(await main(["--check"], { ...env, SENTRY_API_BASE: base }, c2.io), 2, base);
    }
    assert.equal(guard.urls.length, urlsBefore);
  });

  test("--apply creates everything once; the second run is a no-op; --check is then green", async () => {
    fake.clearRequests();
    const c = capture();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, c.io), 0, c.text());
    const c0 = counts();
    const writes = fake.writes();
    assert.equal(writes.length, c0.issues + c0.metrics + c0.monitors);
    assert.ok(writes.every((w) => w.method === "POST"));
    assert.ok(writes.every((w) => w.headers.authorization === `Bearer ${TOKEN}`));
    assert.equal(st.alertRules.length, c0.metrics);
    assert.equal(st.monitors.length, c0.monitors);
    assert.equal(st.rules["replay-chess-web"]!.length, issueRules().filter((r) => r.projects.includes("web")).length * 2);
    assert.equal(st.rules["replay-chess-worker"]!.length, issueRules().filter((r) => r.projects.includes("worker")).length * 2);
    // Every action e-mails the owner member (user id 1001 in the fake), never the other member.
    assert.ok(Object.values(st.rules).flat().every((r) => JSON.stringify(r.actions).includes('"targetIdentifier":"1001"')));

    fake.clearRequests();
    const again = capture();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, again.io), 0);
    assert.equal(fake.writes().length, 0, "second apply must not write");

    const chk = capture();
    assert.equal(await main(["--check"], env, chk.io), 0);
    assert.match(chk.text(), new RegExp(`summary: ${c0.issues + c0.metrics + c0.monitors} ok, 1 info`));
    // The token never appears in what the script prints.
    for (const cap of [c, again, chk]) assert.ok(!cap.text().includes(TOKEN));
  });

  test("--check detects drift on a metric alert and a cron monitor; --apply repairs each with one PUT", async () => {
    const spike = st.alertRules.find((r) => r.name === "RC production · Error spike")!;
    (spike.triggers as Record<string, unknown>[])[0]!.alertThreshold = 80;
    const backup = st.monitors.find((m) => m.slug === "worker-backup")!;
    (backup.config as Record<string, unknown>).checkin_margin = 5;

    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /RC production · Error spike\s+drift\s+differs: triggers\[0\]\.alertThreshold/);
    assert.match(c.text(), /worker-backup\s+drift\s+differs: config\.checkin_margin/);

    fake.clearRequests();
    const a = capture();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, a.io), 0, a.text());
    const writes = fake.writes();
    assert.deepEqual(writes.map((w) => w.method).sort(), ["PUT", "PUT"]);
    assert.ok(writes.some((w) => w.path === `/api/0/organizations/replay-chess-uf/alert-rules/${String(spike.id)}/`));
    assert.ok(writes.some((w) => w.path === "/api/0/organizations/replay-chess-uf/monitors/worker-backup/"));
    assert.equal(await main(["--check"], env, capture().io), 0);
  });

  test("drift in an issue rule's environment is detected (dev and prod cannot silently swap)", async () => {
    const rule = st.rules["replay-chess-worker"]!.find((r) => r.name === "RC production · Backup job failed")!;
    rule.environment = "dev";
    const c = capture();
    assert.equal(await main(["--check", "--env", "production"], env, c.io), 1);
    assert.match(c.text(), /Backup job failed\s+drift\s+differs: environment/);
    assert.equal(await main(["--apply", "--env", "production"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.equal(st.rules["replay-chess-worker"]!.find((r) => r.id === rule.id)!.environment, "production");
  });

  test("extra managed rules are drift; only --apply --prune deletes them; unmanaged rules are never touched", async () => {
    st.rules["replay-chess-web"]!.push({ id: "9001", name: "RC production · Retired rule", environment: "production", actions: [] });
    st.rules["replay-chess-web"]!.push({ id: "9002", name: "Someone's own rule", environment: "production", actions: [] });

    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /RC production · Retired rule\s+extra/);
    assert.doesNotMatch(c.text(), /Someone's own rule/);

    fake.clearRequests();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, capture().io), 1, "extras left without --prune still count");
    assert.equal(fake.writes().length, 0);

    fake.clearRequests();
    assert.equal(await main(["--apply", "--prune"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.deepEqual(
      fake.writes().map((w) => `${w.method} ${w.path}`),
      ["DELETE /api/0/projects/replay-chess-uf/replay-chess-web/rules/9001/"],
    );
    assert.ok(st.rules["replay-chess-web"]!.some((r) => r.id === "9002"));
  });

  test("the automatic Vercel monitor for /api/cron/daily is observed, never created", async () => {
    st.monitors.push({ id: "mon-v", slug: "api-cron-daily", name: "/api/cron/daily", project: "replay-chess-web", config: {} });
    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 0);
    assert.match(c.text(), /vercel: api-cron-daily\s+ok/);
  });

  test("errors: unknown owner e-mail, missing token, bad arguments", async () => {
    const a = capture();
    assert.equal(await main(["--check"], { ...env, SENTRY_ALERT_EMAIL: "nobody@example.test" }, a.io), 2);
    assert.match(a.text(), /not a member/);
    const b = capture();
    assert.equal(await main(["--check"], { ...env, SENTRY_ALERTS_TOKEN: "" }, b.io), 2);
    assert.match(b.text(), /SENTRY_ALERTS_TOKEN is not set/);
    assert.equal(await main(["--check", "--prune"], env, capture().io), 2);
    assert.equal(await main(["--frobnicate"], env, capture().io), 2);
    assert.equal(await main(["--check", "--apply"], env, capture().io), 2);
  });

  test("an API error exits 3 with the status, not the token", async () => {
    const c = capture();
    assert.equal(await main(["--check"], { ...env, SENTRY_ORG: "other-org" }, c.io), 3);
    assert.match(c.text(), /HTTP 404/);
    assert.ok(!c.text().includes(TOKEN));
  });

  test("the CLI prints the table and exits 1 on drift (spawned, against the same fake)", async () => {
    const mon = st.monitors.find((m) => m.slug === "housekeeping")!;
    (mon.config as Record<string, unknown>).schedule = "0 22 * * *";
    const run = (args: string[]) =>
      new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(HERE, "sentry-alerts.ts"), ...args], {
          cwd: ROOT,
          env: { ...env },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        child.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout }));
      });
    const r = await run(["--check"]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^VENDOR\s+KIND/m);
    assert.match(r.stdout, /housekeeping\s+drift\s+differs: config\.schedule/);
    (mon.config as Record<string, unknown>).schedule = "0 21 * * *";
    assert.equal((await run(["--check", "--json"])).code, 0);
  });
});

describe("Q7: SENTRY_CRON_MONITOR_LIMIT keeps worker-backup first", () => {
  test("limit 2 creates worker-backup and housekeeping only; the rest are skipped, not drift", async () => {
    const guard = guardFetchToLoopback();
    const fake = await startFakeApi();
    try {
      const st = installSentryFake(fake, { ownerEmail: OWNER });
      const env = { SENTRY_API_BASE: fake.url, SENTRY_ALERTS_TOKEN: TOKEN, SENTRY_ALERT_EMAIL: OWNER, SENTRY_CRON_MONITOR_LIMIT: "2", OPS_APPLY: "1" };
      const c = capture();
      assert.equal(await main(["--apply"], env, c.io), 0, c.text());
      assert.deepEqual(st.monitors.map((m) => m.slug), ["worker-backup", "housekeeping"]);
      assert.match(c.text(), /p10-planner\s+skipped/);
      assert.equal(await main(["--check"], env, capture().io), 0);
    } finally {
      guard.restore();
      await fake.close();
    }
    assert.deepEqual(guard.refused, []);
  });
});
