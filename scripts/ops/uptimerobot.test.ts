// uptimerobot.ts against the local UptimeRobot v2 simulator in lib/fake-api.ts (build plan P13-I): create once, second
// run no-op, drift detected by --check (interval, alert contact, a type change that needs delete + create and moves the
// status page), extras pruned only on request, --env dev leaves the status page alone, check mode never sends a write
// method, and no request leaves loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { UPTIMEROBOT_WRITE_METHODS, guardFetchToLoopback, installUptimeRobotFake, startFakeApi, type FakeApi, type FetchGuard, type RecordedRequest, type UptimeRobotFakeState } from "./lib/fake-api";
import type { Io } from "./lib/monitoring-cli";
import { STATUS_PAGE, monitorName, uptimeMonitors } from "./lib/uptime-monitors";
import { main } from "./uptimerobot";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const KEY = "u1234567-fakeuptimerobotkeyfortests";
const OWNER = "owner@example.test";

function capture(): { io: Io; text: () => string } {
  const lines: string[] = [];
  return { io: { out: (l) => lines.push(l), err: (l) => lines.push(l) }, text: () => lines.join("\n") };
}
const method = (r: RecordedRequest) => r.path.split("/").pop() ?? "";
const isWrite = (r: RecordedRequest) => UPTIMEROBOT_WRITE_METHODS.has(method(r));

describe("uptimerobot.ts against the fake UptimeRobot API", () => {
  let fake: FakeApi;
  let st: UptimeRobotFakeState;
  let guard: FetchGuard;
  let env: NodeJS.ProcessEnv;
  const all = uptimeMonitors();
  const pageMonitors = all.filter((d) => d.statusPage && d.env === "production");

  before(async () => {
    guard = guardFetchToLoopback();
    fake = await startFakeApi();
    st = installUptimeRobotFake(fake, { ownerEmail: OWNER, pageLimit: 3 });
    env = { UPTIMEROBOT_API_BASE: fake.url, UPTIMEROBOT_API_KEY: KEY, UPTIME_ALERT_EMAIL: OWNER };
  });

  after(async () => {
    guard.restore();
    await fake.close();
    assert.deepEqual(guard.refused, []);
    assert.ok(guard.urls.length > 0);
    for (const u of guard.urls) assert.equal(new URL(u).hostname, "127.0.0.1", u);
  });

  test("the list matches plan §10.3: five production monitors, two dev, four on the status page, none waking Neon", () => {
    assert.deepEqual(all.filter((d) => d.env === "production").map((d) => d.title), ["Website", "Landing", "Game server", "Coaching engine", "Media"]);
    assert.deepEqual(all.filter((d) => d.env === "dev").map((d) => d.title), ["Website", "Game server"]);
    assert.deepEqual(pageMonitors.map((d) => d.publicName), ["Website", "Game server", "Coaching engine", "Media"]);
    for (const d of all) {
      assert.doesNotMatch(d.url, /deep=/);
      assert.equal(d.intervalSec, d.env === "production" && d.id !== "media" ? 300 : 900);
    }
    assert.equal(all.find((d) => d.id === "worker")!.url, "https://ws-chess.playchess.tech/worker/ready");
  });

  test("--print is offline", async () => {
    const c = capture();
    assert.equal(await main(["--print"], {}, c.io), 0);
    assert.equal(fake.requests.length, 0);
    assert.match(c.text(), /Replay Chess · Coaching engine/);
    assert.match(c.text(), /status\.playchess\.tech/);
  });

  test("--check on an empty account: all missing, exit 1, only read methods sent", async () => {
    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /^VENDOR\s+KIND/m);
    assert.match(c.text(), new RegExp(`summary: ${all.length + 1} missing`));
    assert.equal(fake.writes(isWrite).length, 0);
    assert.deepEqual([...new Set(fake.requests.map(method))].sort(), ["getAlertContacts", "getMonitors", "getPSPs"]);
  });

  test("--apply is refused without OPS_APPLY=1 and for a host outside the allow-list, before any request", async () => {
    fake.clearRequests();
    const urls = guard.urls.length;
    assert.equal(await main(["--apply"], env, capture().io), 2);
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1", UPTIMEROBOT_API_BASE: "https://api.uptimerobot.com.example.org" }, capture().io), 2);
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1", UPTIMEROBOT_API_BASE: "http://api.uptimerobot.com" }, capture().io), 2);
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1", UPTIMEROBOT_API_KEY: "" }, capture().io), 2);
    assert.equal(fake.requests.length, 0);
    assert.equal(guard.urls.length, urls);
  });

  test("--apply creates every monitor and the status page once; a second run writes nothing; --check is green", async () => {
    fake.clearRequests();
    const c = capture();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, c.io), 0, c.text());
    assert.deepEqual(fake.writes(isWrite).map(method), [...all.map(() => "newMonitor"), "newPSP"]);
    assert.equal(st.monitors.length, all.length);
    const psp = st.psps[0]!;
    assert.equal(psp.friendly_name, STATUS_PAGE.name);
    assert.equal(psp.custom_url, "status.playchess.tech");
    const ids = pageMonitors.map((d) => st.monitors.find((m) => m.friendly_name === monitorName(d))!.id);
    assert.deepEqual([...(psp.monitors as number[])].sort(), [...(ids as number[])].sort());
    const web = st.monitors.find((m) => m.friendly_name === "Replay Chess · Website")!;
    assert.equal(web.type, 2);
    assert.equal(web.keyword_type, 2);
    assert.equal(web.keyword_value, '"ok":true');
    assert.deepEqual((web.alert_contacts as { id: string }[]).map((a) => a.id), ["0993765"]);
    // The key travels in the form body only, and is never printed.
    assert.ok(fake.requests.every((r) => (r.body as Record<string, string>).api_key === KEY && !r.headers.authorization));
    assert.ok(!c.text().includes(KEY));

    fake.clearRequests();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.equal(fake.writes(isWrite).length, 0);
    const chk = capture();
    assert.equal(await main(["--check"], env, chk.io), 0);
    assert.match(chk.text(), new RegExp(`summary: ${all.length + 1} ok`));
  });

  test("drift: an edited interval and a removed alert contact; apply repairs both with editMonitor", async () => {
    const landing = st.monitors.find((m) => m.friendly_name === "Replay Chess · Landing")!;
    landing.interval = 60;
    const media = st.monitors.find((m) => m.friendly_name === "Replay Chess · Media")!;
    media.alert_contacts = [];
    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /Replay Chess · Landing\s+drift\s+differs: interval/);
    assert.match(c.text(), /Replay Chess · Media\s+drift\s+differs: alert_contacts/);
    fake.clearRequests();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.deepEqual(fake.writes(isWrite).map(method), ["editMonitor", "editMonitor"]);
    assert.equal(await main(["--check"], env, capture().io), 0);
  });

  test("a type change cannot be edited: delete + create, then the status page follows the new id", async () => {
    const ws = st.monitors.find((m) => m.friendly_name === "Replay Chess · Game server")!;
    ws.type = 1;
    delete ws.keyword_type;
    delete ws.keyword_value;
    const oldId = ws.id;
    fake.clearRequests();
    const c = capture();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, c.io), 0, c.text());
    assert.deepEqual(fake.writes(isWrite).map(method), ["deleteMonitor", "newMonitor", "editPSP"]);
    const fresh = st.monitors.find((m) => m.friendly_name === "Replay Chess · Game server")!;
    assert.notEqual(fresh.id, oldId);
    assert.ok((st.psps[0]!.monitors as number[]).includes(fresh.id as number));
    assert.ok(!(st.psps[0]!.monitors as number[]).includes(oldId as number));
    assert.equal(await main(["--check"], env, capture().io), 0);
  });

  test("extras: reported by --check, deleted only by --apply --prune; other monitors are never touched", async () => {
    st.monitors.push({ id: 1, friendly_name: "Replay Chess · Old landing", url: "https://playchess.tech/", type: 1, interval: 300, alert_contacts: [] });
    st.monitors.push({ id: 2, friendly_name: "My blog", url: "https://example.org/", type: 1, interval: 300, alert_contacts: [] });
    const c = capture();
    assert.equal(await main(["--check"], env, c.io), 1);
    assert.match(c.text(), /Replay Chess · Old landing\s+extra/);
    assert.doesNotMatch(c.text(), /My blog/);
    fake.clearRequests();
    assert.equal(await main(["--apply"], { ...env, OPS_APPLY: "1" }, capture().io), 1);
    assert.equal(fake.writes(isWrite).length, 0);
    assert.equal(await main(["--apply", "--prune"], { ...env, OPS_APPLY: "1" }, capture().io), 0);
    assert.deepEqual(
      fake.writes(isWrite).map((r) => `${method(r)} ${String((r.body as Record<string, string>).id)}`),
      ["deleteMonitor 1"],
    );
    assert.ok(st.monitors.some((m) => m.friendly_name === "My blog"));
  });

  test("--env dev manages the dev monitors only and never reads or writes the status page", async () => {
    fake.clearRequests();
    const c = capture();
    assert.equal(await main(["--check", "--env", "dev"], env, c.io), 0);
    assert.match(c.text(), /summary: 2 ok/);
    assert.ok(!fake.requests.some((r) => method(r).endsWith("PSP") || method(r) === "getPSPs"));
  });

  test("an alert e-mail the account does not have is refused", async () => {
    const c = capture();
    assert.equal(await main(["--check"], { ...env, UPTIME_ALERT_EMAIL: "nobody@example.test" }, c.io), 2);
    assert.match(c.text(), /UPTIME_ALERT_EMAIL is not an e-mail alert contact/);
  });

  test("an API failure (stat: fail) exits 3 without the key", async () => {
    const c = capture();
    assert.equal(await main(["--check"], { ...env, UPTIMEROBOT_API_BASE: `${fake.url}/nowhere` }, c.io), 3);
    assert.ok(!c.text().includes(KEY));
  });

  test("the CLI (spawned) prints the table and exits 1 on drift", async () => {
    st.monitors.find((m) => m.friendly_name === "Replay Chess dev · Website")!.url = "https://example.org/api/health";
    const code = await new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(HERE, "uptimerobot.ts"), "--check"], {
        cwd: ROOT,
        env: { ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (b: Buffer) => (out += b.toString()));
      child.on("error", reject);
      child.on("close", (c) => resolve({ code: c, out }));
    });
    assert.equal(code.code, 1);
    assert.match(code.out, /Replay Chess dev · Website\s+drift\s+differs: url/);
  });
});
