// scripts/system/notice.ts (phase-11 plan §7.5 "Ops path"; WP-F): argument rules, the validated notice, the resolved
// notice, the Edge Config write, the gh / ssh broadcast commands (the notice goes through stdin or a workflow input,
// never through a remote shell line), and a `--dry-run` that touches no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, test } from "node:test";
import { broadcastFor, buildNotice, edgeConfigWrite, ghCommand, parseArgs, resolvedNotice, sshCommand, type Options } from "./notice";

const NOW = Date.parse("2026-11-20T13:30:00Z");
const opts = (argv: string[]) => {
  const o = parseArgs(argv);
  if ("error" in o) throw new Error(o.error);
  return o as Options;
};

describe("notice CLI", () => {
  test("arguments: commands, target, via, set's required fields, restart's range", () => {
    assert.ok("error" in parseArgs([]));
    assert.ok("error" in parseArgs(["set", "--target", "staging"]));
    assert.ok("error" in parseArgs(["set", "--target", "dev", "--mode", "active"]), "message required");
    assert.ok("error" in parseArgs(["set", "--target", "dev", "--mode", "active", "--message", "x"]), "minutes or ends required");
    assert.ok("error" in parseArgs(["set", "--target", "dev", "--mode", "scheduled", "--message", "x", "--minutes", "30"]), "scheduled needs --starts");
    assert.ok("error" in parseArgs(["set", "--target", "dev", "--mode", "active", "--message", "x", "--minutes", "30", "--affects", "db"]));
    assert.ok("error" in parseArgs(["restart", "--target", "dev", "--in", "3"]));
    assert.ok("error" in parseArgs(["clear", "--target", "dev", "--via", "carrier-pigeon"]));
    const o = opts(["set", "--target", "dev", "--mode", "active", "--message", "Moving servers.", "--minutes", "30", "--affects", "online,coach,online"]);
    assert.deepEqual(o.affects, ["online", "coach"]);
    assert.equal(o.via, "gh");
  });

  test("the notice is validated with SystemNoticeV1; a default id from the day", () => {
    const n = buildNotice(opts(["set", "--target", "dev", "--mode", "active", "--message", "Moving servers.", "--minutes", "30"]), NOW);
    assert.ok(!("error" in n));
    assert.deepEqual(n, {
      v: 1,
      id: "2026-11-20-maintenance",
      mode: "active",
      startsAt: "2026-11-20T13:30:00.000Z",
      endsAt: "2026-11-20T14:00:00.000Z",
      message: "Moving servers.",
      affects: ["all"],
    });
    const bad = buildNotice(opts(["set", "--target", "dev", "--mode", "active", "--message", "x", "--ends", "2026-11-20T13:00:00Z"]), NOW);
    assert.match((bad as { error: string }).error, /endsAt/);
    const long = buildNotice(opts(["set", "--target", "dev", "--mode", "active", "--message", "x".repeat(201), "--minutes", "5"]), NOW);
    assert.match((long as { error: string }).error, /message/);
  });

  test("clear marks the notice resolved, ending now (never before it started)", () => {
    const n = buildNotice(opts(["set", "--target", "dev", "--mode", "scheduled", "--starts", "2026-11-20T14:00:00Z", "--minutes", "30", "--message", "x"]), NOW);
    assert.ok(!("error" in n));
    assert.equal(resolvedNotice(n, NOW).endsAt, "2026-11-20T14:00:00.000Z");
    assert.equal(resolvedNotice(n, Date.parse("2026-11-20T14:10:00Z")).endsAt, "2026-11-20T14:10:00.000Z");
    assert.equal(resolvedNotice(n, NOW).mode, "resolved");
  });

  test("Edge Config write, gh and ssh commands", () => {
    const n = buildNotice(opts(["set", "--target", "dev", "--mode", "active", "--message", "it’s \"quoted\"; $(rm -rf /)", "--minutes", "30"]), NOW);
    assert.ok(!("error" in n));
    const w = edgeConfigWrite("ecfg_abc", "team_1", n);
    assert.equal(w.url, "https://api.vercel.com/v1/edge-config/ecfg_abc/items?teamId=team_1");
    assert.deepEqual(JSON.parse(w.body), { items: [{ operation: "upsert", key: "notice", value: n }] });
    assert.deepEqual(JSON.parse(edgeConfigWrite("ecfg_abc", undefined, null).body), { items: [{ operation: "delete", key: "notice" }] });

    const o = opts(["set", "--target", "dev", "--mode", "active", "--message", "x", "--minutes", "30"]);
    const b = broadcastFor(o, n);
    assert.deepEqual(b.cliArgs, ["notice", "--stdin"]);
    assert.deepEqual(ghCommand(o, b), ["workflow", "run", "ops-broadcast.yml", "-f", "target=dev", "-f", "kind=notice", "-f", `notice=${JSON.stringify(n)}`]);
    const ssh = sshCommand("203.0.113.7", b, "/k");
    assert.deepEqual(ssh.slice(0, 5), ["-i", "/k", "-o", "BatchMode=yes", "deploy@203.0.113.7"]);
    assert.equal(ssh[5], "cd /opt/replay-chess && docker compose exec -T websocket node dist/cli/internal.js notice --stdin");
    assert.ok(!ssh[5]!.includes("rm -rf"), "the notice never reaches the remote shell line");

    const r = opts(["restart", "--target", "production", "--in", "45"]);
    assert.deepEqual(broadcastFor(r, null), { cliArgs: ["broadcast", "--in", "45"], stdin: null, kind: "restart" });
    assert.deepEqual(ghCommand(r, broadcastFor(r, null)).slice(-4), ["-f", "kind=restart", "-f", "in_seconds=45"]);
  });

  test("--dry-run prints the plan and calls nothing (no token, no host needed)", () => {
    const env = { ...process.env, VERCEL_API_TOKEN: "", EDGE_CONFIG_ID: "", OCI_DEV_HOST: "" };
    const out = execFileSync(process.execPath, ["--import", "tsx", "scripts/system/notice.ts", "set", "--target", "dev", "--mode", "active", "--minutes", "30", "--message", "Moving servers.", "--via", "ssh", "--dry-run"], { env, encoding: "utf8" });
    assert.match(out, /dry run: PATCH https:\/\/api\.vercel\.com\/v1\/edge-config\/<EDGE_CONFIG_ID>\/items/);
    assert.match(out, /dry run: ssh .* deploy@<OCI_DEV_HOST> 'cd \/opt\/replay-chess && docker compose exec -T websocket node dist\/cli\/internal\.js notice --stdin' < notice\.json/);
    const gh = execFileSync(process.execPath, ["--import", "tsx", "scripts/system/notice.ts", "restart", "--target", "dev", "--in", "30", "--dry-run"], { env, encoding: "utf8" });
    assert.match(gh, /dry run: gh workflow run ops-broadcast\.yml -f target=dev -f kind=restart -f in_seconds=30/);
  });
});
