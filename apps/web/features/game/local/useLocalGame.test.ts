// The local (bot) controller over a fake engine, an in-memory journal and mocked timers (phase-02 plan 5.3, T14,
// T15): the bot replies after its think delay, Hint twice, Undo, Resign → complete, draw answers, the flag, the
// page-hidden pause (owner Q6), resume from the newer of journal and snapshot, the pending complete, and the
// two-tab lock.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { CompleteBody, CompleteResponse, GameCreateInput } from "@repo/contracts/http/games";
import { INITIAL_FEN } from "@repo/game-core/constants";
import type { BotJournal } from "@repo/game-core/local/journal";
import { Chess } from "@repo/game-core/rules/chess";
import { snapshotOf, type GameRecord, type GameSnapshot } from "@repo/game-core/snapshot";
import { ApiError } from "@/lib/api/errors";
import type { BoardMove, Sq } from "@/components/board/types";
import type { EngineInitInfo, EngineProgress } from "@/features/engine/uci";
import { createTabLock, type ChannelLike, type LockMessage } from "./lock";
import { createLocalController, type LocalController } from "./useLocalGame";
import type { BotEngine } from "./useBotEngine";

const T = 1_700_000_000_000;
const REF = "cbot00000000000000000001";
const INFO: EngineInitInfo = { eloFloor: 1320, source: "origin", cached: true, bytes: 0, ms: 5 };

function snapshot(over: Partial<GameRecord> = {}, color: "w" | "b" = "w"): GameSnapshot {
  const human = { ref: "cuserwhite0000000000000001", name: "knightowl_88", avatarUrl: null, rating: 1184 };
  const record: GameRecord = {
    referenceId: REF,
    status: "IN_PROGRESS",
    mode: "BOT",
    rated: false,
    timeClass: "RAPID",
    startingFen: INITIAL_FEN,
    studySeconds: 0,
    moves: "",
    moveClocksMs: [],
    fen: null,
    initialTimeSeconds: 600,
    incrementSeconds: 0,
    whiteTimeMs: 600_000,
    blackTimeMs: 600_000,
    clockRunning: null,
    phase: "PLAYING",
    phaseEndsAt: null,
    lastMoveAt: T,
    endMethod: null,
    outcome: null,
    completedAt: null,
    updatedAt: T,
    botElo: 1400,
    meta: { rev: 0 },
    white: color === "w" ? human : null,
    black: color === "b" ? human : null,
    ...over,
  };
  return snapshotOf(record, { role: "player", color }, T);
}

const firstLegal = (fen: string) => {
  const m = new Chess(fen).moves({ verbose: true })[0]!;
  return `${m.from}${m.to}${m.promotion ?? ""}`;
};

const mv = (uci: string): BoardMove => {
  const promotion = uci[4] as BoardMove["promotion"];
  return promotion ? { from: uci.slice(0, 2) as Sq, to: uci.slice(2, 4) as Sq, promotion, uci } : { from: uci.slice(0, 2) as Sq, to: uci.slice(2, 4) as Sq, uci };
};

class Bus {
  members = new Set<ChannelLike>();
  channel(): ChannelLike {
    const ch: ChannelLike = {
      onmessage: null,
      postMessage: (m: LockMessage) => {
        for (const other of this.members) if (other !== ch) other.onmessage?.({ data: m });
      },
      close: () => this.members.delete(ch),
    };
    this.members.add(ch);
    return ch;
  }
}

interface Rig {
  ctl: LocalController;
  journal: Map<string, BotJournal>;
  checkpoints: { rev: number; mode: string; plies: number }[];
  completes: CompleteBody[];
  created: GameCreateInput[];
  /** The `onError` of each create (fails it, as a rejected POST /api/games would). */
  createFailed: ((err?: unknown) => void)[];
  tracked: { name: string; props: Record<string, unknown> }[];
  /** fix-r24 B: the phases of every local commit the telemetry observer saw ([prev, next]). */
  observed: [string, string][];
  engineCalls: { reply: number; best: number; evaluate: number };
  bus: Bus;
  /** The controller's engine-progress listeners (engine.onLoading). */
  loading: ((p: EngineProgress | null) => void)[];
  detach: () => void;
}

let t = T + 1_000;
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
async function advance(ms: number) {
  await settle();
  t += ms;
  mock.timers.tick(ms);
  await settle();
}

function rig(
  snap: GameSnapshot,
  opts: {
    journal?: Map<string, BotJournal>;
    bus?: Bus;
    replies?: string[];
    best?: string;
    evalCp?: number | null;
    complete?: (b: CompleteBody) => Promise<CompleteResponse>;
    attach?: boolean;
    fetchSnapshot?: (ref: string) => Promise<GameSnapshot | null>;
    navigationType?: string | null;
  } = {},
): Rig {
  const journal = opts.journal ?? new Map<string, BotJournal>();
  const bus = opts.bus ?? new Bus();
  const r: Omit<Rig, "ctl" | "detach"> = {
    journal,
    checkpoints: [],
    completes: [],
    created: [],
    createFailed: [],
    tracked: [],
    observed: [],
    engineCalls: { reply: 0, best: 0, evaluate: 0 },
    bus,
    loading: [],
  };
  const replies = [...(opts.replies ?? [])];
  const engine: BotEngine = {
    ready: async () => INFO,
    reply: async (state) => {
      r.engineCalls.reply++;
      return replies.shift() ?? firstLegal(state.fen);
    },
    best: async () => {
      r.engineCalls.best++;
      return opts.best ?? "g1f3";
    },
    evaluate: async () => {
      r.engineCalls.evaluate++;
      return opts.evalCp === undefined ? 0 : opts.evalCp;
    },
    newGame() {},
    retain: () => () => {},
    retry: async () => INFO,
    onLoading: (l) => {
      r.loading.push(l);
      return () => {
        r.loading.splice(r.loading.indexOf(l), 1);
      };
    },
  };
  let lockN = 0;
  const ctl = createLocalController(snap, {
    engine,
    createGame: (b, onError) => {
      r.created.push(b);
      r.createFailed.push(onError ?? (() => {}));
    },
    complete:
      opts.complete ??
      (async (b) => {
        r.completes.push(b);
        return { status: "COMPLETED", outcome: "DRAW", method: b.method, analysis: { status: "none", etaSec: null }, comparison: null };
      }),
    now: () => t,
    random: () => 0,
    journal: {
      read: (ref) => journal.get(ref) ?? null,
      write: (ref, j) => void journal.set(ref, structuredClone(j)),
      remove: (ref) => void journal.delete(ref),
    },
    checkpoint: (_ref, body, mode) => r.checkpoints.push({ rev: body.rev, mode, plies: body.moves.length }),
    lock: (ref, events) => createTabLock(ref, events, { channel: () => bus.channel(), now: () => t, id: () => `tab${++lockN}-${Math.random()}` }),
    dom: null,
    track: (name, props) => r.tracked.push({ name, props }),
    observe: (prev, next) => void r.observed.push([prev.state.phase, next.state.phase]),
    defer: (fn) => fn(),
    fetchSnapshot: opts.fetchSnapshot,
    navigationType: () => opts.navigationType ?? "navigate",
  });
  const detach = opts.attach === false ? () => {} : ctl.attach();
  return { ...r, ctl, detach };
}

const view = (ctl: LocalController) => ctl.store.getState();
const moves = (ctl: LocalController) => view(ctl).state.moves;

beforeEach(() => {
  t = T + 1_000;
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => {
  mock.timers.reset();
});

test("human move → the bot thinks, waits its delay, replies; journal after each ply", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"] });
  assert.equal(view(g.ctl).bot?.thinking, false);
  g.ctl.move(mv("e2e4"));
  assert.equal(moves(g.ctl), "e2e4");
  assert.equal(g.journal.get(REF)?.moves.length, 1);
  await settle();
  assert.equal(view(g.ctl).bot?.thinking, true);
  assert.equal(moves(g.ctl), "e2e4", "no reply before the think delay (450–850 ms)");
  await advance(500);
  assert.equal(moves(g.ctl), "e2e4 e7e5");
  assert.equal(view(g.ctl).bot?.thinking, false);
  assert.equal(view(g.ctl).state.clocks.run, "w", "clocks run after two plies");
  assert.equal(g.journal.get(REF)?.moves.length, 2);
  assert.equal(g.journal.get(REF)?.rev, 2);
  g.detach();
});

test("the bot moves first when the human plays Black, and an illegal engine answer falls back to a legal move", async () => {
  const g = rig(snapshot({}, "b"), { replies: ["e2e5"] });
  await advance(900);
  assert.equal(moves(g.ctl).split(" ").length, 1);
  assert.equal(view(g.ctl).state.turn, "b");
  g.detach();
});

test("Hint twice: piece, then arrow + SAN; a third press repeats uncounted; a move clears it", async () => {
  const g = rig(snapshot(), { best: "g1f3" });
  g.ctl.hint!();
  await settle();
  assert.equal(view(g.ctl).bot?.hint?.text, "Hint 1 of 2: look at your knight.");
  assert.equal(view(g.ctl).bot?.hint?.arrow, null);
  g.ctl.hint!();
  await settle();
  assert.equal(view(g.ctl).bot?.hint?.text, "Hint 2 of 2: play Nf3.");
  assert.deepEqual(view(g.ctl).bot?.hint?.arrow, { from: "g1", to: "f3", color: "#0369a1" });
  g.ctl.hint!();
  await settle();
  assert.equal(g.engineCalls.best, 1, "one search per position");
  assert.equal(g.ctl.peek().assists.hints, 2);
  assert.deepEqual(
    g.tracked.map((e) => [e.name, e.props.level]),
    [
      ["hint_used", 1],
      ["hint_used", 2],
    ],
  );
  assert.equal(g.journal.get(REF)?.assists.hints, 2);
  g.ctl.move(mv("g1f3"));
  assert.equal(view(g.ctl).bot?.hint, null);
  g.detach();
});

test("Hint pressed while viewing an earlier ply returns to the live position and shows the hint there", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"], best: "g1f3" });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  assert.equal(moves(g.ctl), "e2e4 e7e5");
  g.ctl.store.dispatch({ type: "view", ply: 1 });
  assert.equal(view(g.ctl).view, 1, "viewing 1.e4");
  g.ctl.hint!();
  assert.equal(view(g.ctl).view, null, "back to live at once");
  await settle();
  assert.equal(view(g.ctl).bot?.hint?.text, "Hint 1 of 2: look at your knight.");
  g.detach();
});

test("Undo on your turn takes back your move and the reply, with the numbered toast", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"] });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  assert.equal(moves(g.ctl), "e2e4 e7e5");
  const revBefore = g.ctl.peek().rev;
  g.ctl.undo!();
  assert.equal(moves(g.ctl), "");
  assert.equal(view(g.ctl).toast?.code, "took_back");
  assert.equal(view(g.ctl).toast?.params?.text, "Took back 1.e4 and 1…e5.");
  assert.equal(g.ctl.peek().assists.undos, 1);
  assert.ok(g.ctl.peek().rev > revBefore, "rev increments on undo");
  assert.deepEqual(g.tracked.map((e) => e.name), ["undo_used"]);
  await advance(900);
  assert.equal(moves(g.ctl), "", "the bot does not move on your turn");
  g.detach();
});

test("Undo while the bot thinks takes back only your move and cancels the search", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"] });
  g.ctl.move(mv("e2e4"));
  await settle();
  assert.equal(view(g.ctl).bot?.thinking, true);
  g.ctl.undo!();
  assert.equal(moves(g.ctl), "");
  assert.equal(view(g.ctl).bot?.thinking, false);
  await advance(900);
  assert.equal(moves(g.ctl), "", "the cancelled reply is dropped");
  g.detach();
});

test("Resign ends the game and completes once; success removes the journal", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"] });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  g.ctl.resign();
  assert.equal(view(g.ctl).state.phase, "ended");
  assert.equal(view(g.ctl).state.result?.method, "resignation");
  assert.equal(view(g.ctl).state.result?.winner, "b");
  await settle();
  assert.equal(g.completes.length, 1);
  assert.deepEqual(g.completes[0]!.moves, ["e2e4", "e7e5"]);
  assert.equal(g.completes[0]!.result, "b");
  // fix-r10: kept, marked answered (a reload already waiting for its document may get a render from before the end;
  // this journal is then its only copy of it). The layout's flush or the next render of the ended game removes it.
  assert.equal(g.journal.get(REF)?.completeAcked, true);
  assert.equal(g.journal.get(REF)?.pendingComplete?.method, "resignation");
  g.ctl.resign();
  g.ctl.move(mv("d2d4"));
  await settle();
  assert.equal(g.completes.length, 1);
  g.detach();
});

// fix-r24 B (production, consent accepted): resigning a bot game sent `resign_opened` and nothing after it. The live
// controller's resign is a `confirmResign` dispatch the telemetry observer reports; the bot controller commits its own
// state, so neither `resign_confirmed` nor the end (`game_over_viewed`, from the observer's ended transition) was sent.
test("fix-r24 B: a bot resignation reports resign_confirmed once and the ended transition to the telemetry observer", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"] });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  g.tracked.length = 0;
  g.observed.length = 0;
  g.ctl.resign();
  assert.deepEqual(g.tracked, [{ name: "resign_confirmed", props: { ply: 2 } }]);
  assert.deepEqual(g.observed.filter(([a, b]) => a !== "ended" && b === "ended"), [["playing", "ended"]]);
  g.ctl.resign(); // after the end: nothing more
  await settle();
  assert.equal(g.tracked.filter((e) => e.name === "resign_confirmed").length, 1);
  g.detach();
});

test("a complete that keeps failing stays in the journal as pendingComplete; a final refusal drops it", async () => {
  const transient = rig(snapshot(), {
    complete: async () => {
      throw new ApiError({ status: 503, code: "unavailable" });
    },
  });
  transient.ctl.abort();
  await settle();
  assert.equal(transient.journal.get(REF)?.pendingComplete?.result, "aborted");
  transient.detach();

  const refused = rig(snapshot(), {
    complete: async () => {
      throw new ApiError({ status: 422, code: "illegal_moves" });
    },
  });
  refused.ctl.abort();
  await settle();
  assert.equal(refused.journal.has(REF), false);
  refused.detach();
});

test("checkmate by the human completes with method checkmate (fool's mate reversed)", async () => {
  const g = rig(snapshot({}, "b"), { replies: ["f2f3", "g2g4"] });
  await advance(900);
  g.ctl.move(mv("e7e5"));
  await advance(900);
  g.ctl.move(mv("d8h4"));
  assert.equal(view(g.ctl).state.result?.method, "checkmate");
  await settle();
  assert.equal(g.completes[0]?.method, "checkmate");
  assert.equal(g.completes[0]?.result, "b");
  g.detach();
});

test("the bot answers a draw offer after its delay: declined below 60 plies (toast + cooldown)", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"], evalCp: 0 });
  g.ctl.offerDraw();
  assert.equal(view(g.ctl).state.drawOffer, null, "offers need two plies");
  g.ctl.move(mv("e2e4"));
  await advance(900);
  g.ctl.offerDraw();
  assert.equal(view(g.ctl).state.drawOffer?.by, "w");
  await advance(1_400);
  assert.equal(view(g.ctl).state.drawOffer?.by, "w", "answer after 1.5–2.5 s");
  await advance(200);
  assert.equal(view(g.ctl).state.drawOffer, null);
  assert.equal(view(g.ctl).toast?.code, "engine_declined_draw");
  assert.equal(view(g.ctl).state.canOfferAtPly.w, 2 + 4);
  g.ctl.offerDraw();
  assert.equal(view(g.ctl).toast?.code, "draw_cooldown");
  g.detach();
});

// fix-r3 (staging 2026-12-04 minor 9): an offer at move 11 showed nothing within 2 s. The offer is acknowledged at once,
// and an offer the engine's own move declines (the machine's implicit decline) says so at once instead of nothing.
test("a draw offer is acknowledged at once; the engine's move declines it with the same message as an answer", async () => {
  const g = rig(snapshot(), { replies: ["e7e5", "g8f6"], evalCp: 0 });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  g.ctl.offerDraw();
  assert.equal(view(g.ctl).state.drawOffer?.by, "w");
  assert.equal(view(g.ctl).toast?.code, "engine_draw_offered", "acknowledged at once");
  // the member moves on; the engine answers the move (900 ms) before the offer's answer (1.5–2.5 s)
  g.ctl.move(mv("d2d4"));
  await advance(900);
  assert.equal(view(g.ctl).state.drawOffer, null, "the engine's move declined the offer");
  assert.equal(view(g.ctl).toast?.code, "engine_declined_draw", "and it says so at once");
  assert.equal(view(g.ctl).toast?.params?.canOfferAtPly, view(g.ctl).state.canOfferAtPly.w);
  await advance(2_000);
  assert.equal(view(g.ctl).toast?.code, "engine_declined_draw", "the late answer adds nothing");
  g.detach();
});

function quietLine(plies: number): string[] {
  // A deterministic line of `plies` moves with no ending and no repetition.
  for (let seed = 1; seed < 500; seed++) {
    const c = new Chess();
    let s = seed;
    const out: string[] = [];
    while (out.length < plies) {
      const legal = c.moves({ verbose: true });
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const m = legal[s % legal.length]!;
      c.move(m);
      if (c.isGameOver() || c.isThreefoldRepetition() || c.isCheck()) break;
      out.push(`${m.from}${m.to}${m.promotion ?? ""}`);
    }
    if (out.length === plies && c.turn() === "w") return out;
  }
  throw new Error("no quiet line");
}

test("the bot accepts a draw at ≥ 60 plies with a level evaluation", async () => {
  const line = quietLine(60);
  const journal = new Map<string, BotJournal>([[REF, { v: 1, rev: 60, moves: line, clocksMs: [], startedAt: T, assists: { hints: 0, undos: 0 }, updatedAt: T }]]);
  const g = rig(snapshot(), { journal, evalCp: 12 });
  assert.equal(moves(g.ctl).split(" ").length, 60);
  g.ctl.offerDraw();
  await advance(2_000);
  assert.equal(view(g.ctl).state.result?.method, "agreement");
  await settle();
  assert.equal(g.completes[0]?.result, "draw");
  g.detach();
});

test("the human's clock flags: timeout, complete sent", async () => {
  const snap = snapshot({ moves: "e2e4 e7e5", moveClocksMs: [600_000, 600_000], whiteTimeMs: 1_000, clockRunning: "WHITE" } as Partial<GameRecord>);
  const g = rig(snap);
  assert.equal(view(g.ctl).state.clocks.run, "w");
  await advance(1_100);
  assert.equal(view(g.ctl).state.result?.method, "timeout");
  assert.equal(view(g.ctl).state.result?.winner, "b");
  await settle();
  assert.equal(g.completes[0]?.method, "timeout");
  g.detach();
});

test("page hidden on your turn pauses your clock; the bot never moves while hidden; beacons on hide", async () => {
  const g = rig(snapshot(), { replies: ["e7e5", "b8c6"] });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  const before = view(g.ctl).state.clocks;
  g.ctl.setHidden(true);
  assert.equal(g.checkpoints.at(-1)?.mode, "beacon");
  await advance(60_000);
  g.ctl.setHidden(false);
  const c = view(g.ctl).state.clocks;
  const remaining = c.w - (t - c.at);
  assert.ok(Math.abs(remaining - (before.w - (t - 60_000 - before.at))) < 5, "the hidden minute was not charged");

  g.ctl.move(mv("g1f3"));
  await settle();
  g.ctl.setHidden(true);
  await advance(5_000);
  assert.equal(moves(g.ctl), "e2e4 e7e5 g1f3", "no bot move while hidden");
  const botClock = view(g.ctl).state.clocks;
  g.ctl.setHidden(false);
  const shifted = view(g.ctl).state.clocks;
  assert.equal(shifted.at - botClock.at, 5_000, "the bot's clock is not charged for the hidden time");
  await advance(900);
  assert.equal(moves(g.ctl), "e2e4 e7e5 g1f3 b8c6");
  g.detach();
});

test("regression: staging m17 — hiding the page journals the running clock, and a reload resumes it (no time given back)", async () => {
  const g = rig(snapshot(), { replies: ["e7e5"] });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  assert.equal(moves(g.ctl), "e2e4 e7e5");
  await advance(9_000); // White thinks 9 s on a running clock
  const live = view(g.ctl).state.clocks;
  const expected = live.w - (t - live.at);
  g.ctl.setHidden(true);
  const j = g.journal.get(REF);
  assert.equal(j?.running?.side, "w");
  assert.equal(j?.running?.ply, 2);
  assert.ok(Math.abs((j?.running?.ms ?? 0) - expected) < 5, "the journal holds the clock as of the hide");
  g.detach();
  await advance(20_000); // the reload takes a while: not charged (owner Q6)
  const again = rig(snapshot(), { journal: g.journal });
  const c = view(again.ctl).state.clocks;
  assert.equal(c.run, "w");
  assert.ok(Math.abs(c.w - (j?.running?.ms ?? 0)) < 5, `resumed at ${c.w}, not the last move's clock`);
  again.detach();
});

test("regression: staging m17 (round 2) — the hide's checkpoint makes the server as new as the journal; the reload still resumes the running clock", async () => {
  // 15+10: the first two plies start the clocks, White thinks 9 s, the page reloads. The hide sends the line to the
  // server (beacon), so the next page's snapshot has the journal's rev: round 1 then took the snapshot (rev not newer)
  // and the clock went back to the last move's value plus the increment (14:52 → 15:11 on dev).
  const tc = { initialTimeSeconds: 900, incrementSeconds: 10, whiteTimeMs: 900_000, blackTimeMs: 900_000 } as Partial<GameRecord>;
  const g = rig(snapshot(tc), { replies: ["e7e5"] });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  assert.equal(moves(g.ctl), "e2e4 e7e5");
  await advance(9_000);
  const live = view(g.ctl).state.clocks;
  const shown = live.w - (t - live.at);
  const atMove = live.w; // what a snapshot of the checkpoint holds: White's clock after the last move
  g.ctl.setHidden(true);
  const j = g.journal.get(REF)!;
  assert.ok(g.checkpoints.some((c) => c.mode === "beacon" && c.rev === j.rev), "the hide sent the journal's line to the server");
  g.detach();
  await advance(20_000);
  const server = snapshot({ ...tc, moves: "e2e4 e7e5", whiteTimeMs: atMove, clockRunning: "WHITE", lastMoveAt: t - 20_000, meta: { rev: j.rev } } as Partial<GameRecord>);
  const again = rig(server, { journal: g.journal });
  const c = view(again.ctl).state.clocks;
  assert.equal(c.run, "w");
  assert.ok(c.w <= shown + 5, `resumed at ${c.w} ms; the clock showed ${shown} ms before the reload (it must never go up)`);
  again.detach();
});

test("checkpoints: a keepalive fetch every 10 plies; none when nothing changed", async () => {
  const g = rig(snapshot());
  for (let i = 0; i < 5; i++) {
    const fen = view(g.ctl).state.fen;
    g.ctl.move(mv(firstLegal(fen)));
    await advance(900);
  }
  assert.deepEqual(g.checkpoints, [{ rev: 10, mode: "fetch", plies: 10 }]);
  g.detach();
  // detach sends a beacon only when there is something new
  assert.equal(g.checkpoints.length, 1);
});

test("resume: a newer journal wins (reload resumes at the same ply); an older one is replaced by the snapshot", async () => {
  const journal = new Map<string, BotJournal>([
    [REF, { v: 1, rev: 4, moves: ["e2e4", "e7e5", "g1f3", "b8c6"], clocksMs: [600000, 600000, 598000, 597000], startedAt: T, assists: { hints: 2, undos: 1 }, updatedAt: T }],
  ]);
  const g = rig(snapshot(), { journal });
  assert.equal(moves(g.ctl), "e2e4 e7e5 g1f3 b8c6");
  assert.deepEqual(g.ctl.peek().assists, { hints: 2, undos: 1 });
  assert.equal(g.checkpoints[0]?.rev, 4, "the server is told about the newer line at once");
  g.detach();

  const older = new Map<string, BotJournal>([[REF, { v: 1, rev: 1, moves: ["d2d4"], clocksMs: [600000], startedAt: T, assists: { hints: 0, undos: 0 }, updatedAt: T }]]);
  const snap = snapshotOf(
    { ...(snapshotRecord()), moves: "e2e4 e7e5", moveClocksMs: [600_000, 600_000], meta: { rev: 3 } } as GameRecord,
    { role: "player", color: "w" },
    T,
  );
  const h = rig(snap, { journal: older });
  assert.equal(moves(h.ctl), "e2e4 e7e5");
  assert.equal(older.get(REF)?.rev, 3, "the stale journal is overwritten");
  h.detach();
});

// fix-r6 (staging m3: after a reload the bot clock showed the server's older checkpoint, up to 20 s higher, for
// 80–300 ms, then dropped): the clocks are "pending" (digits hidden) from the first render until resume() ran.
test("regression: staging m3 — bot clocks stay pending (no digits) until the journal resumed, then show the journal's clocks", async () => {
  const journal = new Map<string, BotJournal>([
    [REF, { v: 1, rev: 4, moves: ["e2e4", "e7e5", "g1f3", "b8c6"], clocksMs: [600000, 600000, 590000, 580000], startedAt: T, assists: { hints: 0, undos: 0 }, updatedAt: T }],
  ]);
  const snap = snapshotOf({ ...snapshotRecord(), moves: "e2e4 e7e5", moveClocksMs: [600_000, 600_000], clockRunning: "w", meta: { rev: 2 } } as GameRecord, { role: "player", color: "w" }, T);
  const g = rig(snap, { journal, attach: false });
  assert.equal(view(g.ctl).bot?.clocksPending, true, "server render and hydration: the checkpoint's clocks are not shown");
  const { CLOCK_PENDING_TEXT, clockSourceFor } = await import("../clock/clockStore");
  assert.equal(clockSourceFor(g.ctl).initial("w").pending, true);
  // fix-r7 (staging run 9): the chip's TEXT holds no digits either (round 6 coloured the checkpoint's "10:00"
  // transparent, and the text still read the higher value until resume()).
  for (const side of ["w", "b"] as const) {
    assert.equal(clockSourceFor(g.ctl).initial(side).text, CLOCK_PENDING_TEXT, `${side}: no checkpoint digits before resume()`);
    assert.doesNotMatch(clockSourceFor(g.ctl).get(side).text, /\d/);
  }
  const detach = g.ctl.attach();
  assert.equal(view(g.ctl).bot?.clocksPending, false, "resumed: the real clocks show");
  assert.equal(view(g.ctl).state.clocks.w, 590_000, "the journal's clock, lower than the checkpoint's 600 000");
  detach();

  const ended = rig(snapshotOf({ ...snapshotRecord(), status: "COMPLETED", phase: "ENDED", endMethod: "RESIGNATION", outcome: "BLACK", completedAt: T } as GameRecord, { role: "player", color: "w" }, T), { attach: false });
  assert.notEqual(ended.ctl.store.getState().bot?.clocksPending, true, "a finished game shows its stored clocks at once");
});

function snapshotRecord(): GameRecord {
  return {
    referenceId: REF,
    status: "IN_PROGRESS",
    mode: "BOT",
    rated: false,
    timeClass: "RAPID",
    startingFen: INITIAL_FEN,
    studySeconds: 0,
    moves: "",
    moveClocksMs: [],
    fen: null,
    initialTimeSeconds: 600,
    incrementSeconds: 0,
    whiteTimeMs: 600_000,
    blackTimeMs: 600_000,
    clockRunning: null,
    phase: "PLAYING",
    phaseEndsAt: null,
    lastMoveAt: T,
    endMethod: null,
    outcome: null,
    completedAt: null,
    updatedAt: T,
    botElo: 1400,
    meta: { rev: 0 },
    white: { ref: "cuserwhite0000000000000001", name: "knightowl_88", avatarUrl: null, rating: 1184 },
    black: null,
  };
}

test("resume: a journal with a pending complete shows the result and re-sends it; an ended snapshot drops the journal", async () => {
  const body = { rev: 3, moves: ["e2e4"], clocksMs: [600000], result: "b" as const, method: "resignation" as const, assists: { hints: 0, undos: 0 }, endedAtClient: T };
  const journal = new Map<string, BotJournal>([[REF, { v: 1, rev: 3, moves: ["e2e4"], clocksMs: [600000], startedAt: T, assists: { hints: 0, undos: 0 }, updatedAt: T, pendingComplete: body }]]);
  const g = rig(snapshot(), { journal });
  assert.equal(view(g.ctl).state.phase, "ended");
  assert.equal(view(g.ctl).state.result?.method, "resignation");
  await settle();
  assert.equal(g.completes.length, 1);
  assert.equal(journal.get(REF)?.completeAcked, true, "answered: kept, marked");
  g.detach();

  const ended = snapshot({ status: "COMPLETED", phase: "ENDED", endMethod: "RESIGNATION", outcome: "BLACK", completedAt: T, moves: "e2e4" } as Partial<GameRecord>);
  const stale = new Map<string, BotJournal>([[REF, { v: 1, rev: 9, moves: ["d2d4"], clocksMs: [600000], startedAt: T, assists: { hints: 0, undos: 0 }, updatedAt: T }]]);
  const h = rig(ended, { journal: stale });
  assert.equal(view(h.ctl).state.phase, "ended");
  assert.equal(stale.has(REF), false);
  await advance(2_000);
  assert.equal(h.engineCalls.reply, 0);
  assert.equal(h.completes.length, 0);
  h.detach();
});

test("two tabs: the newer tab takes the game; 'Use this tab' takes it back and reloads the newer journal", async () => {
  const bus = new Bus();
  const journal = new Map<string, BotJournal>();
  const a = rig(snapshot(), { bus, journal, replies: ["e7e5"] });
  a.ctl.move(mv("e2e4"));
  await settle();
  t += 10;
  const b = rig(snapshot(), { bus, journal, replies: ["e7e5", "b8c6"] });
  assert.equal(view(a.ctl).bot?.otherTab, true);
  assert.equal(view(a.ctl).bot?.thinking, false, "the old tab stops its engine");
  assert.equal(moves(b.ctl), "e2e4", "the new tab resumed from the journal");
  await advance(900);
  assert.equal(moves(b.ctl), "e2e4 e7e5");
  assert.equal(moves(a.ctl), "e2e4", "the passive tab never moves");
  a.ctl.move(mv("g1f3"));
  assert.equal(moves(a.ctl), "e2e4");

  a.ctl.sync(); // "Use this tab"
  assert.equal(view(a.ctl).bot?.otherTab, false);
  assert.equal(view(b.ctl).bot?.otherTab, true);
  assert.equal(moves(a.ctl), "e2e4 e7e5");
  a.ctl.move(mv("g1f3"));
  assert.equal(moves(a.ctl), "e2e4 e7e5 g1f3");
  a.detach();
  b.detach();
});

test("engine failure shows the engine error; Try again (sync) retries and the bot moves", async () => {
  let fail = true;
  const g = rig(snapshot({}, "b"), { attach: false });
  const ctl = createLocalController(snapshot({}, "b"), {
    engine: {
      ready: async () => {
        if (fail) throw new Error("wasm blocked");
        return INFO;
      },
      reply: async (s) => {
        if (fail) throw new Error("wasm blocked");
        return firstLegal(s.fen);
      },
      best: async () => "e7e5",
      evaluate: async () => 0,
      newGame() {},
      retain: () => () => {},
      retry: async () => {
        fail = false;
        return INFO;
      },
      onLoading: () => () => {},
    },
    createGame: () => {},
    complete: async () => ({ status: "COMPLETED", outcome: "DRAW", method: "agreement", analysis: { status: "none", etaSec: null }, comparison: null }),
    now: () => t,
    random: () => 0,
    journal: { read: () => null, write: () => {}, remove: () => {} },
    checkpoint: () => {},
    lock: (ref, events) => createTabLock(ref, events, { channel: () => g.bus.channel(), now: () => t, id: () => "x" }),
    dom: null,
    track: () => {},
    defer: (fn) => fn(),
  });
  const detach = ctl.attach();
  await settle();
  assert.equal(ctl.store.getState().bot?.engineError, true);
  ctl.sync();
  await settle();
  await advance(900);
  assert.equal(ctl.store.getState().bot?.engineError, false);
  assert.equal(ctl.store.getState().state.moves.split(" ").length, 1);
  detach();
});

test("Rematch and Restart create a new bot game from this one (colours handled by the server); one create at a time with a busy state", () => {
  const g = rig(snapshot({ initialTimeSeconds: 180, incrementSeconds: 2 } as Partial<GameRecord>));
  g.ctl.offerRematch();
  // regression: staging m13 — the create is visible while in flight, and a second press does not start another game.
  assert.equal(view(g.ctl).bot?.creating, "rematch");
  g.ctl.restart!();
  assert.equal(g.created.length, 1, "Restart waits while the rematch is being created");
  g.createFailed[0]!(); // the rematch failed: the buttons come back
  assert.equal(view(g.ctl).bot?.creating, null);
  g.ctl.restart!();
  assert.equal(view(g.ctl).bot?.creating, "restart");
  assert.deepEqual(g.created, [
    { mode: "BOT", parentGameRef: REF, reason: "rematch", tc: { initialSeconds: 180, incrementSeconds: 2 } },
    { mode: "BOT", parentGameRef: REF, reason: "restart", tc: { initialSeconds: 180, incrementSeconds: 2 } },
  ]);
  g.detach();
});

// A slow network is not an engine failure: while the engine files download, the bot game says so ("Loading the
// engine… N %") and never shows the engine error; the listener goes with the controller.
test("engine download progress shows as loading, never as the engine error; detach unsubscribes", async () => {
  const g = rig(snapshot({}, "w"));
  await settle();
  assert.equal(g.loading.length, 1, "the controller listens to the engine's download");
  g.loading[0]!({ loaded: 1_000_000, total: 7_300_000 });
  assert.deepEqual(g.ctl.store.getState().bot?.engineLoading, { loaded: 1_000_000, total: 7_300_000 });
  assert.equal(g.ctl.store.getState().bot?.engineError, false);
  g.loading[0]!(null); // the files are in
  assert.equal(g.ctl.store.getState().bot?.engineLoading ?? null, null);
  g.detach();
  assert.equal(g.loading.length, 0);
});

// ── fix-r10: the reconcile step (staging e3085453: 2 of 17 resign-then-reload tries stayed "in progress") ──

const endedSnap = () =>
  snapshot({ status: "COMPLETED", phase: "ENDED", endMethod: "RESIGNATION", outcome: "BLACK", completedAt: T, moves: "e2e4" } as Partial<GameRecord>);

test("reconcile: a reload rendered from before the end, with no journal, shows the server's ended game", async () => {
  let asked = 0;
  const g = rig(snapshot(), {
    navigationType: "reload",
    fetchSnapshot: async () => {
      asked++;
      return endedSnap();
    },
  });
  await settle();
  assert.equal(asked, 1, "asked once on mount");
  assert.equal(view(g.ctl).state.phase, "ended");
  assert.equal(view(g.ctl).state.result?.method, "resignation");
  assert.equal(g.journal.has(REF), false);
  await advance(3_000);
  assert.equal(g.engineCalls.reply, 0, "the engine never plays on an ended game");
  g.detach();
});

test("reconcile: a reload shows the server's newer position; an ordinary navigation does not ask", async () => {
  const newer = snapshot({ moves: "e2e4 e7e5", meta: { rev: 7 } } as Partial<GameRecord>);
  const g = rig(snapshot(), { navigationType: "reload", fetchSnapshot: async () => newer });
  await settle();
  assert.equal(moves(g.ctl), "e2e4 e7e5");
  g.detach();

  let asked = 0;
  const h = rig(snapshot(), {
    fetchSnapshot: async () => {
      asked++;
      return endedSnap();
    },
  });
  await settle();
  assert.equal(asked, 0);
  assert.notEqual(view(h.ctl).state.phase, "ended");
  h.detach();
});

test("reconcile: a refused Restart takes the server's state, so the next press acts on the real game", async () => {
  let server = snapshot();
  const g = rig(snapshot(), { fetchSnapshot: async () => server });
  g.ctl.move(mv("e2e4"));
  await advance(900);
  server = endedSnap();
  g.ctl.restart!();
  assert.equal(g.created.length, 1);
  g.createFailed[0]!();
  await settle();
  assert.equal(view(g.ctl).state.phase, "ended", "the server's end is shown after the refusal");
  assert.equal(view(g.ctl).bot?.creating ?? null, null, "the button is free again");
  g.ctl.restart!();
  assert.equal(g.created.length, 2, "the next press sends again");
  g.detach();
});

// fix-r11 item 3 (staging 380c3cda: Restart did nothing visible on a 429): the refusal is kept for the screen (the
// rate-limit row or the error line), the buttons are free again, and the next press clears it and sends again.
test("a refused Restart keeps the refusal for the screen; the next press clears it and sends again", async () => {
  const g = rig(snapshot());
  g.ctl.move(mv("e2e4"));
  await advance(900);
  g.ctl.resign();
  await settle();
  g.ctl.restart!();
  const refusal = new ApiError({ status: 429, code: "rate_limited", retryAfterSec: 200 });
  g.createFailed[0]!(refusal);
  await settle();
  assert.equal(view(g.ctl).bot?.creating ?? null, null, "the buttons are free");
  assert.equal(view(g.ctl).bot?.createError, refusal, "the screen shows the wait");
  g.ctl.restart!();
  assert.equal(g.created.length, 2, "the next press sends again");
  assert.equal(view(g.ctl).bot?.createError ?? null, null, "and clears the refusal");
  g.detach();
});
