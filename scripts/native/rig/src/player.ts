// One scripted player: a Clerk session, a socket and the games it plays. The server is the authority; this keeps a
// chess.js board in step with its events and resyncs on any gap, like the native clients.
import { randomBytes } from "node:crypto";
import { data } from "./api";
import { Session } from "./clerk";
import { log, RigError, sleep } from "./env";
import { Chess, chooseFastMate, chooseMove, countPosition, playUci, type Game } from "./moves";
import { RigSocket, type Ack } from "./socket";

export const STYLES = ["normal", "slow", "resign", "offer-draw", "disconnect", "abort", "rematch", "mate-fast"] as const;
export type Style = (typeof STYLES)[number];
export type Reply = "accept" | "decline" | "ignore";

export type PlayerOptions = {
  style: Style;
  /** The style acts (resigns, offers, drops) once this player has made this many moves. */
  at: number;
  /** Seconds offline for `disconnect`; 0 = never comes back. */
  away: number;
  /** Think time in ms; null = by style. */
  think: number | null;
  onDraw: Reply;
  onRematch: Reply;
  /** Games to play at most, rematches included. */
  games: number;
  trace: boolean;
};

export const DEFAULTS: PlayerOptions = { style: "normal", at: 4, away: 12, think: null, onDraw: "accept", onRematch: "accept", games: 3, trace: false };

export type Ended = { ref: string; winner: "w" | "b" | null; method: string; ply: number; mine: "w" | "b"; result: any | null };

export class Player {
  readonly socket: RigSocket;
  ref = "";
  color: "w" | "b" = "w";
  phase = "waiting";
  seq = 0;
  plies = 0;
  gamesPlayed = 0;
  gaps = 0;
  drops = 0;
  /** Set when the player left a running game on purpose and will not return. */
  gone = false;
  readonly moveMs: number[] = [];
  private game: Game = new Chess();
  private startPly = 0;
  private seen = new Map<string, number>();
  private myMoves = 0;
  private styleDone = false;
  private frozen = false;
  private syncing = false;
  private replying = false;
  private timer: NodeJS.Timeout | null = null;
  private script: string[] | null = null;
  private endedWaiters: Array<(e: Ended) => void> = [];
  private nextGame: ((ref: string | null) => void) | null = null;
  private pendingRef: string | null = null;
  ended: Ended | null = null;
  closing = false;

  private constructor(
    readonly session: Session,
    readonly opts: PlayerOptions,
  ) {
    this.socket = new RigSocket(session, opts.trace);
    this.listen();
  }

  static async open(letter: string, opts: Partial<PlayerOptions> = {}): Promise<Player> {
    const p = new Player(await Session.open(letter), { ...DEFAULTS, ...opts });
    await p.socket.connect();
    return p;
  }

  get letter(): string {
    return this.session.letter;
  }

  say(line: string): void {
    log(`[${this.letter}] ${line}`);
  }

  get inLiveGame(): boolean {
    return this.ref !== "" && this.phase !== "ended";
  }

  /** Plays these moves (UCI) in order instead of choosing; null goes back to choosing. */
  useScript(moves: string[] | null): void {
    this.script = moves;
  }

  async join(ref: string): Promise<void> {
    let ack: Ack = { ok: false, code: "internal" };
    for (let attempt = 0; attempt < 6; attempt++) {
      ack = await this.socket.emit("game:join", { ref }, 15_000);
      if (ack.ok || !["draining", "timeout", "not_connected", "internal", "rate_limited"].includes(ack.code ?? "")) break;
      await sleep(ack.retryAfterMs ?? 1_500);
    }
    if (!ack.ok) throw new RigError(`${this.letter}: game:join ${ref} answered ${ack.code}`);
    if (ref !== this.ref) {
      this.ref = ref;
      this.gamesPlayed++;
      this.myMoves = 0;
      this.styleDone = false;
      this.ended = null;
      this.seen = new Map();
    }
    this.color = ack.color;
    this.apply(ack.state);
  }

  private apply(s: any): void {
    this.seq = s.seq;
    this.phase = s.phase;
    this.startPly = s.startPly;
    this.frozen = Boolean(s.frozen);
    this.game = new Chess(s.startFen);
    const moves: string[] = s.moves ? s.moves.split(" ") : [];
    this.seen = new Map();
    for (const uci of moves) {
      playUci(this.game, uci);
      countPosition(this.seen, this.game);
    }
    this.plies = moves.length;
    if (s.phase === "ended" && s.result && !this.ended) this.finish(s.result);
    this.act();
  }

  private async resync(why: string): Promise<void> {
    if (this.syncing || this.closing) return;
    this.syncing = true;
    this.say(`resync: ${why}`);
    const ack = await this.socket.emit("game:sync", { ref: this.ref });
    this.syncing = false;
    if (ack.ok) this.apply(ack.state);
    else if (ack.code !== "not_found" && ack.code !== "not_connected") this.say(`game:sync answered ${ack.code}`);
  }

  /** Registers a sequenced game event: ignored when old or for another game, a resync on a gap. */
  private onGame(event: string, h: (e: any) => void): void {
    this.socket.on(event, (e) => {
      if (e.ref !== this.ref) return;
      if (typeof e.seq === "number") {
        if (e.seq <= this.seq) return;
        if (e.seq > this.seq + 1) {
          this.gaps++;
          return void this.resync(`${event} is seq ${e.seq}, expected ${this.seq + 1}`);
        }
        this.seq = e.seq;
      }
      h(e);
    });
  }

  private listen(): void {
    this.onGame("game:phase", (e) => {
      this.phase = e.phase;
      this.act();
    });
    this.onGame("study:ready", () => undefined);
    this.onGame("move:applied", (e) => {
      try {
        playUci(this.game, e.uci);
      } catch {
        return void this.resync(`cannot play ${e.uci}`);
      }
      this.plies++;
      countPosition(this.seen, this.game);
      if (e.by === this.color) this.myMoves++;
      this.act();
    });
    this.onGame("clock:sync", (e) => {
      this.frozen = Boolean(e.frozen);
      this.act();
    });
    this.onGame("presence:update", (e) => {
      if (e.side !== this.color && !this.ended) this.say(e.online ? "the other player is online" : "the other player is offline");
    });
    this.onGame("draw:offered", (e) => {
      if (e.by === this.color) return;
      this.say(`the other player offers a draw: ${this.opts.onDraw}`);
      if (this.opts.onDraw === "ignore") return;
      // Moving would decline it: hold the move until the reply is out.
      this.replying = true;
      this.act();
      this.later(1_500, async () => {
        const ack = await this.socket.emit(`draw:${this.opts.onDraw}`, { ref: this.ref });
        if (!ack.ok) this.say(`draw:${this.opts.onDraw} answered ${ack.code}`);
        this.replying = false;
        this.act();
      });
    });
    this.onGame("draw:declined", (e) => this.say(`draw offer declined${e.implicit ? " (by moving)" : ""}`));
    this.onGame("draw:cancelled", () => undefined);
    this.onGame("game:ended", (e) => {
      this.phase = "ended";
      this.finish(e);
    });
    this.onGame("game:result", (e) => {
      if (this.ended) this.ended.result = e;
    });
    this.onGame("rematch:offered", (e) => {
      if (e.by === this.color) return;
      const reply = this.opts.onRematch === "accept" && this.gamesPlayed >= this.opts.games ? "decline" : this.opts.onRematch;
      this.say(`the other player offers a rematch: ${reply}`);
      if (reply !== "ignore") {
        this.later(1_500, async () => {
          const ack = await this.socket.emit(`rematch:${reply}`, { ref: this.ref });
          if (!ack.ok) this.say(`rematch:${reply} answered ${ack.code}`);
        });
      }
    });
    for (const event of ["declined", "cancelled", "expired"]) {
      this.onGame(`rematch:${event}`, (e) => {
        this.say(`rematch ${event}${e.reason ? ` (${e.reason})` : ""}`);
        if (e.by === this.color || event !== "cancelled") this.goNext(null);
      });
    }
    this.onGame("rematch:started", (e) => this.goNext(e.newRef));
    this.socket.on("game:snapshot", (s) => {
      if (s.ref === this.ref) this.apply(s);
    });
    this.socket.on("game:error", (e) => this.say(`game:error ${e.code}: ${e.message}`));
    this.socket.on("server:restarting", () => this.say("the socket server is restarting; the game freezes and comes back"));
    this.socket.onDrop = () => void this.comeBack("the link dropped");
  }

  private async comeBack(why: string): Promise<void> {
    if (this.closing) return;
    this.drops++;
    this.say(`${why}; reconnecting`);
    try {
      await this.socket.connect();
      if (this.ref && this.phase !== "ended") await this.join(this.ref);
    } catch (err) {
      this.say((err as Error).message);
    }
  }

  private finish(r: any): void {
    if (this.ended) return;
    if (this.timer) clearTimeout(this.timer);
    this.ended = { ref: this.ref, winner: r.winner, method: r.method, ply: r.ply, mine: this.color, result: null };
    const how = r.winner === null ? "no winner" : r.winner === this.color ? "I won" : "I lost";
    this.say(`game over: ${r.method}${r.abortedBy ? ` (${r.abortedBy})` : ""}, ${how}, ${this.plies} plies`);
    for (const w of this.endedWaiters.splice(0)) w(this.ended);
  }

  waitEnd(): Promise<Ended> {
    return this.ended ? Promise.resolve(this.ended) : new Promise((r) => this.endedWaiters.push(r));
  }

  private later(ms: number, fn: () => unknown): void {
    setTimeout(() => {
      if (!this.closing) void Promise.resolve(fn()).catch((err: Error) => this.say(err.message));
    }, ms);
  }

  private thinkMs(): number {
    if (this.opts.think !== null) return this.opts.think;
    if (this.opts.style === "slow") return 8_000 + Math.random() * 5_000;
    if (this.opts.style === "mate-fast") return 700;
    return 1_000 + Math.random() * 1_500;
  }

  private act(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.closing || this.frozen || this.syncing || this.replying) return;
    const ref = this.ref;
    const plies = this.plies;
    const run = (ms: number, fn: () => Promise<void>) => {
      this.timer = setTimeout(() => {
        if (this.closing || this.ref !== ref || this.plies !== plies) return;
        fn().catch((err: Error) => this.say(err.message));
      }, ms);
    };
    if (this.phase === "study") return run(2_000, async () => void (await this.socket.emit("study:ready", { ref })));
    if (this.phase !== "first_move" && this.phase !== "playing") return;
    if (this.game.turn() !== this.color) return;
    if (this.opts.style === "abort" && this.phase === "first_move" && this.myMoves === 0) {
      return run(3_000, async () => {
        const ack = await this.socket.emit("game:abort", { ref });
        this.say(ack.ok ? "aborted" : `game:abort answered ${ack.code}`);
      });
    }
    run(this.thinkMs(), () => this.turn());
  }

  private async turn(): Promise<void> {
    if (!this.styleDone && this.phase === "playing" && this.myMoves >= this.opts.at) {
      const { style } = this.opts;
      if (style === "resign") {
        this.styleDone = true;
        this.say("resigning");
        await this.socket.emit("game:resign", { ref: this.ref });
        return;
      }
      if (style === "offer-draw") {
        this.styleDone = true;
        const ack = await this.socket.emit("draw:offer", { ref: this.ref });
        this.say(ack.ok ? "offered a draw" : `draw:offer answered ${ack.code}`);
      }
      if (style === "disconnect") {
        this.styleDone = true;
        return this.disconnect();
      }
    }
    await this.move();
  }

  private async disconnect(): Promise<void> {
    const { away } = this.opts;
    this.say(away > 0 ? `going offline for ${away} s` : "going offline for good; the server ends the game after 30 s");
    this.socket.close();
    if (away <= 0) {
      this.gone = true;
      return;
    }
    await sleep(away * 1000);
    await this.comeBack("back online");
  }

  private async move(): Promise<void> {
    const scripted = this.script?.shift();
    const uci = scripted ?? (this.opts.style === "mate-fast" ? chooseFastMate(this.game, this.seen) : chooseMove(this.game, this.seen));
    const clientMoveId = randomBytes(6).toString("hex");
    const ply = this.startPly + this.plies;
    const t0 = Date.now();
    let ack = await this.socket.emit("game:move", { ref: this.ref, ply, uci, clientMoveId });
    for (let i = 0; i < 3 && !ack.ok && ack.code === "rate_limited"; i++) {
      await sleep(Math.min(1_000, ack.retryAfterMs ?? 1_000));
      ack = await this.socket.emit("game:move", { ref: this.ref, ply, uci, clientMoveId });
    }
    if (ack.ok) return void this.moveMs.push(Date.now() - t0);
    if (ack.code === "not_connected" || ack.code === "ended") return;
    this.say(`game:move ${uci} answered ${ack.code}`);
    await this.resync(`move refused (${ack.code})`);
  }

  private goNext(ref: string | null): void {
    if (this.nextGame) this.nextGame(ref);
    else this.pendingRef = ref;
  }

  /** After a game: waits for a rematch (offers one itself when `offer`). The new game's ref, or null. */
  async waitRematch(offer: boolean, ms: number): Promise<string | null> {
    if (this.pendingRef) {
      const ref = this.pendingRef;
      this.pendingRef = null;
      return ref;
    }
    const started = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      this.nextGame = (ref) => {
        clearTimeout(timer);
        resolve(ref);
      };
    });
    if (offer) {
      const ack = await this.socket.emit("rematch:offer", { ref: this.ref });
      this.say(ack.ok ? "offered a rematch" : `rematch:offer answered ${ack.code}`);
    }
    const ref = await started;
    this.nextGame = null;
    return ref;
  }

  /** Never leaves a running game behind: aborts or resigns it, then closes the socket and the Clerk session. */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.inLiveGame && !this.gone) {
      if (!this.socket.connected) await this.socket.connect().catch(() => undefined);
      let ack = await this.socket.emit("game:abort", { ref: this.ref });
      if (!ack.ok) ack = await this.socket.emit("game:resign", { ref: this.ref });
      this.say(ack.ok ? "left the running game (aborted or resigned)" : `could not leave the game: ${ack.code}`);
    }
    if (this.ref && this.socket.connected) await this.socket.emit("game:leave", { ref: this.ref }, 1_000);
    this.socket.close();
    await this.session.close();
  }

  api<T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return data<T>(this.session, method, path, body, headers);
  }
}
