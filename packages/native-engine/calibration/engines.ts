// The two engines of the calibration: the web's Stockfish 18 lite WASM (exactly as the browser runs it) and this
// package's engine through its UCI program. Stockfish is read from node_modules and used here only; nothing of it is
// copied into this package or into an app.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type CalEngine, type SearchJob, type SearchOutcome, WasmEngine } from "../../../apps/web/scripts/calibrate-bots";
import { ENGINE_GLUE, ENGINE_HASH, ENGINE_WASM } from "../../../apps/web/features/engine/manifest";
import { LineCollector, parseBestMove, parseInfoLine, positionCommand, setOption } from "../../../apps/web/features/engine/uci";
import { engineHash } from "../../../apps/web/scripts/build-engine-assets.mjs";

export const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO = path.resolve(PACKAGE, "..", "..");
const WEB = path.join(REPO, "apps", "web");

/** The web's engine files, from public/workers or node_modules; only the build that the web ships is accepted. */
export function webEngine(): { glue: string; build: string } {
  const dirs = [path.join(WEB, "public", "workers", `sf18-${ENGINE_HASH}`)];
  try {
    dirs.push(path.join(path.dirname(createRequire(path.join(WEB, "package.json")).resolve("stockfish/package.json")), "bin"));
  } catch {
    // Not installed: only the public folder is left.
  }
  for (const dir of dirs) {
    const glue = path.join(dir, ENGINE_GLUE);
    const wasm = path.join(dir, ENGINE_WASM);
    if (existsSync(glue) && existsSync(wasm) && engineHash(readFileSync(glue), readFileSync(wasm)) === ENGINE_HASH) return { glue, build: `sf18-lite-${ENGINE_HASH}` };
  }
  throw new Error(`Stockfish.js build ${ENGINE_HASH} not found; run pnpm install`);
}

/** One rc-uci process with the same interface as the harness's WasmEngine. Options it does not know are ignored by it. */
export class NativeEngine implements CalEngine {
  readonly eloFloor = null;
  version = "";
  private child: ChildProcessWithoutNullStreams;
  private sink: ((line: string) => void) | null = null;
  private pendingNewGame = false;
  private dead: Error | null = null;

  private constructor(binary: string) {
    this.child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"], env: {} });
    createInterface({ input: this.child.stdout }).on("line", (l) => this.sink?.(l));
    this.child.on("exit", (code) => {
      this.dead = new Error(`rc-uci exited (${code})`);
      this.sink?.("__exit__");
    });
    this.child.on("error", (e) => {
      this.dead = e;
      this.sink?.("__exit__");
    });
  }

  static async start(binary: string = path.join(PACKAGE, "build", "rc-uci")): Promise<NativeEngine> {
    if (!existsSync(binary)) throw new Error(`${binary} is missing; run make`);
    const e = new NativeEngine(binary);
    const name = (await e.ask("uci", /^uciok$/)).find((l) => l.startsWith("id name "));
    e.version = name?.split(" ").at(-1) ?? "";
    await e.ask("setoption name Hash value 16\nisready", /^readyok$/);
    return e;
  }

  /** Sends a command and returns the lines up to and including the one that matches. */
  ask(command: string, until: RegExp): Promise<string[]> {
    if (this.dead) return Promise.reject(this.dead);
    if (this.sink) return Promise.reject(new Error("one command at a time"));
    return new Promise((resolve, reject) => {
      const lines: string[] = [];
      this.sink = (l) => {
        lines.push(l);
        if (l !== "__exit__" && !until.test(l)) return;
        this.sink = null;
        if (l === "__exit__") reject(this.dead ?? new Error("rc-uci exited"));
        else resolve(lines);
      };
      this.child.stdin.write(`${command}\n`);
    });
  }

  newGame(): void {
    this.pendingNewGame = true;
  }

  async search(job: SearchJob): Promise<SearchOutcome> {
    const commands = this.pendingNewGame ? ["ucinewgame"] : [];
    this.pendingNewGame = false;
    for (const [name, value] of job.options) commands.push(setOption(name, value));
    commands.push(positionCommand(job.startFen, job.moves), job.go);
    const collector = new LineCollector();
    let best = "";
    for (const line of await this.ask(commands.join("\n"), /^bestmove/)) {
      if (line.startsWith("info string error")) throw new Error(`${line} in ${positionCommand(job.startFen, job.moves)}`);
      const info = parseInfoLine(line);
      if (info) collector.push(info);
      else best = parseBestMove(line) ?? best;
    }
    return { best, lines: collector.lines(job.multiPv), capped: false };
  }

  /** The legal moves after which the opponent has no mate in one. */
  async safeMoves(startFen: string, moves: readonly string[]): Promise<Set<string>> {
    const line = (await this.ask(`${positionCommand(startFen, moves)}\nsafe`, /^safe /)).at(-1)!;
    return new Set(line.split(" ").slice(2));
  }

  close(): void {
    if (this.dead) return;
    this.child.stdin.end("quit\n");
    setTimeout(() => {
      if (this.child.exitCode === null) this.child.kill("SIGKILL");
    }, 1000).unref();
  }
}

export { WasmEngine };
export const binaryPath = path.join(PACKAGE, "build", "rc-uci");
