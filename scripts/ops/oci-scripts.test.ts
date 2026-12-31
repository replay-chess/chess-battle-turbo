/**
 * The OCI ops scripts (phase-13 plan §7.7, §7.11) with a FAKE `oci` and a fake `ssh` first on PATH: the real CLI is
 * never reached (every call is logged by the fake, and the tests assert the exact calls). Also: setup-server.sh's
 * per-role firewall rules, the live-tournament guard of the production deploy, and both compose stacks rendering
 * with `docker compose config` (no pull, no up; skipped only when the docker binary is absent).
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { countFromLegacy, countFromP12, liveTournaments, main as liveMain } from "./oci-live-tournaments.mjs";
import { EXPECTED_QUOTA_STATEMENTS } from "./oci-free-tier";

const ROOT = path.resolve(__dirname, "../..");
const CREATE = path.join(ROOT, "scripts/ops/oci-create-worker.sh");
const QUOTAS = path.join(ROOT, "scripts/ops/oci-quotas.sh");
const SETUP = path.join(ROOT, "deploy/oci/setup-server.sh");

const FAKE_OCI = `#!/usr/bin/env bash
# Test double of the oci CLI: logs every call, answers from $FAKE_OCI_DIR.
d="$FAKE_OCI_DIR"
echo "$*" >> "$d/calls.log"
arg() { local want="$1"; shift; while [ $# -gt 0 ]; do if [ "$1" = "$want" ]; then echo "$2"; return; fi; shift; done; }
case "$1 $2 $3" in
  "compute instance list") cat "$d/instances.json" ;;
  "compute instance get") cat "$d/existing.json" ;;
  "compute instance list-vnics")
    case "$*" in *private-ip*) printf '%s\\n' "$(cat "$d/private-ip")" ;; *) printf '%s\\n' 203.0.113.30 ;; esac ;;
  "compute instance launch")
    n=$(( $(cat "$d/launch-count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$d/launch-count"
    if [ -f "$d/launch-error" ]; then cat "$d/launch-error" >&2; exit 1; fi
    if [ "$n" -le "$(cat "$d/capacity-failures" 2>/dev/null || echo 0)" ]; then
      echo 'ServiceError: {"code": "InternalError", "message": "Out of host capacity.", "status": 500}' >&2; exit 1
    fi
    echo '{"data":{"id":"ocid1.instance.oc1.ap-mumbai-1.newworker","lifecycle-state":"RUNNING"}}' ;;
  "bv boot-volume list") cat "$d/boot.json" ;;
  "bv volume list") cat "$d/block.json" ;;
  "limits quota list") cat "$d/quota-list.json" ;;
  "limits quota get") cat "$d/quota-$(arg --quota-id "$@").json" ;;
  "limits quota create")
    cp "$(arg --statements "$@" | sed 's|^file://||')" "$d/created-statements.json"
    echo '{"data":[{"id":"q-new","name":"replay-chess-free-tier"}]}' > "$d/quota-list.json"
    printf '{"data":{"id":"q-new","statements":%s}}' "$(cat "$d/created-statements.json")" > "$d/quota-q-new.json"
    echo '{"data":{"id":"q-new"}}' ;;
  *) echo "fake oci: unexpected call: $*" >&2; exit 9 ;;
esac
`;

const FAKE_SSH = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_OCI_DIR/ssh.log"
exit 0
`;

function instance(name: string, ocpus: number, memoryGb: number, state = "RUNNING") {
  return {
    id: `ocid1.instance.oc1.ap-mumbai-1.${name}`,
    "display-name": name,
    shape: "VM.Standard.A1.Flex",
    "shape-config": { ocpus, "memory-in-gbs": memoryGb },
    "lifecycle-state": state,
  };
}
const boot = (name: string, size: number) => ({ id: `ocid1.bootvolume.${name}`, "display-name": name, "size-in-gbs": size, "lifecycle-state": "AVAILABLE" });
const TODAY = [instance("replay-chess", 1, 6), instance("replay-chess-dev", 1, 6)];
const TODAY_BOOT = [boot("replay-chess", 50), boot("replay-chess-dev", 50)];

const base = mkdtempSync(path.join(tmpdir(), "rc-p13-oci-scripts-"));
const bin = path.join(base, "bin");
mkdirSync(bin);
writeFileSync(path.join(bin, "oci"), FAKE_OCI);
writeFileSync(path.join(bin, "ssh"), FAKE_SSH);
chmodSync(path.join(bin, "oci"), 0o755);
chmodSync(path.join(bin, "ssh"), 0o755);
after(() => rmSync(base, { recursive: true, force: true }));

let dir = "";
let seq = 0;

function fixtures(opts: { instances?: object[]; boot?: object[]; block?: object[] } = {}) {
  dir = path.join(base, `case-${++seq}`);
  mkdirSync(dir);
  const write = (name: string, v: unknown) => writeFileSync(path.join(dir, name), typeof v === "string" ? v : JSON.stringify(v));
  write("instances.json", { data: opts.instances ?? TODAY });
  write("boot.json", { data: opts.boot ?? TODAY_BOOT });
  write("block.json", { data: opts.block ?? [] });
  write("private-ip", "10.42.0.30");
  write("ssh.pub", "ssh-ed25519 AAAAtest deploy");
  return write;
}

function sh(script: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: dir,
      FAKE_OCI_DIR: dir,
      TENANCY: "ocid1.tenancy.oc1..test",
      A1_EGRESS_SUBNET: "ocid1.subnet.oc1.test",
      UBUNTU_2404_ARM_IMAGE: "ocid1.image.oc1.test",
      SSH_PUBLIC_KEY_FILE: path.join(dir, "ssh.pub"),
      OCI_RETRY_INTERVAL_S: "0",
      ...env,
    },
    timeout: 60_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const calls = () => (existsSync(path.join(dir, "calls.log")) ? readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n") : []);
const verbs = () => calls().map((c) => c.split(" ").slice(0, 3).join(" "));
const sshCalls = () => (existsSync(path.join(dir, "ssh.log")) ? readFileSync(path.join(dir, "ssh.log"), "utf8") : "");

describe("oci-create-worker.sh", () => {
  beforeEach(() => fixtures());

  test("dry run (default): prints the plan, calls neither oci nor ssh", () => {
    const r = sh(CREATE, []);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /DRY RUN: nothing is called/);
    assert.match(r.out, /--shape VM\.Standard\.A1\.Flex --shape-config \{"ocpus":2,"memoryInGBs":12\} --display-name replay-chess-worker/);
    assert.match(r.out, /--private-ip 10\.42\.0\.30 --boot-volume-size-in-gbs 50/);
    assert.deepEqual(calls(), []);
    assert.equal(sshCalls(), "");
  });

  test("dry run needs no environment and still calls nothing", () => {
    const r = sh(CREATE, ["--existing", "ocid1.instance.oc1.old"], { TENANCY: "", A1_EGRESS_SUBNET: "", UBUNTU_2404_ARM_IMAGE: "" });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /re-point the existing instance ocid1\.instance\.oc1\.old/);
    assert.deepEqual(calls(), []);
  });

  test("--live: read-only listings and the arithmetic, never a launch", () => {
    const r = sh(CREATE, ["--live"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /after: 4\/4 OCPU, 24\/24 GB memory, 150\/200 GB storage/);
    assert.deepEqual(verbs(), ["compute instance list", "bv boot-volume list", "bv volume list"]);
    assert.equal(sshCalls(), "");
  });

  test("--apply refuses when the launch would leave the free allowance (OCPU)", () => {
    fixtures({ instances: [...TODAY, instance("other", 1, 6)] });
    const r = sh(CREATE, ["--apply"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /REFUSED: A1 OCPUs after the change: 5 > 4/);
    assert.ok(!verbs().includes("compute instance launch"));
  });

  test("--apply refuses when boot + block volumes would pass 200 GB", () => {
    fixtures({ block: [{ id: "v", "display-name": "data", "size-in-gbs": 60, "lifecycle-state": "AVAILABLE" }] });
    const r = sh(CREATE, ["--apply"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /block storage .* 210 GB > 200 GB/);
    assert.ok(!verbs().includes("compute instance launch"));
  });

  test("--apply refuses a second VM when one named replay-chess-worker already lives", () => {
    fixtures({ instances: [instance("replay-chess", 1, 6), instance("replay-chess-worker", 2, 12, "STOPPED")] });
    const r = sh(CREATE, ["--apply"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /already exists \(ocid1\.instance\.oc1\.ap-mumbai-1\.replay-chess-worker\); use --existing/);
    assert.ok(!verbs().includes("compute instance launch"));
  });

  test("--apply launches once when the arithmetic passes, with the plan's exact flags", () => {
    const r = sh(CREATE, ["--apply"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /created replay-chess-worker: ocid1\.instance\.oc1\.ap-mumbai-1\.newworker/);
    const launch = calls().filter((c) => c.startsWith("compute instance launch"));
    assert.equal(launch.length, 1);
    for (const flag of [
      "--compartment-id ocid1.tenancy.oc1..test",
      "--availability-domain tbEj:AP-MUMBAI-1-AD-1",
      '--shape-config {"ocpus":2,"memoryInGBs":12}',
      "--private-ip 10.42.0.30",
      "--boot-volume-size-in-gbs 50",
      "--assign-public-ip true",
      "--wait-for-state RUNNING",
    ]) {
      assert.ok(launch[0].includes(flag), `${flag} in ${launch[0]}`);
    }
    assert.match(r.out, /sudo ROLE=worker bash -s' < deploy\/oci\/setup-server\.sh/);
    assert.equal(sshCalls(), "", "the script prints the ssh step, never runs it");
  });

  test("out of host capacity: retries (re-checking before each attempt) until a launch succeeds", () => {
    writeFileSync(path.join(dir, "capacity-failures"), "2");
    const r = sh(CREATE, ["--apply"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(calls().filter((c) => c.startsWith("compute instance launch")).length, 3);
    assert.equal((r.out.match(/out of host capacity; retrying/g) ?? []).length, 2);
    // three capacity checks: before the first attempt and before each retry
    assert.equal(calls().filter((c) => c.startsWith("compute instance list ")).length, 3);
  });

  test("out of host capacity past OCI_RETRY_MAX_S: gives up with exit 1", () => {
    writeFileSync(path.join(dir, "capacity-failures"), "99");
    const r = sh(CREATE, ["--apply"], { OCI_RETRY_MAX_S: "0" });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /still out of host capacity/);
    assert.equal(calls().filter((c) => c.startsWith("compute instance launch")).length, 1);
  });

  test("any other launch error stops at once", () => {
    writeFileSync(path.join(dir, "launch-error"), 'ServiceError: {"code": "NotAuthorizedOrNotFound", "status": 404}');
    const r = sh(CREATE, ["--apply"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /launch failed \(not a capacity error\)/);
    assert.equal(calls().filter((c) => c.startsWith("compute instance launch")).length, 1);
  });

  test("--existing --apply: checks the VM and the pool, never launches", () => {
    const write = fixtures({ instances: [...TODAY, instance("replay-chess-worker", 2, 12)], boot: [...TODAY_BOOT, boot("w", 50)] });
    write("existing.json", { data: instance("replay-chess-worker", 2, 12) });
    const r = sh(CREATE, ["--existing", "ocid1.instance.oc1.ap-mumbai-1.replay-chess-worker", "--apply"]);
    assert.equal(r.code, 0, r.out);
    assert.ok(!verbs().includes("compute instance launch"));
    assert.ok(verbs().includes("compute instance get"));
    assert.match(r.out, /Re-pointing .*nothing to create/);
  });

  test("--existing with another size is refused (no resize)", () => {
    const write = fixtures();
    write("existing.json", { data: instance("dev-worker", 1, 6) });
    const r = sh(CREATE, ["--existing", "ocid1.instance.oc1.ap-mumbai-1.dev-worker", "--apply"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /no script here resizes/);
    assert.ok(!verbs().includes("compute instance launch"));
  });

  test("usage errors exit 2 without calling anything", () => {
    assert.equal(sh(CREATE, ["--bogus"]).code, 2);
    assert.equal(sh(CREATE, ["--existing"]).code, 2);
    assert.equal(sh(CREATE, ["--live"], { TENANCY: "" }).code, 2);
    assert.deepEqual(calls(), []);
  });
});

describe("oci-quotas.sh", () => {
  beforeEach(() => fixtures());
  const policy = (write: ReturnType<typeof fixtures>, id: string, name: string, statements: readonly string[]) => {
    write(`quota-${id}.json`, { data: { id, name, statements } });
  };

  test("--check (default) is offline: prints the statements, calls nothing", () => {
    const r = sh(QUOTAS, []);
    assert.equal(r.code, 0, r.out);
    for (const s of EXPECTED_QUOTA_STATEMENTS) assert.ok(r.out.includes(s), s);
    assert.deepEqual(calls(), []);
    assert.equal(sh(QUOTAS, ["--check"]).code, 0);
    assert.deepEqual(calls(), []);
  });

  test("--check --live with the expected policy: 0, read-only calls only", () => {
    const write = fixtures();
    write("quota-list.json", { data: [{ id: "q1", name: "replay-chess-free-tier" }] });
    policy(write, "q1", "replay-chess-free-tier", EXPECTED_QUOTA_STATEMENTS);
    const r = sh(QUOTAS, ["--check", "--live"]);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(verbs(), ["limits quota list", "limits quota get"]);
  });

  test("--check --live without the A1 statements: 1, names what is missing, creates nothing", () => {
    const write = fixtures();
    write("quota-list.json", { data: [{ id: "q1", name: "something-else" }] });
    policy(write, "q1", "something-else", ["zero database quotas in tenancy"]);
    const r = sh(QUOTAS, ["--live"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /missing: set compute-core quota standard-a1-core-count to 4 in tenancy/);
    assert.ok(!verbs().includes("limits quota create"));
  });

  test("--apply when the quotas are missing and no policy has the name: creates it, then the re-check passes", () => {
    const write = fixtures();
    write("quota-list.json", { data: [] });
    const r = sh(QUOTAS, ["--apply"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(verbs().filter((v) => v === "limits quota create").length, 1);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "created-statements.json"), "utf8")), [...EXPECTED_QUOTA_STATEMENTS]);
    assert.ok(calls().some((c) => c.includes("--name replay-chess-free-tier")));
  });

  test("--apply never edits an existing policy of that name: refuses", () => {
    const write = fixtures();
    write("quota-list.json", { data: [{ id: "q1", name: "replay-chess-free-tier" }] });
    policy(write, "q1", "replay-chess-free-tier", EXPECTED_QUOTA_STATEMENTS.slice(0, 2));
    const r = sh(QUOTAS, ["--apply"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /REFUSED: a policy named replay-chess-free-tier exists/);
    assert.ok(!verbs().includes("limits quota create"));
  });

  test("--apply with quotas already right does nothing", () => {
    const write = fixtures();
    write("quota-list.json", { data: [{ id: "q1", name: "p" }] });
    policy(write, "q1", "p", EXPECTED_QUOTA_STATEMENTS);
    assert.equal(sh(QUOTAS, ["--apply"]).code, 0);
    assert.ok(!verbs().includes("limits quota create"));
  });
});

describe("setup-server.sh --print-rules (per role, no root, changes nothing)", () => {
  const rules = (env: Record<string, string>) => {
    const r = spawnSync("bash", [SETUP, "--print-rules"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } });
    return { code: r.status, lines: r.stdout.trim().split("\n").filter((l) => !l.startsWith("#")), out: r.stdout + r.stderr };
  };

  test("socket: 80/443 (tcp, udp 443), 3002 from the VCN only, and the DOCKER-USER guard for the published 3002", () => {
    const r = rules({ ROLE: "socket" });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.lines, [
      "iptables -I INPUT 1 -p tcp -m multiport --dports 80,443 -j ACCEPT",
      "iptables -I INPUT 1 -p udp --dport 443 -j ACCEPT",
      "iptables -I INPUT 1 -p tcp -s 10.42.0.0/24 --dport 3002 -j ACCEPT",
      "iptables -I DOCKER-USER 1 -i <external interface> -p tcp --dport 3002 ! -s 10.42.0.0/24 -j DROP",
    ]);
  });

  test("socket is the default role (today's invocation keeps working)", () => {
    assert.deepEqual(rules({}).lines, rules({ ROLE: "socket" }).lines);
  });

  test("worker: no 80/443, 3003 from the VCN only", () => {
    const r = rules({ ROLE: "worker" });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.lines, ["iptables -I INPUT 1 -p tcp -s 10.42.0.0/24 --dport 3003 -j ACCEPT"]);
  });

  test("VCN_CIDR overrides the subnet; an unknown role is refused", () => {
    assert.deepEqual(rules({ ROLE: "worker", VCN_CIDR: "10.0.1.0/24" }).lines, ["iptables -I INPUT 1 -p tcp -s 10.0.1.0/24 --dport 3003 -j ACCEPT"]);
    const bad = rules({ ROLE: "web" });
    assert.equal(bad.code, 2);
    assert.match(bad.out, /ROLE must be socket or worker/);
  });
});

describe("oci-live-tournaments.mjs (the production deploy's force guard)", () => {
  let server: http.Server;
  let origin = "";
  let routes: Record<string, [number, unknown]> = {};
  before(async () => {
    server = http.createServer((req, res) => {
      const hit = routes[req.url ?? ""];
      res.writeHead(hit ? hit[0] : 404, { "content-type": "application/json" });
      res.end(hit ? (typeof hit[1] === "string" ? hit[1] : JSON.stringify(hit[1])) : "{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const a = server.address();
    assert.ok(a && typeof a === "object");
    origin = `http://127.0.0.1:${a.port}`;
  });
  after(() => new Promise((r) => server.close(r)));

  const P12 = "/api/tournaments?tab=live";
  const LEGACY = "/api/tournament?status=ACTIVE&count=true";

  test("Early variant (no P12 route): the legacy count decides", async () => {
    routes = { [LEGACY]: [200, { success: true, data: { count: 0 } }] };
    assert.deepEqual(await liveTournaments(origin), { state: "none", count: 0, source: LEGACY, detail: "0 live" });
    routes = { [LEGACY]: [200, { success: true, data: { count: 2 } }] };
    assert.equal((await liveTournaments(origin)).state, "live");
  });

  test("Full variant: P12's live list decides (items or tournaments)", async () => {
    routes = { [P12]: [200, { data: { items: [{ slug: "a" }] } }] };
    assert.deepEqual(await liveTournaments(origin), { state: "live", count: 1, source: P12, detail: "1 live" });
    routes = { [P12]: [200, { data: { tournaments: [] } }] };
    assert.equal((await liveTournaments(origin)).state, "none");
  });

  test("anything unreadable is unknown (the deploy then fails closed)", async () => {
    for (const r of [
      { [P12]: [200, { data: { rows: [] } }] },
      { [P12]: [500, {}] },
      { [LEGACY]: [410, { error: { code: "gone" } }] },
      { [LEGACY]: [200, "not json"] },
      {},
    ] as Record<string, [number, unknown]>[]) {
      routes = r;
      assert.equal((await liveTournaments(origin)).state, "unknown", JSON.stringify(r));
    }
    assert.equal((await liveTournaments("http://127.0.0.1:1")).state, "unknown");
  });

  test("CLI exit codes: 0 none, 3 live, 4 unknown, 2 usage", async () => {
    const quiet = () => {};
    routes = { [LEGACY]: [200, { data: { count: 0 } }] };
    assert.equal(await liveMain([origin], quiet), 0);
    routes = { [LEGACY]: [200, { data: { count: 1 } }] };
    assert.equal(await liveMain([origin], quiet), 3);
    routes = {};
    assert.equal(await liveMain([origin], quiet), 4);
    assert.equal(await liveMain([], quiet), 2);
    assert.equal(await liveMain(["www.playchess.tech"], quiet), 2);
  });

  test("shape readers", () => {
    assert.equal(countFromP12({ data: { items: [1, 2] } }), 2);
    // P12's TOU-1 page 1 carries counts: the total of live public arenas wins over the page's length.
    assert.equal(countFromP12({ data: { counts: { live: 31, upcoming: 2, finished: 9 }, items: [1, 2] } }), 31);
    assert.equal(countFromP12({ data: { counts: { live: 0, upcoming: 1, finished: 0 }, items: [] } }), 0);
    assert.equal(countFromP12({ items: [] }), null);
    assert.equal(countFromLegacy({ data: { count: 3 } }), 3);
    assert.equal(countFromLegacy({ data: { count: -1 } }), null);
  });
});

const hasDocker = (() => {
  try {
    execFileSync("sh", ["-c", "command -v docker"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("both compose stacks render (docker compose config: no pull, no up)", { skip: hasDocker ? false : "no docker binary" }, () => {
  const renderIn = (name: string, compose: string, files: Record<string, string>, extra: string[] = []) => {
    const b = path.join(base, `bundle-${name}`);
    mkdirSync(b, { recursive: true });
    cpSync(compose, path.join(b, "docker-compose.yml"));
    for (const [f, text] of Object.entries(files)) writeFileSync(path.join(b, f), text);
    const r = spawnSync("docker", ["compose", "-f", path.join(b, "docker-compose.yml"), ...extra, "config", "--format", "json"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? "" },
    });
    return { code: r.status, json: r.status === 0 ? (JSON.parse(r.stdout) as { services: Record<string, Record<string, unknown>> }) : null, err: r.stderr };
  };
  const socketCompose = path.join(ROOT, "deploy/oci/docker-compose.yml");
  const workerCompose = path.join(ROOT, "deploy/oci/worker/docker-compose.yml");
  type Port = { host_ip?: string; published?: string; target?: number };
  const envOf = (svc: Record<string, unknown>) => svc.environment as Record<string, string>;

  test("production socket box: 3002 on the private IP, Caddy gets the worker VM upstream and the alt host, no worker service", () => {
    const r = renderIn("socket-prod", socketCompose, {
      ".env": [
        "APP_ENV=production",
        "WS_PRIVATE_BIND=10.42.0.20",
        "WS_ALT_HOST=ws-next.playchess.tech",
        "WS_IMAGE=ghcr.io/example/replay-chess-websocket:abc",
        "WS_HOST=ws-chess.playchess.tech",
        "WORKER_UPSTREAM=10.42.0.30:3003",
        "CADDYFILE_SHA=prodsha",
      ].join("\n"),
      ".env.worker": "",
    });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.json);
    assert.deepEqual(Object.keys(r.json.services).sort(), ["caddy", "websocket"]);
    const ports = r.json.services.websocket.ports as Port[];
    assert.deepEqual(ports.map((p) => [p.host_ip, p.published, p.target]), [["10.42.0.20", "3002", 3002]]);
    const caddy = envOf(r.json.services.caddy);
    assert.equal(caddy.WORKER_UPSTREAM, "10.42.0.30:3003");
    assert.equal(caddy.WS_ALT_HOST, "ws-next.playchess.tech");
    assert.equal(caddy.WS_HOST, "ws-chess.playchess.tech");
    assert.equal("COMPOSE_PROFILES" in caddy, false);
    // A changed Caddyfile changes this label, so `up -d` recreates Caddy (a single-file bind mount never reloads).
    assert.equal((r.json.services.caddy.labels as Record<string, string>)["chess.replay.caddyfile-sha"], "prodsha");
  });

  test("dev box (profile worker): 3002 on loopback, Caddy → analysis-worker:3003, the worker in its idle slice", () => {
    const r = renderIn(
      "socket-dev",
      socketCompose,
      {
        ".env": [
          "APP_ENV=dev",
          "WS_IMAGE=ghcr.io/example/replay-chess-websocket:abc",
          "WS_HOST=ws-dev.80-225-200-210.sslip.io",
          "COMPOSE_PROFILES=worker",
          "WORKER_IMAGE=ghcr.io/example/replay-chess-analysis-worker:abc",
          "WORKER_UPSTREAM=analysis-worker:3003",
          "CADDYFILE_SHA=devsha",
        ].join("\n"),
        ".env.worker": "APP_ENV=dev",
      },
      ["--profile", "worker"],
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(r.json);
    assert.deepEqual(Object.keys(r.json.services).sort(), ["analysis-worker", "caddy", "websocket"]);
    assert.deepEqual((r.json.services.websocket.ports as Port[]).map((p) => p.host_ip), ["127.0.0.1"]);
    assert.equal(envOf(r.json.services.caddy).WORKER_UPSTREAM, "analysis-worker:3003");
    assert.equal(envOf(r.json.services.caddy).WS_ALT_HOST, "");
    assert.equal((r.json.services.caddy.labels as Record<string, string>)["chess.replay.caddyfile-sha"], "devsha");
    assert.equal(r.json.services["analysis-worker"].cgroup_parent, "worker-idle.slice");
  });

  test("worker VM: host network, 1.9 CPUs, 8 GB, prod-worker, both volumes; refuses to render without WORKER_IMAGE", () => {
    const r = renderIn("worker-prod", workerCompose, {
      ".env": "WORKER_IMAGE=ghcr.io/example/replay-chess-analysis-worker:abc",
      ".env.worker": "APP_ENV=production",
    });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.json);
    const w = r.json.services["analysis-worker"];
    assert.equal(w.network_mode, "host");
    assert.equal(w.cpus, 1.9);
    assert.equal(w.mem_limit, String(8 * 1024 ** 3));
    assert.equal(w.init, true);
    assert.equal(w.stop_grace_period, "30s");
    assert.equal("cgroup_parent" in w, false);
    assert.equal("ports" in w, false);
    const env = envOf(w);
    assert.equal(env.WORKER_ID, "prod-worker");
    assert.equal(env.PORT, "3003");
    assert.equal(env.LAG_PAUSE_MS, "10000");
    assert.equal(env.APP_ENV, "production");
    assert.equal("ENGINE_THREADS" in env || "ENGINE_HASH_MB" in env || "ENGINE_POOL" in env, false);
    assert.deepEqual(
      (w.volumes as { target: string }[]).map((v) => v.target).sort(),
      ["/data/evalcache", "/tmp"],
    );
    const missing = renderIn("worker-noimage", workerCompose, { ".env": "", ".env.worker": "APP_ENV=production" });
    assert.notEqual(missing.code, 0);
    assert.match(missing.err, /WORKER_IMAGE is written by deploy-oci\.yml/);
  });
});
