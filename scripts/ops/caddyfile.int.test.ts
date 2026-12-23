/**
 * deploy/oci/Caddyfile against real Caddy with stub upstreams (phase-13 plan §12.1 "caddyfile.int.test.ts", §7.7,
 * interface check N11): which requests reach the socket, which reach the worker, which Caddy answers itself, and what
 * path and signature header the upstream sees.
 *
 * Caddy: the local `caddy` binary (CADDY_BIN, else `caddy` on PATH), else the `caddy:2-alpine` image if it is ALREADY
 * present locally (`--pull never`; nothing is downloaded). Neither: the suite is skipped and says so. CADDY_TEST_MODE
 * = binary | docker forces one. The stubs are node HTTP servers on port 0 (ephemeral); Caddy listens on a free
 * ephemeral port too, so the test never collides with a running stack.
 *
 * The file under test is used as written, with one substitution: its fixed socket upstream `websocket:3002` (a docker
 * DNS name) becomes the socket stub's address. The test asserts that this literal occurs exactly once, so a change of
 * the socket upstream is noticed here. The worker upstream is the file's own `{$WORKER_UPSTREAM}`.
 *
 * Deliberate non-change recorded here: the plan's case "an unknown path → 404" is answered by the SOCKET (the file's
 * final catch-all proxies to it, as before P13, and the socket's own router answers 404), not by Caddy; the stub
 * socket answers 404 to unknown paths like the real one, and the test asserts both that the status is 404 and that
 * the socket stub saw the request.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const CADDYFILE = path.resolve(__dirname, "../../deploy/oci/Caddyfile");
const SOCKET_UPSTREAM_LITERAL = "reverse_proxy websocket:3002";
const IMAGE = "caddy:2-alpine";
const PRIMARY = "ws-primary.test";
const ALT = "ws-alt.test";

// ── which Caddy ────────────────────────────────────────────────────────────────────────────────────────────────────

// Synchronous on purpose: the suite's `skip` must be known when it is declared (the root tests run as CommonJS).
function which(cmd: string): string | null {
  try {
    return execFileSync("sh", ["-c", `command -v ${cmd}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

function imagePresent(): boolean {
  try {
    execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

type Mode = { kind: "binary"; bin: string } | { kind: "docker" } | { kind: "none"; reason: string };

function pickMode(): Mode {
  const forced = process.env.CADDY_TEST_MODE;
  const bin = process.env.CADDY_BIN || which("caddy");
  if (forced !== "docker" && bin && existsSync(bin)) return { kind: "binary", bin };
  if (forced === "binary") return { kind: "none", reason: "CADDY_TEST_MODE=binary but no caddy binary was found" };
  if (which("docker") && imagePresent()) return { kind: "docker" };
  return { kind: "none", reason: `no caddy binary and no local ${IMAGE} image (nothing is pulled)` };
}

const mode = pickMode();
const skip = mode.kind === "none" ? mode.reason : false;

// ── stubs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Seen {
  method: string;
  path: string;
  sig: string | undefined;
  host: string | undefined;
  bytes: number;
}

interface Stub {
  name: string;
  port: number;
  seen: Seen[];
  server: Server;
}

/** The socket's routes (apps/web-socket): anything else is its own 404, like the real Express app. */
const SOCKET_PATHS = [/^\/socket\.io\//, /^\/health$/, /^\/ready$/, /^\/internal\/emit$/];

async function startStub(name: "socket" | "worker", host: string): Promise<Stub> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let bytes = 0;
    req.on("data", (c: Buffer) => (bytes += c.length));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://stub");
      seen.push({ method: req.method ?? "", path: url.pathname, sig: header(req, "x-rc-sig"), host: header(req, "host"), bytes });
      const known = name === "worker" || SOCKET_PATHS.some((r) => r.test(url.pathname));
      res.writeHead(known ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(known ? { stub: name, path: url.pathname } : { error: "not_found", stub: name }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { name, port: address.port, seen, server };
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v.join(",") : v;
}

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return address.port;
}

// ── Caddy ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface CaddyEnv {
  WORKER_UPSTREAM?: string;
  APP_ENV?: string;
  WS_ALT_HOST?: string;
}

interface RunningCaddy {
  port: number;
  stop(): Promise<void>;
}

const work = mkdtempSync(path.join(tmpdir(), "rc-p13-caddyfile-"));
let containerSeq = 0;

/** The Caddyfile with its socket upstream pointed at the socket stub. */
function caddyfileFor(socketUpstream: string): string {
  const text = readFileSync(CADDYFILE, "utf8");
  assert.equal(text.split(SOCKET_UPSTREAM_LITERAL).length - 1, 1, `exactly one "${SOCKET_UPSTREAM_LITERAL}" in the Caddyfile`);
  return text.replace(SOCKET_UPSTREAM_LITERAL, `reverse_proxy ${socketUpstream}`);
}

/** Environment for Caddy: undefined = the variable is absent (not even empty). */
function caddyEnvironment(port: number, env: CaddyEnv): Record<string, string> {
  const out: Record<string, string> = { WS_HOST: `http://${PRIMARY}:${port}` };
  out.WS_ALT_HOST = env.WS_ALT_HOST === undefined ? "" : `http://${env.WS_ALT_HOST}:${port}`;
  if (env.WORKER_UPSTREAM !== undefined) out.WORKER_UPSTREAM = env.WORKER_UPSTREAM;
  if (env.APP_ENV !== undefined) out.APP_ENV = env.APP_ENV;
  return out;
}

async function waitListening(port: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      await request(port, { path: "/__caddy_boot_probe__", host: PRIMARY });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function startCaddy(env: CaddyEnv, upstreams: { socket: Stub; worker: Stub }): Promise<RunningCaddy> {
  const port = await freePort();
  const dockerHost = "host.docker.internal";
  const hostOf = (s: Stub) => `${mode.kind === "docker" ? dockerHost : "127.0.0.1"}:${s.port}`;
  const resolved: CaddyEnv = { ...env };
  if (env.WORKER_UPSTREAM === "<worker stub>") resolved.WORKER_UPSTREAM = hostOf(upstreams.worker);
  const caddyEnv = caddyEnvironment(port, resolved);
  const file = path.join(work, `Caddyfile.${port}`);
  writeFileSync(file, caddyfileFor(hostOf(upstreams.socket)));

  if (mode.kind === "binary") {
    // Adapt with the environment (the placeholders are resolved here), switch the admin endpoint off so parallel
    // runs never fight over :2019, and keep Caddy's data and config under the temp dir.
    const home = path.join(work, `home-${port}`);
    const childEnv = { PATH: process.env.PATH ?? "", HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home, ...caddyEnv };
    const { stdout } = await run(mode.bin, ["adapt", "--config", file, "--adapter", "caddyfile"], { env: childEnv });
    const json = JSON.parse(stdout) as Record<string, unknown>;
    json.admin = { disabled: true };
    const jsonFile = `${file}.json`;
    writeFileSync(jsonFile, JSON.stringify(json));
    const child: ChildProcess = spawn(mode.bin, ["run", "--config", jsonFile], { env: childEnv, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (c: Buffer) => (stderr = (stderr + c.toString()).slice(-4000)));
    try {
      await waitListening(port);
    } catch (error) {
      child.kill("SIGKILL");
      throw new Error(`caddy did not start: ${(error as Error).message}\n${stderr}`);
    }
    return {
      port,
      stop: async () => {
        if (child.exitCode !== null) return;
        const exited = new Promise((r) => child.once("exit", r));
        child.kill("SIGTERM");
        await exited;
      },
    };
  }

  // docker: the stubs listen on 0.0.0.0 and Caddy reaches them through host.docker.internal.
  const name = `rc-p13-caddytest-${process.pid}-${++containerSeq}`;
  const args = ["run", "-d", "--rm", "--pull", "never", "--name", name, "-p", `127.0.0.1:${port}:${port}`];
  args.push("--add-host", `${dockerHost}:host-gateway`, "-v", `${file}:/etc/caddy/Caddyfile:ro`);
  for (const [k, v] of Object.entries(caddyEnv)) args.push("-e", `${k}=${v}`);
  args.push(IMAGE);
  await run("docker", args);
  try {
    await waitListening(port);
  } catch (error) {
    const logs = await run("docker", ["logs", name]).catch(() => ({ stdout: "", stderr: "" }));
    await run("docker", ["rm", "-f", name]).catch(() => undefined);
    throw new Error(`caddy container did not start: ${(error as Error).message}\n${logs.stderr}`);
  }
  return {
    port,
    stop: async () => {
      await run("docker", ["rm", "-f", name]).catch(() => undefined);
    },
  };
}

// ── requests ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface Res {
  status: number;
  body: string;
}

function request(
  port: number,
  opts: { path: string; host?: string; method?: string; signed?: boolean; body?: string | Buffer },
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `${opts.host ?? PRIMARY}:${port}` };
    if (opts.signed) headers["x-rc-sig"] = "v1=test-signature";
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const req = http.request({ host: "127.0.0.1", port, path: opts.path, method: opts.method ?? "GET", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("request timeout")));
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

// ── the suite ──────────────────────────────────────────────────────────────────────────────────────────────────────

const stubHost = mode.kind === "docker" ? "0.0.0.0" : "127.0.0.1";

describe(`deploy/oci/Caddyfile with real Caddy (${mode.kind})`, { skip }, () => {
  let socket: Stub;
  let worker: Stub;
  const caddies: RunningCaddy[] = [];

  before(async () => {
    socket = await startStub("socket", stubHost);
    worker = await startStub("worker", stubHost);
  });

  after(async () => {
    await Promise.all(caddies.map((c) => c.stop()));
    await Promise.all([socket, worker].map((s) => new Promise((r) => s?.server.close(r))));
    rmSync(work, { recursive: true, force: true });
  });

  /** One request; returns the response and what each stub saw for it. */
  async function hit(caddy: RunningCaddy, opts: Parameters<typeof request>[1]) {
    socket.seen.length = 0;
    worker.seen.length = 0;
    const res = await request(caddy.port, opts);
    return { ...res, socket: [...socket.seen], worker: [...worker.seen] };
  }

  async function caddyWith(env: CaddyEnv): Promise<RunningCaddy> {
    const c = await startCaddy(env, { socket, worker });
    caddies.push(c);
    return c;
  }

  describe("production socket box (WORKER_UPSTREAM = the worker VM, APP_ENV=production, alt host set)", () => {
    let caddy: RunningCaddy;
    before(async () => {
      caddy = await caddyWith({ WORKER_UPSTREAM: "<worker stub>", APP_ENV: "production", WS_ALT_HOST: ALT });
    });

    test("/internal/emit unsigned → 401 at Caddy, before the upstream", async () => {
      const r = await hit(caddy, { path: "/internal/emit", method: "POST", body: '{"v":1}' });
      assert.equal(r.status, 401);
      assert.deepEqual([r.socket.length, r.worker.length], [0, 0]);
    });

    test("/internal/emit signed → the socket, path and signature header unchanged", async () => {
      const r = await hit(caddy, { path: "/internal/emit", method: "POST", signed: true, body: '{"v":1}' });
      assert.equal(r.status, 200);
      assert.deepEqual(
        r.socket.map((s) => [s.method, s.path, s.sig]),
        [["POST", "/internal/emit", "v1=test-signature"]],
      );
      assert.equal(r.worker.length, 0);
    });

    for (const p of ["/internal/broadcast", "/internal/drain", "/internal/load"]) {
      test(`${p} → 404 even when signed (ops-only, docker network)`, async () => {
        const signed = await hit(caddy, { path: p, method: "POST", signed: true, body: '{"v":1}' });
        const unsigned = await hit(caddy, { path: p, method: "POST", body: '{"v":1}' });
        assert.deepEqual([signed.status, unsigned.status], [404, 404]);
        assert.deepEqual([signed.socket.length, signed.worker.length, unsigned.socket.length, unsigned.worker.length], [0, 0, 0, 0]);
      });
    }

    test("/worker/ready (unsigned) → the worker's /ready", async () => {
      const r = await hit(caddy, { path: "/worker/ready" });
      assert.equal(r.status, 200);
      assert.deepEqual(
        r.worker.map((s) => [s.method, s.path]),
        [["GET", "/ready"]],
      );
      assert.equal(r.socket.length, 0);
      assert.deepEqual(JSON.parse(r.body), { stub: "worker", path: "/ready" });
    });

    test("/internal/metrics signed → the worker sees /internal/metrics unchanged; unsigned → 401", async () => {
      const signed = await hit(caddy, { path: "/internal/metrics", signed: true });
      assert.equal(signed.status, 200);
      assert.deepEqual(
        signed.worker.map((s) => [s.path, s.sig]),
        [["/internal/metrics", "v1=test-signature"]],
      );
      assert.equal(signed.socket.length, 0);
      const unsigned = await hit(caddy, { path: "/internal/metrics" });
      assert.equal(unsigned.status, 401);
      assert.deepEqual([unsigned.socket.length, unsigned.worker.length], [0, 0]);
    });

    test("/engine/analyse unsigned → 401; signed → the worker", async () => {
      const unsigned = await hit(caddy, { path: "/engine/analyse", method: "POST", body: '{"v":1}' });
      assert.equal(unsigned.status, 401);
      assert.deepEqual([unsigned.socket.length, unsigned.worker.length], [0, 0]);
      const signed = await hit(caddy, { path: "/engine/analyse", method: "POST", signed: true, body: '{"v":1}' });
      assert.equal(signed.status, 200);
      assert.deepEqual(
        signed.worker.map((s) => s.path),
        ["/engine/analyse"],
      );
    });

    test("the signed kick and the provider lookup → the worker; the dev fault table → 404 outside dev", async () => {
      const kick = await hit(caddy, { path: "/internal/analysis/kick", method: "POST", signed: true, body: '{"v":1}' });
      assert.deepEqual([kick.status, kick.worker.map((s) => s.path)], [200, ["/internal/analysis/kick"]]);
      const lookup = await hit(caddy, { path: "/internal/provider/chesscom/lookup", method: "POST", signed: true, body: '{"v":1}' });
      assert.deepEqual([lookup.status, lookup.worker.map((s) => s.path)], [200, ["/internal/provider/chesscom/lookup"]]);
      const fault = await hit(caddy, { path: "/internal/dev/fault", method: "POST", signed: true, body: '{"v":1}' });
      assert.equal(fault.status, 404);
      assert.deepEqual([fault.socket.length, fault.worker.length], [0, 0]);
    });

    test("socket.io, /health and /ready → the socket", async () => {
      for (const p of ["/socket.io/?EIO=4&transport=polling", "/health", "/ready"]) {
        const r = await hit(caddy, { path: p });
        assert.equal(r.status, 200, p);
        assert.equal(r.socket.length, 1, p);
        assert.equal(r.worker.length, 0, p);
      }
    });

    test("an unknown path → the socket, which answers its own 404 (deliberate non-change, see header)", async () => {
      const r = await hit(caddy, { path: "/no/such/path" });
      assert.equal(r.status, 404);
      assert.deepEqual(
        r.socket.map((s) => s.path),
        ["/no/such/path"],
      );
      assert.equal(r.worker.length, 0);
    });

    test("no /worker/metrics alias (N11): it falls through to the socket like any unknown path", async () => {
      const r = await hit(caddy, { path: "/worker/metrics", signed: true });
      assert.equal(r.status, 404);
      assert.deepEqual([r.socket.map((s) => s.path), r.worker.length], [["/worker/metrics"], 0]);
    });

    test("a 65 KB internal body → 413 before the upstream; 64 KB minus a little passes", async () => {
      const big = Buffer.alloc(65 * 1024, 0x61);
      const r = await hit(caddy, { path: "/internal/emit", method: "POST", signed: true, body: big });
      assert.equal(r.status, 413);
      assert.equal(r.socket.length, 0);
      const ok = await hit(caddy, { path: "/internal/emit", method: "POST", signed: true, body: Buffer.alloc(60 * 1024, 0x61) });
      assert.equal(ok.status, 200);
      assert.equal(ok.socket[0]?.bytes, 60 * 1024);
    });

    test("worker and engine bodies over 4 KB → 413 before the upstream", async () => {
      const body = Buffer.alloc(5000, 0x61);
      for (const p of ["/internal/analysis/kick", "/engine/analyse"]) {
        const r = await hit(caddy, { path: p, method: "POST", signed: true, body });
        assert.equal(r.status, 413, p);
        assert.equal(r.worker.length, 0, p);
      }
    });

    test("the alt host (ws-next) is the same site", async () => {
      const io = await hit(caddy, { path: "/socket.io/?EIO=4&transport=polling", host: ALT });
      assert.deepEqual([io.status, io.socket.length], [200, 1]);
      const ready = await hit(caddy, { path: "/worker/ready", host: ALT });
      assert.deepEqual([ready.status, ready.worker.map((s) => s.path)], [200, ["/ready"]]);
      const unsigned = await hit(caddy, { path: "/internal/emit", host: ALT, method: "POST", body: "{}" });
      assert.equal(unsigned.status, 401);
    });
  });

  describe("dev box (WORKER_UPSTREAM = the co-located worker, APP_ENV=dev, no alt host)", () => {
    let caddy: RunningCaddy;
    before(async () => {
      caddy = await caddyWith({ WORKER_UPSTREAM: "<worker stub>", APP_ENV: "dev" });
    });

    test("the dev fault table → the worker (dev only)", async () => {
      const r = await hit(caddy, { path: "/internal/dev/fault", method: "POST", signed: true, body: '{"v":1}' });
      assert.deepEqual([r.status, r.worker.map((s) => s.path)], [200, ["/internal/dev/fault"]]);
      const unsigned = await hit(caddy, { path: "/internal/dev/fault", method: "POST", body: '{"v":1}' });
      assert.equal(unsigned.status, 401);
    });

    test("worker routes as on production; an empty WS_ALT_HOST adds no second name", async () => {
      const kick = await hit(caddy, { path: "/internal/analysis/kick", method: "POST", signed: true, body: "{}" });
      assert.deepEqual([kick.status, kick.worker.length], [200, 1]);
      const ready = await hit(caddy, { path: "/worker/ready" });
      assert.deepEqual([ready.status, ready.worker.map((s) => s.path)], [200, ["/ready"]]);
      const alt = await hit(caddy, { path: "/health", host: ALT });
      assert.equal(alt.socket.length + alt.worker.length, 0, "a host the site does not name reaches no upstream");
    });
  });

  for (const [label, env] of [
    ["WORKER_UPSTREAM absent", { APP_ENV: "production" }],
    ["WORKER_UPSTREAM empty (what compose passes when .env has no value)", { WORKER_UPSTREAM: "", APP_ENV: "dev" }],
  ] as const) {
    describe(`a box without a worker (${label})`, () => {
      let caddy: RunningCaddy;
      before(async () => {
        caddy = await caddyWith(env);
      });

      test("every worker route → 404 from Caddy, never a 502/503, the worker never reached", async () => {
        const cases: Parameters<typeof request>[1][] = [
          { path: "/internal/metrics", signed: true },
          { path: "/internal/analysis/kick", method: "POST", signed: true, body: "{}" },
          { path: "/internal/provider/chesscom/lookup", method: "POST", signed: true, body: "{}" },
          { path: "/internal/dev/fault", method: "POST", signed: true, body: "{}" },
          { path: "/engine/analyse", method: "POST", signed: true, body: "{}" },
          { path: "/worker/ready" },
        ];
        for (const c of cases) {
          const r = await hit(caddy, c);
          assert.equal(r.status, 404, `${c.path} → ${r.status}`);
          assert.deepEqual([r.socket.length, r.worker.length], [0, 0], c.path);
        }
      });

      test("the unsigned pre-check and the socket routes are unchanged", async () => {
        const unsigned = await hit(caddy, { path: "/internal/metrics" });
        assert.equal(unsigned.status, 401);
        const emit = await hit(caddy, { path: "/internal/emit", method: "POST", signed: true, body: "{}" });
        assert.deepEqual([emit.status, emit.socket.length], [200, 1]);
      });
    });
  }

  describe("caddy validate with the real dev and production values", () => {
    const cases: [string, Record<string, string>][] = [
      [
        "production",
        { WS_HOST: "ws-chess.playchess.tech", WS_ALT_HOST: "ws-next.playchess.tech", WORKER_UPSTREAM: "10.42.0.30:3003", APP_ENV: "production" },
      ],
      ["production after T+30 d (no alt host)", { WS_HOST: "ws-chess.playchess.tech", WORKER_UPSTREAM: "10.42.0.30:3003", APP_ENV: "production" }],
      ["dev", { WS_HOST: "ws-dev.80-225-200-210.sslip.io", WS_ALT_HOST: "", WORKER_UPSTREAM: "analysis-worker:3003", APP_ENV: "dev" }],
    ];
    for (const [label, env] of cases) {
      test(label, async () => {
        if (mode.kind === "binary") {
          const home = path.join(work, `validate-${label.replace(/\W+/g, "-")}`);
          const childEnv = { PATH: process.env.PATH ?? "", HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home, ...env };
          const { stdout } = await run(mode.bin, ["adapt", "--config", CADDYFILE, "--adapter", "caddyfile"], { env: childEnv });
          const json = JSON.parse(stdout) as { apps: { http: { servers: Record<string, { routes: { match?: { host?: string[] }[] }[] }> } } };
          const hosts = Object.values(json.apps.http.servers).flatMap((s) => s.routes.flatMap((r) => r.match?.flatMap((m) => m.host ?? []) ?? []));
          assert.deepEqual(hosts.sort(), [env.WS_HOST, env.WS_ALT_HOST].filter(Boolean).sort());
          assert.match(stdout, new RegExp(`"dial":"${env.WORKER_UPSTREAM.replace(/\./g, "\\.")}"`));
          await run(mode.bin, ["validate", "--config", CADDYFILE, "--adapter", "caddyfile"], { env: childEnv });
        } else {
          const args = ["run", "--rm", "--pull", "never", "-v", `${CADDYFILE}:/etc/caddy/Caddyfile:ro`];
          for (const [k, v] of Object.entries(env)) args.push("-e", `${k}=${v}`);
          await run("docker", [...args, IMAGE, "caddy", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]);
        }
      });
    }
  });
});

if (skip) console.log(`# caddyfile.int.test.ts skipped: ${skip}`);
