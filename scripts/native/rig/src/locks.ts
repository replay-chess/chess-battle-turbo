// One scripted job per E2E user at a time, across every worktree on this Mac. A user can be in one live game only, so
// two rigs on one letter would break each other. Locks hold a pid and a command name, nothing else.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { log, RigError } from "./env";

const DIR = path.join(homedir(), ".config/replay-chess/build/native/rig/locks");
type Lock = { pid: number; what: string; since: number };
const held = new Set<string>();

const fileOf = (name: string): string => path.join(DIR, `${name}.json`);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readLock(name: string): Lock | null {
  try {
    const lock = JSON.parse(readFileSync(fileOf(name), "utf8")) as Lock;
    return alive(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

export function takeLock(name: string, what: string): void {
  mkdirSync(DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(fileOf(name), JSON.stringify({ pid: process.pid, what, since: Date.now() } satisfies Lock), { flag: "wx" });
      held.add(name);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const other = readLock(name);
    if (other) {
      const min = Math.round((Date.now() - other.since) / 60_000);
      throw new RigError(`${name} is busy: "${other.what}" (pid ${other.pid}) for ${min} min. Use another letter or wait.`, 75);
    }
    rmSync(fileOf(name), { force: true });
  }
  throw new RigError(`could not take the lock ${name}`, 75);
}

export function releaseLocks(): void {
  for (const name of held) rmSync(fileOf(name), { force: true });
  held.clear();
}

/** Working folders of the web e2e runs going on now (Playwright shares these users and their Clerk claims). */
export function playwrightRuns(): string[] {
  let out: string;
  try {
    out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return [];
  }
  const isRun = /^\S*\bnode\s+\S*(@playwright\/test\/cli\.js|playwright\/cli\.js|\.bin\/playwright)\s+test\b/;
  const runs = new Set<string>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || !isRun.test(m[2]!)) continue;
    let cwd = "";
    try {
      cwd = /^n(.*)$/m.exec(execFileSync("lsof", ["-a", "-p", m[1]!, "-d", "cwd", "-Fn"], { encoding: "utf8" }))?.[1] ?? "";
    } catch {
      // gone already
    }
    runs.add(cwd || `pid ${m[1]}`);
  }
  return [...runs];
}

export function warnAboutPlaywright(): void {
  const runs = playwrightRuns();
  if (runs.length) {
    log(`WARNING: the web e2e suite is running (${runs.join(", ")}). It signs in the same users A–R and resets their membership and Clerk claims. Expect surprises; repeat a failed check when it is done.`);
  }
}
