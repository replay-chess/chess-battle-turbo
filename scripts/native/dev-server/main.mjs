import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { loadEnv, NEXT_PORT, PORT, ROOT, WEB_DIR } from "./env.mjs";

const USAGE = `dev-server.sh: the native apps' local backend on http://localhost:${PORT}

  start      start it (does nothing when it already runs)
  stop       stop it
  restart    stop and start
  status     is it up, which commit, how much memory; exit code 1 when it is not healthy
  rebuild    build this worktree again and switch to the new build (the old one serves until then)
  logs [n]   the last n lines (default 60) of the server log; "logs build" for the build log`;

const STATE = path.join(homedir(), ".config/replay-chess/build/native/dev-server");
const FARM = path.join(homedir(), ".config/replay-chess/build/native/bin/farm");
const PID = path.join(STATE, "server.pid");
const CURRENT = path.join(STATE, "current.json"); // { distDir, commit, dirty, builtAt }
const LOG = path.join(STATE, "server.log");
const BUILD_LOG = path.join(STATE, "build.log");
const SELF = path.join(import.meta.dirname, "main.mjs");
const DISTS = [".next-native-a", ".next-native-b"];
mkdirSync(STATE, { recursive: true, mode: 0o700 });

const say = (line) => void process.stdout.write(`${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
const commandOf = (pid) => spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();

/** The running supervisor's pid, or null. A pid file left by a crash (or a reused pid) does not count. */
function runningPid() {
  const pid = existsSync(PID) ? Number(readFileSync(PID, "utf8")) : 0;
  return pid > 1 && commandOf(pid).includes("dev-server/main.mjs serve") ? pid : null;
}

/** One start, stop or build at a time, also between agents. The lock names its holder, so a dead one is not honoured. */
function lock(name) {
  const file = path.join(STATE, `${name}.lock`);
  for (;;) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const holder = Number(readFileSync(file, "utf8"));
      if (holder && commandOf(holder).includes("dev-server/main.mjs")) throw new Error(`another "${name}" is running (pid ${holder}); wait for it`);
      rmSync(file, { force: true });
    }
  }
  const release = () => rmSync(file, { force: true });
  process.once("exit", release);
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => process.exit(130));
  return release;
}

async function health(timeout = 5_000) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(timeout) });
    return r.ok && (await r.json()).data?.ok === true;
  } catch {
    return false;
  }
}

async function start() {
  const release = lock("start");
  const pid = runningPid();
  if (pid) {
    say(`already running: pid ${pid}, http://localhost:${PORT}`);
    return 0;
  }
  const build = readJson(CURRENT);
  if (!build || !existsSync(path.join(WEB_DIR, build.distDir, "BUILD_ID"))) {
    say("there is no build yet: run dev-server.sh rebuild");
    return 1;
  }
  for (const port of [PORT, NEXT_PORT]) {
    const holder = spawnSync("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout.trim();
    if (holder) throw new Error(`port ${port} is taken by pid ${holder.replace(/\s+/g, ", ")}: ${commandOf(holder.split("\n")[0]).slice(0, 120)}`);
  }
  if (existsSync(LOG) && statSync(LOG).size > 20e6) renameSync(LOG, `${LOG}.1`);
  const out = openSync(LOG, "a");
  const child = spawn(process.execPath, [SELF, "serve"], { cwd: ROOT, detached: true, stdio: ["ignore", out, out] });
  child.unref();
  writeFileSync(PID, String(child.pid));
  release();
  for (let i = 0; i < 90; i++) {
    await sleep(1_000);
    if (!runningPid()) break;
    if (await health()) {
      say(`up: http://localhost:${PORT} (Android emulator: http://10.0.2.2:${PORT}), pid ${child.pid}, commit ${build.commit}${build.dirty ? " + uncommitted changes" : ""}`);
      return 0;
    }
  }
  say(`it did not come up; see ${LOG}`);
  return 1;
}

async function stop() {
  const pid = runningPid();
  if (!pid) {
    rmSync(PID, { force: true });
    say("not running");
    return 0;
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 40 && runningPid(); i++) await sleep(250);
  if (runningPid()) process.kill(-pid, "SIGKILL");
  rmSync(PID, { force: true });
  say("stopped");
  return 0;
}

async function status() {
  const pid = runningPid();
  const build = readJson(CURRENT);
  const ok = pid ? await health() : false;
  say(`server   ${pid ? `pid ${pid}` : "not running"}, ${ok ? "healthy" : "NOT healthy"}`);
  say(`url      http://localhost:${PORT}  (Android emulator: http://10.0.2.2:${PORT})`);
  if (build) say(`build    ${build.commit}${build.dirty ? " + uncommitted changes" : ""}, ${build.builtAt}, ${build.distDir}`);
  if (pid) {
    const rss = spawnSync("ps", ["-Ao", "pgid=,rss="], { encoding: "utf8" }).stdout.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter(([g]) => g === pid);
    say(`memory   ${Math.round(rss.reduce((s, [, kb]) => s + kb, 0) / 1024)} MB`);
  }
  say(`logs     ${LOG}`);
  return ok ? 0 : 1;
}

async function rebuild() {
  lock("rebuild");
  const git = (...a) => spawnSync("git", ["-C", ROOT, ...a], { encoding: "utf8" }).stdout.trim();
  const old = readJson(CURRENT)?.distDir;
  const distDir = DISTS.find((d) => d !== old);
  const next = {
    distDir,
    commit: git("rev-parse", "--short", "HEAD"),
    dirty: git("status", "--porcelain", "--", "apps/web", "packages").length > 0,
    builtAt: new Date().toLocaleString("sv-SE"),
  };
  say(`building ${next.commit} in ${distDir} (waits for a heavy slot; log: ${BUILD_LOG})`);
  const log = openSync(BUILD_LOG, "w");
  const code = await new Promise((resolve) => {
    spawn(FARM, ["run", "heavy", "--", process.execPath, SELF, "build", distDir], { cwd: ROOT, stdio: ["ignore", log, log] }).on("exit", (c) => resolve(c ?? 1));
  });
  if (code !== 0 || !existsSync(path.join(WEB_DIR, distDir, "BUILD_ID"))) {
    say(`the build failed (exit ${code}); the old build keeps serving. Last lines:\n${tail(BUILD_LOG, 30)}`);
    return 1;
  }
  await stop();
  writeFileSync(CURRENT, JSON.stringify(next));
  const started = await start();
  if (started === 0 && old) rmSync(path.join(WEB_DIR, old), { recursive: true, force: true });
  return started;
}

/** Runs inside the farm's heavy slot. */
function build(distDir) {
  if (!DISTS.includes(distDir)) throw new Error("unknown build folder");
  rmSync(path.join(WEB_DIR, distDir), { recursive: true, force: true });
  const env = {
    ...loadEnv(distDir),
    // As Vercel builds it: no lint, no type check, less memory (next.config.js). Only for the build, not for the server.
    VERCEL: "1",
    NEXT_WEBPACK_CACHE: "off",
    NODE_OPTIONS: "--max-old-space-size=6144",
  };
  const run = (args) => {
    const r = spawnSync(process.execPath, args, { cwd: WEB_DIR, env, stdio: "inherit" });
    if (r.status !== 0) process.exit(r.status ?? 1);
  };
  const generated = path.join(ROOT, "packages/db/generated/prisma/schema.prisma");
  if (!existsSync(generated)) throw new Error("the Prisma client is missing: run pnpm --filter @repo/db generate");
  run(["scripts/build-engine-assets.mjs"]);
  run(["node_modules/next/dist/bin/next", "build"]);
  return 0;
}

/** The detached supervisor: `next start` as a child, the front in this process. */
async function serve() {
  const { startFront } = await import("./front.mjs");
  const log = (line) => process.stdout.write(`${new Date().toISOString().slice(11, 23)} ${line}\n`);
  const env = { ...loadEnv(readJson(CURRENT).distDir), NODE_OPTIONS: "--max-old-space-size=1024" };
  let child;
  let stopping = false;
  let crashes = 0;
  const startNext = () => {
    child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "localhost", "-p", String(NEXT_PORT)], { cwd: WEB_DIR, env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code, signal) => {
      if (stopping) return process.exit(0);
      log(`next stopped (${signal ?? code})`);
      if (++crashes > 5) process.exit(1);
      setTimeout(startNext, 1_000 * crashes);
    });
  };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(s, () => {
      stopping = true;
      child?.kill("SIGTERM");
      setTimeout(() => (child?.kill("SIGKILL"), process.exit(0)), 5_000).unref();
    });
  }
  startNext();
  await startFront(log);
  log(`front on ${PORT}, next on ${NEXT_PORT}`);
}

function tail(file, n) {
  return existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").slice(-n).join("\n") : `no ${file} yet`;
}

const [name = "help", arg] = process.argv.slice(2);
const commands = {
  start,
  stop,
  async restart() {
    await stop();
    return start();
  },
  status,
  rebuild,
  logs: () => say(arg === "build" ? tail(BUILD_LOG, 80) : tail(LOG, Number(arg) || 60)),
  build: () => build(arg),
  serve,
  help: () => say(USAGE),
};
if (!commands[name]) {
  say(USAGE);
  process.exit(2);
}
try {
  const code = await commands[name]();
  if (name !== "serve") process.exit(code ?? 0);
} catch (err) {
  say(`dev-server: ${err.message}`);
  process.exit(1);
}
