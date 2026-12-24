// Socket scripts (README section 6): what the realtime server says, and which commands it expects in between. The game
// scripts are played on the server's own game machine (@repo/game-core), so sequence numbers, clocks and deadlines are
// the ones the real server sends.
import { sanToUci } from "@repo/game-core/rules/chess";
import { replayUci } from "@repo/chess-analysis/replay";
import { headerLeft } from "@repo/game-core/rules/describe";
import type { MachineInput, ReduceResult } from "@repo/game-core/machine/state";
import { Harness } from "@repo/game-core/testing/harness";
import { DEFAULT_GAME_RATING, updateAfterGame } from "@repo/game-core/rating";
import type { GameState } from "@repo/contracts/socket/game";
import type { GameDetailResponse } from "@repo/contracts/http/games";
import { SERVER_EVENTS, type ServerEventName } from "@repo/contracts/socket/registry";
import { bankPage } from "./training";
import { CARDS, cardsOfGame, dueCards } from "./bank";
import { hub, POSITIONS, positionDetail, positionName } from "./catalog";
import { graded } from "./grade";
import { gameByKey, ratingState, type LibGame, type Pool } from "./library";
import { ME, PEOPLE, type Person } from "./people";
import { afterLabel } from "./play";
import { initials, reviewOf } from "./review";
import * as T from "./tournaments";
import { hours, must, NOW_ISO, NOW_MS, refOf } from "./util";
import type { Json } from "./writer";

export type Step =
  | { do: "wait"; t: number; command: string; payload: Record<string, Json> }
  | { do: "emit"; t: number; afterMs: number; event: string; payload: Json }
  | { do: "ack"; t: number; afterMs: number; payload: Json };
export type Script = {
  v: 1;
  name: string;
  title: string;
  /** `command`: the first `wait` starts it. `name`: only the launch argument starts it. */
  start: "command" | "name";
  /** The screen to open. */
  open: string;
  hello: { bootId: string; useq: number; serverNow: number };
  always: Record<string, Json>;
  steps: Step[];
};
/** A game of a script for the HTTP routes: its record when the app opens it, and the finished game (null = no end). */
export type LiveGame = { ref: string; detail: GameDetailResponse; finished: LibGame | null };
export type Live = { script: Script; games: LiveGame[] };

const USEQ = 40;
/** Answers that are the same in every script. `$name` is the field of the command, `$now` the server's clock. */
const ALWAYS: Record<string, Json> = {
  "clock:ping": { ok: true, c: "$c", s: "$now" },
  "session:refresh_token": { ok: true, ent: Math.floor((NOW_MS + hours(24 * 12)) / 1000) },
  "presence:watch": { ok: true, states: [] },
  "presence:unwatch": { ok: true },
  "game:leave": { ok: true },
  "queue:leave": { ok: true },
  "tournament:unwatch": { ok: true },
  "tournament:cancel_search": { ok: true },
  "live:list": {
    ok: true,
    games: [
      { ref: refOf("live:watch"), mode: "ONLINE", timeClass: "rapid", tcLabel: "10+5", white: { name: PEOPLE.lucena.username, rating: PEOPLE.lucena.rapid }, black: { name: PEOPLE.wannabe.username, rating: PEOPLE.wannabe.rapid }, ply: 22, spectators: 4, startedAt: NOW_MS - 132_000 },
      { ref: refOf("live:watch-2"), mode: "TOURNAMENT", timeClass: "blitz", tcLabel: "3+2", white: { name: PEOPLE.zug.username, rating: PEOPLE.zug.blitz }, black: { name: PEOPLE.enjoyer.username, rating: PEOPLE.enjoyer.blitz }, ply: 41, spectators: 2, startedAt: NOW_MS - 95_000 },
      { ref: refOf("live:watch-3"), mode: "ONLINE", timeClass: "blitz", tcLabel: "5+3", white: { name: PEOPLE.hyper.username, rating: PEOPLE.hyper.blitz }, black: { name: PEOPLE.quiet.username, rating: PEOPLE.quiet.blitz }, ply: 9, spectators: 1, startedAt: NOW_MS - 40_000 },
    ],
  },
};

type Side = "w" | "b";
const other = (s: Side): Side => (s === "w" ? "b" : "w");
/** The round trip of a command that reads something. */
const LAG = 40;

type GameOptions = {
  ref: string;
  /** For a watched game the side below the board. */
  me: Side;
  /** The member only watches: this person has the other seat. */
  watch?: Person;
  against: Person;
  mode: "ONLINE" | "FRIEND" | "TOURNAMENT";
  pool: Pool;
  tc: [number, number];
  /** A practice position, or null for the start position. */
  position: string | null;
  study?: boolean;
  rated?: boolean;
  rematchOf?: string;
  arena?: T.Arena;
};

class Recorder {
  readonly steps: Step[] = [];
  private at = NOW_MS;
  private useq = USEQ;
  constructor(
    readonly name: string,
    readonly title: string,
    readonly open: string,
    public now = NOW_MS,
  ) {
    this.at = now;
  }

  /** The app sends a command. `payload` lists the fields that must be equal. */
  wait(command: string, payload: Record<string, Json>): this {
    this.steps.push({ do: "wait", t: this.now - NOW_MS, command, payload });
    this.at = this.now;
    return this;
  }
  /** An event. Those for the member's own room carry the room's next number, as the server stamps them. */
  emit(event: ServerEventName, payload: object, afterMs = 0): this {
    this.now += afterMs;
    const mine = (SERVER_EVENTS[event].to as readonly string[]).includes("user");
    this.steps.push({ do: "emit", t: this.now - NOW_MS, afterMs: this.now - this.at, event, payload: mine ? { ...payload, useq: ++this.useq } : payload });
    this.at = this.now;
    return this;
  }
  ack(payload: Json, afterMs = 0): this {
    this.now += afterMs;
    this.steps.push({ do: "ack", t: this.now - NOW_MS, afterMs: this.now - this.at, payload });
    this.at = this.now;
    return this;
  }
  script(start: Script["start"] = "command"): Script {
    return { v: 1, name: this.name, title: this.title, start, open: this.open, hello: { bootId: "fixtureBoot1", useq: USEQ, serverNow: NOW_MS }, always: ALWAYS, steps: this.steps };
  }
}

/** One live game on the real machine, seen by the member. */
class Game {
  readonly h: Harness;
  readonly me: Side;
  readonly startUci: string[] = [];
  /** Off while the moves before the script are played. */
  private recording = true;
  private change: LibGame["rating"] = null;

  constructor(
    readonly rec: Recorder,
    readonly o: GameOptions,
  ) {
    this.me = o.me;
    const detail = o.position ? positionDetail(o.position) : null;
    const pos = o.position ? must(POSITIONS.find((p) => p.slug === o.position)) : null;
    const seat = (p: Person) => ({ ref: p.ref, name: p.username, avatarUrl: p.avatar, rating: p === ME ? Math.round(ratingState[o.pool].rating) : p[o.pool] });
    this.h = new Harness(
      {
        ref: o.ref,
        mode: o.mode,
        rated: o.rated ?? false,
        tc: { initialMs: o.tc[0] * 1000, incrementMs: o.tc[1] * 1000 },
        startFen: pos?.fen ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        studySeconds: pos && o.study !== false ? 30 : 0,
        startKind: pos ? "position" : "initial",
        headerLeft: detail ? headerLeft({ kind: "legend", white: detail.white, black: detail.black, year: detail.year ?? 0 }).slice(0, 160) : "",
        ...(detail && pos ? { position: { name: positionName(pos.slug), event: pos.event, year: pos.year, sideToMove: pos.sideToMove, afterLabel: afterLabel(pos.slug), legendSide: pos.heroSide }, prefix: { sans: detail.prefixSans, startMoveNo: 1, startsBlack: false } } : {}),
        seats: o.me === "w" ? { w: seat(o.watch ?? ME), b: seat(o.against) } : { w: seat(o.against), b: seat(o.watch ?? ME) },
        ...(o.mode === "ONLINE" ? { source: "queue" as const } : o.mode === "FRIEND" ? { source: "challenge" as const } : {}),
        ...(o.rematchOf ? { rematchOf: o.rematchOf } : {}),
      },
      rec.now,
    );
  }

  private serve(input: MachineInput): ReduceResult {
    this.h.now = this.rec.now;
    return this.h.serve(input);
  }
  private send(r: ReduceResult): void {
    if (this.recording) for (const e of r.events) if (e.room === (this.o.watch ? "spectate" : "game")) this.rec.emit(e.event.name, e.event.payload);
  }

  /** The state as the member's join ack has it. */
  private state(): GameState {
    this.h.now = this.rec.now;
    const viewer = this.o.watch ? "spect" : this.me;
    const base = this.h.join(viewer, { attach: false, joined: false }).initial[viewer];
    const a = this.o.arena;
    const row = a?.rows.find((r) => r.player.ref === ME.ref);
    return { ...must(base), ...(a ? { tournament: { slug: a.slug, name: a.name, endsAt: Date.parse(T.endsAtOf(a)), arenaClosed: false, place: row?.games ? row.rank : null, of: a.rows.length, points: row?.games ? row.score : null, fire: row?.fire ?? false } } : {}) } as GameState;
  }
  /** The same state as `GET /api/games/{ref}` has it. */
  detail(): GameDetailResponse {
    const snapshot = { ...this.state(), status: "IN_PROGRESS" as const, watchable: true, updatedAt: this.rec.now, rev: 0 };
    return { snapshot, ratings: null, pairCapped: false, positionSlug: this.o.position };
  }

  /** `game:join`: the ack holds the whole state; then the opponent comes in. */
  join(opponentAfterMs: number | null = 900): this {
    this.rec.wait("game:join", { ref: this.o.ref });
    this.serve({ type: "attach", side: this.me, socketId: "me" });
    this.rec.ack({ ok: true, role: "player", color: this.me, state: this.state() }, LAG);
    if (opponentAfterMs !== null) {
      this.rec.now += opponentAfterMs;
      this.send(this.serve({ type: "attach", side: other(this.me), socketId: "them" }));
    }
    return this;
  }
  /** `spectate:join`: the state is one ply behind the players. */
  watch(): this {
    this.rec.wait("spectate:join", { ref: this.o.ref });
    this.serve({ type: "spectators", count: 5 });
    this.rec.ack({ ok: true, role: "spectator", state: this.state() }, LAG);
    return this;
  }
  /** Both players are already in and `sans` were played before the app comes in. */
  joinLate(sans: readonly string[], msPerMove = 6_000): this {
    this.recording = false;
    this.serve({ type: "attach", side: "w", socketId: "w" });
    this.serve({ type: "attach", side: "b", socketId: "b" });
    this.ready();
    for (const san of sans) this.play(san, msPerMove);
    this.recording = true;
    return this;
  }
  /** Moves the machine's past back, so that the script starts at the frozen clock. */
  static shift(sans: number, msPerMove: number): number {
    return NOW_MS - sans * msPerMove;
  }

  private ready(): void {
    if (this.h.server.phase !== "study") return;
    for (const side of ["w", "b"] as const) this.send(this.serve({ type: "ready", side }));
  }

  /** The member presses "I'm Ready", then the opponent does. */
  study(): this {
    this.rec.now += 4_000;
    this.rec.wait("study:ready", { ref: this.o.ref });
    const r = this.serve({ type: "ready", side: this.me });
    this.send(r);
    this.rec.ack(must(r.ack));
    this.rec.now += 2_500;
    this.send(this.serve({ type: "ready", side: other(this.me) }));
    return this;
  }

  /** One move by the side to move: the member's is a command, the opponent's an event. */
  play(san: string, ms = 3_000): this {
    const side = this.h.server.turn;
    let uci: string;
    try {
      uci = must(sanToUci(this.h.server.fen, [san])[0], san);
    } catch {
      throw new Error(`${this.rec.name}: ${san} is not a move in ${this.h.server.fen} (${this.h.server.phase}, ${this.h.server.moves.length} moves)`);
    }
    const ply = this.h.server.startPly + this.h.server.moves.length;
    this.rec.now += ms;
    const mine = side === this.me && this.recording && !this.o.watch;
    if (mine) this.rec.wait("game:move", { ref: this.o.ref, ply, uci });
    const r = this.serve({ type: "move", side, ply, uci, clientMoveId: `m${ply}` });
    if (r.ack && !r.ack.ok) throw new Error(`${this.rec.name}: ${san} at ply ${ply}: ${r.ack.code}`);
    this.send(r);
    if (mine) this.rec.ack({ ...must(r.ack), clientMoveId: "$clientMoveId" }, 5);
    return this;
  }
  line(sans: readonly string[], ms: readonly number[] = [3_000, 2_200, 4_100, 2_800]): this {
    sans.forEach((san, i) => this.play(san, must(ms[i % ms.length])));
    return this;
  }

  /** A command of the member with no other content than the game. */
  command(name: string, input: MachineInput, ms = 2_000): ReduceResult {
    this.rec.now += ms;
    this.rec.wait(name, { ref: this.o.ref });
    const r = this.serve(input);
    this.send(r);
    if (r.ack) this.rec.ack(r.ack, 5);
    return r;
  }
  /** Something the opponent or the server's timer does. */
  server(input: MachineInput, ms = 2_000): ReduceResult {
    this.rec.now += ms;
    const r = this.serve(input);
    this.send(r);
    return r;
  }

  /**
   * The finished game for the review routes. `source` is the library game whose moves were played: a game played to its
   * end has that game's review, a shorter one waits for its analysis.
   */
  finished(source: LibGame): LibGame {
    const s = this.h.server;
    const end = must(s.result);
    const whole = s.moves.length === source.pool.moves.length;
    return {
      ...source,
      ref: this.o.ref,
      source: "replay",
      mode: this.o.mode === "TOURNAMENT" ? "tournament" : this.o.mode === "FRIEND" ? "friend" : "online",
      pool: { ...source.pool, moves: source.pool.moves.slice(0, s.moves.length), clocks: [...s.clocksMs], initialSec: this.o.tc[0], incSec: this.o.tc[1] },
      replay: replayUci(source.pool.startFen, source.pool.moves.slice(0, s.moves.length)),
      opponent: { name: this.o.against.username, rating: this.o.against[this.o.pool], person: this.o.against, botElo: null },
      playedAt: NOW_ISO,
      result: end.winner === null ? "draw" : end.winner === this.me ? "win" : "loss",
      method: end.method as LibGame["method"],
      timed: true,
      timeClass: this.o.pool,
      tournament: this.o.arena?.slug ?? null,
      rated: this.o.rated ?? false,
      rating: this.change,
      yourRating: Math.round(ratingState[this.o.pool].rating),
      status: whole ? "done" : "queued",
    };
  }

  /** `game:result`, once the game is saved. */
  result(over: { tournament?: Json; review?: "queued" | "skipped" } = {}): this {
    const end = must(this.h.server.result, "the game has not ended");
    const seq = this.h.server.seq + 1;
    this.h.server = { ...this.h.server, seq };
    const pool = this.o.pool;
    const mine = ratingState[pool];
    const before = Math.round(mine.rating);
    const score = end.winner === null ? 0.5 : end.winner === this.me ? 1 : 0;
    const theirs = this.o.against[pool];
    const next = updateAfterGame(mine, { rating: theirs, rd: 90 }, score);
    const opp = updateAfterGame({ ...DEFAULT_GAME_RATING, rating: theirs, rd: 90, games: 60 }, { rating: mine.rating, rd: mine.rd }, (1 - score) as 0 | 0.5 | 1);
    const side = (a: number, b: number) => ({ pool, before: a, after: b, delta: b - a, provisional: false });
    const [me, them] = [side(before, next.after), side(theirs, opp.after)];
    if (this.o.rated) this.change = { pool, before, after: next.after, opponentBefore: theirs, opponentAfter: opp.after, provisional: false };
    const ratings = !this.o.rated ? null : this.me === "w" ? { w: me, b: them } : { w: them, b: me };
    const status = over.review ?? "queued";
    this.rec.emit("game:result", { seq, ref: this.o.ref, ratings, tournament: over.tournament ?? null, review: { status, etaSec: status === "queued" ? 25 : null } }, 260);
    return this;
  }
}

const sansOf = (g: LibGame): string[] => g.replay.san;

// ── The review of a game while the server works on it ──────────────────────────────────────────────────────────
function analysis(rec: Recorder, g: LibGame, stepMs = 700): void {
  const send = (event: ServerEventName, payload: Record<string, Json>, afterMs: number) => rec.emit(event, { v: 1, ...payload }, afterMs);
  const a = must(reviewOf(g).analysis);
  const best = a.best.split(" ");
  const total = g.pool.moves.length;
  const row = graded(g).content;
  send("analysis:queued", { gameRef: g.ref, position: 0, etaSec: 25 }, 300);
  for (let from = 0; from < total; from += 8) {
    const to = Math.min(total, from + 8);
    send("analysis:progress", { gameRef: g.ref, from, gradedPlies: to, totalPlies: total, evals: a.evals.slice(from === 0 ? 0 : from + 1, to + 1), best: best.slice(from, to).join(" "), j: a.j.slice(from, to), depthP50: 18 }, from === 0 ? 1_800 : stepMs);
  }
  const of = Math.max(1, row.moments.length);
  for (let at = 0; at <= of; at++) send("analysis:writing", { gameRef: g.ref, at, of }, 600);
  const added = cardsOfGame(g).map((c) => c.ply).sort((x, y) => x - y).slice(0, 4);
  const accuracy = a.accuracy[g.you];
  send(
    "analysis:done",
    { gameRef: g.ref, analysisVersion: a.version, accuracy, momentsCount: row.moments.length, headline: row.headline?.slice(0, 80) ?? null, coachLine: null, isClean: row.moments.length === 0, bank: null, bankAdded: added.length ? { count: added.length, plies: added } : null, bankDue: bankPage().counts.due },
    500,
  );
}

// ── The scripts ────────────────────────────────────────────────────────────────────────────────────────────────
export const LIVE = { friend: refOf("live:friend"), online: refOf("live:online"), disconnect: refOf("live:disconnect"), abandoned: refOf("live:abandoned"), draw: refOf("live:draw"), rematch: refOf("live:rematch"), rematchNext: refOf("live:rematch-next"), arena: refOf("live:arena"), watch: refOf("live:watch"), middlegame: refOf("live:middlegame") };
const gamePath = (ref: string) => `/game/${ref}`;

function friendGame(): Live {
  const opera = gameByKey("opera");
  const o: GameOptions = { ref: LIVE.friend, me: "w", against: PEOPLE.vera, mode: "FRIEND", pool: "blitz", tc: [300, 3], position: "opera-game" };
  const rec = new Recorder("friend-game-checkmate", "A friend game from the Opera Game position: study, 15 moves, checkmate, and the review as it is written", gamePath(o.ref));
  const g = new Game(rec, o);
  const detail = g.detail();
  g.join().study().line(sansOf(opera)).result();
  const finished = g.finished(opera);
  analysis(rec, finished);
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished }] };
}

const queueAck = (preset: string, pool: Pool, position: "legend" | "start", since: number) => {
  const value = Math.round(ratingState[pool].rating);
  const pod = must(hub().pod);
  const p = must(POSITIONS.find((x) => x.slug === pod.slug));
  return {
    ok: true,
    poolKey: position === "legend" ? `${pool}:legend:${pod.slug}` : `${pool}:std`,
    pool,
    preset,
    joinedAt: since,
    serverNow: since,
    rating: { value, provisional: false },
    range: { min: value - 100, max: value + 100, plusMinus: 100 },
    widenAt: since + 20_000,
    mergeAt: since + 20_000,
    timeoutAt: since + 60_000,
    studySeconds: position === "legend" ? 30 : 0,
    preview: position === "legend" ? { slug: p.slug, name: positionName(p.slug), event: p.event, year: p.year, sideToMove: p.sideToMove, afterLabel: afterLabel(p.slug), fen: p.fen } : null,
  };
};

function queueMatched(): Live {
  const source = gameByKey("arena-6");
  const o: GameOptions = { ref: LIVE.online, me: "w", against: PEOPLE.opposite, mode: "ONLINE", pool: "blitz", tc: [300, 3], position: must(hub().pod).slug, rated: true };
  const rec = new Recorder("queue-match-found", "Online search 5+3 from the position of the day: matched after 6 seconds, the opponent resigns after 13 moves", "/play");
  rec.wait("queue:join", { tc: "5+3", position: "legend" }).ack(queueAck("5+3", "blitz", "legend", rec.now), LAG);
  rec.now += 6_000;
  const startsAt = rec.now + 3_000;
  rec.emit("queue:matched", { gameRef: o.ref, you: o.me, opponent: { ref: o.against.ref, displayName: o.against.name, initials: initials(o.against.username), avatarUrl: o.against.avatar, rating: o.against.blitz, provisional: false }, preset: "5+3", merged: false, rated: true, startsAt, serverNow: rec.now });
  rec.now = startsAt + 1_000;
  const g = new Game(rec, o);
  const detail = g.detail();
  g.join(300).study().line(sansOf(source).slice(0, 25));
  g.server({ type: "resign", side: "b" }, 5_000);
  g.result();
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished: g.finished(source) }] };
}

function queueNobody(): Live {
  const rec = new Recorder("queue-no-opponent", "Online search 1+0: the range widens after 20 seconds, nobody comes within a minute", "/play");
  const since = rec.now;
  const ack = queueAck("1+0", "bullet", "start", since);
  rec.wait("queue:join", { tc: "1+0" }).ack(ack, LAG);
  const v = ack.rating.value;
  rec.emit("queue:status", { widened: true, range: { min: v - 200, max: v + 200, plusMinus: 200 }, merged: true, group: "bullet" }, 20_000 - LAG);
  rec.emit("queue:timeout", { searchedMs: 60_000, poolKey: ack.poolKey }, 40_000);
  return { script: rec.script(), games: [] };
}

/** A game that was already running when the app opens it. */
function running(name: string, title: string, o: GameOptions, sans: readonly string[], msPerMove = 6_000): { rec: Recorder; g: Game } {
  // The clocks of the past depend on when the machine started, so play it once from "sans × ms" ago.
  const rec = new Recorder(name, title, gamePath(o.ref), Game.shift(sans.length, msPerMove));
  const g = new Game(rec, o);
  g.joinLate(sans, msPerMove);
  return { rec, g };
}

/** The member mates with Black. */
const RAPID = gameByKey("1200:RAPID#03");

function disconnect(): Live[] {
  const line = sansOf(RAPID);
  const o: GameOptions = { ref: LIVE.disconnect, me: "b", against: PEOPLE.martin, mode: "ONLINE", pool: "rapid", tc: [600, 5], position: null, rated: true };
  const { rec, g } = running("opponent-disconnects-returns", "The opponent loses the connection for 9 seconds, comes back, and loses", o, line.slice(0, 20));
  const detail = g.detail();
  g.join(null);
  g.server({ type: "detach", side: "w", socketId: "w" }, 2_500);
  g.server({ type: "attach", side: "w", socketId: "w2" }, 9_000);
  g.line(line.slice(20));
  g.result();

  const o2: GameOptions = { ...o, ref: LIVE.abandoned };
  const two = running("opponent-abandons", "The opponent loses the connection and does not come back: a win after the grace time", o2, line.slice(0, 21));
  const detail2 = two.g.detail();
  two.g.join(null);
  two.g.play(must(line[21]));
  two.g.server({ type: "detach", side: "w", socketId: "w" }, 2_000);
  const deadline = must(two.g.h.server.timer).at;
  two.g.server({ type: "timer" }, deadline - two.rec.now);
  two.g.result();
  return [
    { script: rec.script(), games: [{ ref: o.ref, detail, finished: g.finished(RAPID) }] },
    { script: two.rec.script(), games: [{ ref: o2.ref, detail: detail2, finished: two.g.finished(RAPID) }] },
  ];
}

function draw(): Live {
  const source = gameByKey("1500:BLITZ#27"); // Ends in a draw by agreement.
  const line = sansOf(source);
  const me = source.you;
  const o: GameOptions = { ref: LIVE.draw, me, against: PEOPLE.zug, mode: "ONLINE", pool: "blitz", tc: [300, 3], position: null, rated: true };
  const before = line.length - 14 - ((line.length - 14) % 2 === (me === "w" ? 0 : 1) ? 0 : 1);
  const { rec, g } = running("draw-offer", "You offer a draw and it is declined; ten plies later the opponent offers and you accept", o, line.slice(0, before), 2_500);
  const detail = g.detail();
  g.join(null);
  g.play(must(line[before]));
  g.command("draw:offer", { type: "drawOffer", side: me }, 900);
  g.server({ type: "drawDecline", side: other(me) }, 2_600);
  g.line(line.slice(before + 1), [2_000, 2_600]);
  g.server({ type: "drawOffer", side: other(me) }, 1_200);
  g.command("draw:accept", { type: "drawAccept", side: me }, 2_400);
  g.result();
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished: g.finished(source) }] };
}

function rematch(): Live {
  const line = sansOf(RAPID);
  const o: GameOptions = { ref: LIVE.rematch, me: "b", against: PEOPLE.vera, mode: "FRIEND", pool: "rapid", tc: [600, 5], position: null };
  const { rec, g } = running("rematch", "You mate with the last move, vera_b offers a rematch, you accept and play on with the other colour", o, line.slice(0, -1));
  const detail = g.detail();
  g.join(null);
  g.play(must(line.at(-1)));
  g.result();
  const finished = g.finished(RAPID);
  g.server({ type: "rematchOffer", side: "w", ent: { w: 4_102_444_800, b: 4_102_444_800 } }, 3_000);
  // The ack comes when the new game exists.
  rec.now += 2_200;
  rec.wait("rematch:accept", { ref: o.ref });
  const accept = g.server({ type: "rematchAccept", side: "b", ent: { w: 4_102_444_800, b: 4_102_444_800 } }, 0);
  if (accept.ack) throw new Error("the accept is answered before the game exists");
  const started = g.server({ type: "rematchCreated", newRef: LIVE.rematchNext }, 120);
  rec.ack(must(started.ack), 5);
  rec.now += 400;
  const next: GameOptions = { ...o, ref: LIVE.rematchNext, me: "w", rematchOf: o.ref };
  const g2 = new Game(rec, next);
  const detail2 = g2.detail();
  g2.join(500);
  g2.line(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"], [2_000, 1_800]);
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished }, { ref: next.ref, detail: detail2, finished: null }] };
}

function arenaPairing(): Live {
  const arena = T.arenaBySlug("christmas-eve-arena");
  const byrne = gameByKey("fischer");
  const o: GameOptions = { ref: LIVE.arena, me: "b", against: PEOPLE.enjoyer, mode: "TOURNAMENT", pool: "blitz", tc: [arena.clock.initialSeconds, arena.clock.incrementSeconds], position: "byrne-fischer-1956", rated: true, arena };
  const rec = new Recorder("arena-pairing", "The Christmas Eve Arena: find a match, paired after 7 seconds, win from the Game of the Century, back with 2 points", `/tournaments/${arena.slug}`);
  const board = T.topBoard(arena);
  const slug = arena.slug;
  let version = T.versionOf(arena);
  const at = () => rec.now;
  rec.wait("tournament:watch", { slug }).ack({ ok: true, standingsVersion: version, liveCount: arena.liveGames, topBoard: board, me: { searching: null, inGameRef: null } }, LAG);
  rec.now += 1_500;
  const next = T.topBoard(arena, 10);
  rec.emit("tournament:top_board", { ...next, clocks: { ...next.clocks, at: at() }, slug, liveCount: arena.liveGames, at: at() });
  // Two other players finish a game.
  const [a, b] = [must(arena.rows[2]), must(arena.rows[5])];
  rec.now += 2_000;
  rec.emit("tournament:standings_delta", { slug, version: ++version, of: arena.rows.length, rows: [{ ...a, prevRank: a.rank, games: a.games + 1, score: a.score + 2, w: a.w + 1, streak: a.streak + 1, fire: a.streak + 1 >= 2 }, { ...b, prevRank: b.rank, games: b.games + 1, l: b.l + 1, streak: 0, fire: false }], at: at() });
  rec.now += 1_500;
  rec.wait("tournament:find_match", { slug }).ack({ ok: true, since: rec.now }, LAG);
  rec.now += 7_000;
  const label = `${positionName("byrne-fischer-1956")}, New York 1956`;
  rec.emit("tournament:paired", { slug, gameRef: o.ref, color: "b", opponent: T.personOf(T.seedOf(PEOPLE.enjoyer)), positionLabel: label, studyStartsAt: rec.now + 5_000, at: at() });
  rec.emit("tournament:game_started", { slug, gameRef: o.ref, whiteRef: PEOPLE.enjoyer.ref, blackRef: ME.ref, liveCount: arena.liveGames + 1, at: at() }, 30);
  rec.now += 5_000;
  const g = new Game(rec, o);
  const detail = g.detail();
  g.join(200).study().line(sansOf(byrne));
  const mine = must(arena.rows.find((r) => r.player.ref === ME.ref));
  const theirs = must(arena.rows.find((r) => r.player.ref === PEOPLE.enjoyer.ref));
  const rank = arena.rows.filter((r) => r.player.ref !== ME.ref && r.score >= 2).length + 1;
  g.result({ tournament: { sides: { w: { points: 0, fire: false, rank: theirs.rank }, b: { points: 2, fire: false, rank } }, of: arena.rows.length, endsAt: Date.parse(T.endsAtOf(arena)), arenaClosed: false } });
  rec.emit("tournament:game_ended", { slug, gameRef: o.ref, liveCount: arena.liveGames, at: at() }, 20);
  rec.emit("tournament:standings_delta", { slug, version: ++version, of: arena.rows.length, rows: [{ ...mine, rank, prevRank: mine.rank, games: 1, score: 2, w: 1, streak: 1, fire: false }, { ...theirs, prevRank: theirs.rank, games: theirs.games + 1, l: theirs.l + 1, streak: 0, fire: false }], at: at() }, 20);
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished: g.finished(byrne) }] };
}

/** The game whose review is still running in member-default, from "queued" to "done". */
function reviewProgress(): Live {
  const g = { ...gameByKey("pending-running"), status: "done" as const };
  const rec = new Recorder("review-progress", "The review of a game that is being analysed: queued, eight plies at a time, writing, done, new cards", `/review/${g.ref}`);
  analysis(rec, g, 900);
  rec.emit("bank:due_changed", { v: 1, bankDue: bankPage().counts.due, dueRaw: dueCards().length, total: CARDS.length, nextAt: "2026-12-25T08:00:00.000Z" }, 400);
  return { script: rec.script("name"), games: [] };
}

/** For screenshots: a middle game with both clocks running, the member to move, and nothing that disturbs the picture. */
export function middlegame(): Live {
  const line = sansOf(RAPID);
  const o: GameOptions = { ref: LIVE.middlegame, me: "b", against: PEOPLE.vera, mode: "ONLINE", pool: "rapid", tc: [600, 5], position: null, rated: true };
  const { rec, g } = running("live-middlegame", "A rapid game against vera_b after 12 moves, you to move; the script stops there", o, line.slice(0, 23), 9_000);
  const detail = g.detail();
  g.join(null);
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished: null }] };
}

/** A game between two other people: moves come one ply late, then White resigns. */
function watched(): Live {
  const line = sansOf(RAPID);
  const o: GameOptions = { ref: LIVE.watch, me: "w", watch: PEOPLE.lucena, against: PEOPLE.wannabe, mode: "ONLINE", pool: "rapid", tc: [600, 5], position: null, rated: true };
  const { rec, g } = running("spectate", "You watch lucena_now against gm_wannabe: eight more moves, then White resigns", o, line.slice(0, 22));
  const detail = g.detail();
  g.watch().line(line.slice(22, 30), [2_600, 1_900, 3_200]);
  g.server({ type: "resign", side: "w" }, 3_000);
  return { script: rec.script(), games: [{ ref: o.ref, detail, finished: null }] };
}

export const liveScripts = (): Live[] => [friendGame(), queueMatched(), queueNobody(), ...disconnect(), draw(), rematch(), arenaPairing(), reviewProgress(), middlegame(), watched()];
