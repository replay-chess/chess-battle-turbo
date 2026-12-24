// A small UCI driver for the two offline scripts (analyse.ts, selfplay.ts). The engine is not a dependency of this
// package: pass its path with STOCKFISH_JS (the `stockfish` npm build the web app already has) or STOCKFISH_BIN.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export type Score = { cp: number } | { mate: number };
export type PvLine = { multipv: number; score: Score; pv: string[] };

export class Uci {
  private readonly proc: ChildProcessWithoutNullStreams;
  private waiter: ((line: string) => boolean) | null = null;

  constructor() {
    const js = process.env.STOCKFISH_JS;
    const bin = process.env.STOCKFISH_BIN;
    if (!js && !bin) throw new Error("set STOCKFISH_JS or STOCKFISH_BIN");
    this.proc = js ? spawn(process.execPath, [js]) : spawn(bin as string, []);
    createInterface({ input: this.proc.stdout }).on("line", (line) => {
      if (this.waiter?.(line)) this.waiter = null;
    });
  }

  send(cmd: string): void {
    this.proc.stdin.write(`${cmd}\n`);
  }

  private until(done: (line: string) => boolean): Promise<void> {
    return new Promise((resolve) => {
      this.waiter = (line) => {
        if (!done(line)) return false;
        resolve();
        return true;
      };
    });
  }

  async init(options: Record<string, string | number | boolean>): Promise<void> {
    const ready = this.until((l) => l === "uciok");
    this.send("uci");
    await ready;
    await this.set(options);
  }

  async set(options: Record<string, string | number | boolean>): Promise<void> {
    for (const [name, value] of Object.entries(options)) this.send(`setoption name ${name} value ${value}`);
    const ok = this.until((l) => l === "readyok");
    this.send("isready");
    await ok;
  }

  /** The deepest complete MultiPV block and the best move. */
  async go(fen: string, moves: readonly string[], limit: string): Promise<{ best: string | null; lines: PvLine[] }> {
    const lines = new Map<number, PvLine>();
    let best: string | null = null;
    const done = this.until((line) => {
      if (line.startsWith("info ") && line.includes(" pv ") && !/ (upper|lower)bound /.test(line)) {
        const k = Number(/ multipv (\d+)/.exec(line)?.[1] ?? 1);
        const cp = / score cp (-?\d+)/.exec(line);
        const mate = / score mate (-?\d+)/.exec(line);
        const pv = line.slice(line.indexOf(" pv ") + 4).trim().split(" ");
        if (cp ?? mate) lines.set(k, { multipv: k, score: mate ? { mate: Number(mate[1]) } : { cp: Number(cp?.[1]) }, pv });
        return false;
      }
      if (!line.startsWith("bestmove")) return false;
      const m = line.split(" ")[1];
      best = m && m !== "(none)" ? m : null;
      return true;
    });
    this.send(`position fen ${fen}${moves.length ? ` moves ${moves.join(" ")}` : ""}`);
    this.send(`go ${limit}`);
    await done;
    return { best, lines: Array.from(lines.values()).sort((a, b) => a.multipv - b.multipv) };
  }

  quit(): void {
    this.send("quit");
    this.proc.kill();
  }
}
