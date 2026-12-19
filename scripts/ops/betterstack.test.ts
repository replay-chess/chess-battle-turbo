// betterstack.ts (the D11 fallback) against the local Better Stack Uptime simulator in lib/fake-api.ts (build plan
// P13-I): the same monitor list as uptimerobot.ts, create once, second run no-op, drift detected by --check and fixed
// with one PATCH, the status page and its four resources, extras pruned only on request, no request leaves loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { desiredAttributes, main } from "./betterstack";
import { guardFetchToLoopback, installBetterStackFake, startFakeApi, type BetterStackFakeState, type FakeApi, type FetchGuard } from "./lib/fake-api";
import type { Io } from "./lib/monitoring-cli";
import { monitorName, uptimeMonitors } from "./lib/uptime-monitors";
import { desiredMonitorFields } from "./uptimerobot";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const TOKEN = "bs_fake_team_token_for_tests_only";

function capture(): { io: Io; text: () => string } {
  const lines: string[] = [];
  return { io: { out: (l) => lines.push(l), err: (l) => lines.push(l) }, text: () => lines.join("\n") };
}

describe("betterstack.ts against the fake Better Stack API", () => {
  let fake: FakeApi;
  let st: BetterStackFakeState;
  let guard: FetchGuard;
  let env: NodeJS.ProcessEnv;
  const all = uptimeMonitors();
  const onPage = all.filter((d) => d.statusPage && d.env === "production");

  before(async () => {
    guard = guardFetchToLoopback();
    fake = await startFakeApi();
    st = installBetterStackFake(fake, { perPage: 3 });
    env = { BETTERSTACK_API_BASE: fake.url, BETTERSTACK_API_TOKEN: TOKEN };
  });

  after(async () => {
    guard.restore();
    await fake.close();
    assert.deepEqual(guard.refused, []);
    assert.ok(guard.urls.length > 0);
    for (const u of guard.urls) assert.equal(new URL(u).hostname, "127.0.0.1", u);
  });

  test("same checks as UptimeRobot: name, URL, interval and keyword agree for every monitor", () => {
    for (const d of all) {
      const ur = desiredMonitorFields(d);
      const bs = desiredAttributes(d);
      assert.equal(bs.pronounceable_name, ur.friendly_name);
      assert.equal(bs.url, ur.url);
      assert.equal(bs.check_frequency, ur.interval);
      assert.equal(bs.required_keyword, ur.keyword_value);
      assert.equal(bs.monitor_type, ur.type === 2 ? "keyword" : "status");
    }
  });

  test("--check on an empty team: all missing, exit 1, GET only", async () => {
    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /^VENDOR\s+KIND/m);
    assert.match(c.text(), new RegExp(`summary: ${all.length + 1} missing`));
    assert.ok(fake.requests.every((r) => r.method === "GET"));
  });

  test("--apply refused without OPS_APPLY=1 or on a foreign host, before any request", async () => {
    fake.clearRequests();
    assert.equal(await main(["--apply"], env, capture().io), 2);
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1", BETTERSTACK_API_BASE: "https://uptime.betterstack.com.evil.test" }, capture().io), 2);
    assert.equal(await main(["--apply", "--prune", "--env", "dev"], { ...env, OPS_APPLY: "", BETTERSTACK_API_TOKEN: TOKEN }, capture().io), 2);
    assert.equal(fake.requests.length, 0);
  });

  test("--apply creates monitors, the page and its resources once; the second run writes nothing", async () => {
    fake.clearRequests();
    const c = capture();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, c.io), 0, c.text());
    const writes = fake.writes().map((w) => `${w.method} ${w.path.replace(/\d+/g, ":id")}`);
    assert.deepEqual(writes, [
      ...all.map(() => "POST /api/v:id/monitors"),
      "POST /api/v:id/status-pages",
      ...onPage.map(() => "POST /api/v:id/status-pages/:id/resources"),
    ]);
    assert.equal(st.statusPages[0]!.attributes.custom_domain, "status.playchess.tech");
    const resources = st.resources[st.statusPages[0]!.id]!;
    assert.deepEqual(resources.map((r) => r.attributes.public_name), onPage.map((d) => d.publicName));
    const web = st.monitors.find((m) => m.attributes.pronounceable_name === "Replay Chess · Website")!;
    assert.equal(web.attributes.monitor_type, "keyword");
    assert.equal(web.attributes.required_keyword, '"ok":true');
    assert.ok(fake.requests.every((r) => r.headers.authorization === `Bearer ${TOKEN}`));
    assert.ok(!c.text().includes(TOKEN));

    fake.clearRequests();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.equal(fake.writes().length, 0);
    const chk = capture();
    assert.equal(await main(["--check"], env, chk.io), 0);
    assert.match(chk.text(), new RegExp(`summary: ${all.length + 1 + onPage.length} ok`));
  });

  test("drift in a keyword and in a resource's public name: --check exit 1, --apply fixes it", async () => {
    const ws = st.monitors.find((m) => m.attributes.pronounceable_name === monitorName({ env: "production", title: "Game server" }))!;
    ws.attributes.required_keyword = "ready";
    const res = st.resources[st.statusPages[0]!.id]!.find((r) => r.attributes.public_name === "Media")!;
    res.attributes.public_name = "CDN";
    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /Replay Chess · Game server\s+drift\s+differs: required_keyword/);
    assert.match(c.text(), /Media\s+drift\s+differs: public_name/);
    fake.clearRequests();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.deepEqual(
      fake.writes().map((w) => `${w.method} ${w.path.replace(/\d+/g, ":id")}`),
      ["PATCH /api/v:id/monitors/:id", "DELETE /api/v:id/status-pages/:id/resources/:id", "POST /api/v:id/status-pages/:id/resources"],
    );
    assert.equal(await main(["--check"], env, capture().io), 0);
  });

  test("extras are pruned only with --prune; unmanaged monitors stay", async () => {
    st.monitors.push({ id: "1", type: "monitor", attributes: { pronounceable_name: "Replay Chess dev · Old worker", url: "https://example.org/ready" } });
    st.monitors.push({ id: "2", type: "monitor", attributes: { pronounceable_name: "Side project", url: "https://example.org/" } });
    const c = capture();
    assert.equal(await main(["--check", "--env", "dev"], env, c.io), 1);
    assert.match(c.text(), /Replay Chess dev · Old worker\s+extra/);
    fake.clearRequests();
    assert.equal(await main(["--apply", "--env", "dev"], { ...env, OPS_APPLY: "1" }, capture().io), 1);
    assert.equal(fake.writes().length, 0);
    assert.equal(await main(["--apply", "--prune", "--env", "dev"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.deepEqual(fake.writes().map((w) => `${w.method} ${w.path}`), ["DELETE /api/v2/monitors/1"]);
    assert.ok(st.monitors.some((m) => m.id === "2"));
    assert.ok(!fake.requests.some((r) => r.path.startsWith("/api/v2/status-pages")), "--env dev never touches the page");
  });

  test("a bad token is an API error (exit 3), the token not printed", async () => {
    const c = capture();
    // The fake rejects requests without a bearer token; an empty token would be refused earlier (exit 2).
    assert.equal(await main(["--check"], { ...env, BETTERSTACK_API_BASE: `${fake.url}/missing` }, c.io), 3);
    assert.ok(!c.text().includes(TOKEN));
  });

  test("the CLI (spawned) exits 0 in sync and prints JSON rows with --json", async () => {
    const res = await new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(HERE, "betterstack.ts"), "--check", "--json"], {
        cwd: ROOT,
        env: { ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (b: Buffer) => (out += b.toString()));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, out }));
    });
    assert.equal(res.code, 0);
    const rows = JSON.parse(res.out) as { status: string }[];
    assert.ok(rows.length >= all.length + 1);
    assert.ok(rows.every((r) => r.status === "ok"));
  });
});
