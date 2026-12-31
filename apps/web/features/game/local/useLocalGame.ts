"use client";

// The local (bot) controller (phase-02 plan 5.3, 5.2.6, 8.13–8.15; WP-G's GameController contract in
// features/game/controller.ts). Bot games run entirely in the browser and never touch the socket server:
//
// - rules, clocks and endings: the game-core local runner (`@repo/game-core/local/runner`), fed with Date.now()
//   (the same clock base `serverNow()` gives the screen); clocks start after two plies;
// - the bot: the tab's Stockfish worker through useBotEngine (ladder rung per Elo, seeded weakening layer, 3 s
//   cap), then the think delay of plan 8.15; it never moves while the page is hidden;
// - Hint (twice: piece, then arrow + SAN), Undo (your move and the reply, or only yours while the bot thinks),
//   Resign, Abort (< 2 plies), draw offers answered by the draw policy, Rematch and Restart (new game via
//   POST /api/games);
// - persistence: the journal after every change, checkpoints (beacon on hide, keepalive fetch every 10 plies),
//   resume from the newer of the journal and the server snapshot, `complete` with retries and the pending queue;
// - one tab at a time (lock.ts) and the human's clock paused while the page is hidden (owner Q6).
//
// The screen reads only `store`; UI-only state (selection, history view, resign popover, toasts) is dispatched by
// the screen itself. Methods never throw.
//
// P8 (phase-08 D8-8, §8.5; legend practice, `snapshot.legend` set): the study phase (moves locked, the bot waits;
// "I'm Ready" or the timeout starts play), Hint/Takeback as opt-in assists (`setAssists`), Rematch/Restart as
// `LEGEND_BOT` creates, and the PLAY-4 reveal handed to the legend teaser (features/legend-practice/legend-slots).

import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { gamePath } from "@/lib/api/queries/games";
import { useEffect, useState } from "react";
import type { CompleteBody, CompleteResponse, GameCreateInput } from "@repo/contracts/http/games";
import { remainingRaw } from "@repo/game-core/clock/clock";
import { absPly, reduceClient, type BotView, type ClientGame, type ToastCode } from "@repo/game-core/client/reducer";
import { CHECKPOINT_PLIES, DRAW_COOLDOWN_PLIES, FLAG_TIMER_SLACK_MS } from "@repo/game-core/constants";
import { FALLBACK_BOT_ELO } from "@repo/game-core/bot/strength";
import { botAcceptsDraw, botThinkDelayMs, canOfferDrawToBot, drawAnswerDelayMs } from "@repo/game-core/local/drawPolicy";
import { chooseResume, type BotJournal } from "@repo/game-core/local/journal";
import * as runner from "@repo/game-core/local/runner";
import type { LocalGame } from "@repo/game-core/local/runner";
import { otherSide, type GameState, type Side } from "@repo/game-core/machine/types";
import { Chess, splitMoves } from "@repo/game-core/rules/chess";
import type { GameSnapshot } from "@repo/game-core/snapshot";
import type { BoardMove } from "@/components/board/types";
import { useCompleteBotGame, useCreateBotGame } from "@/lib/api/mutations/games";
import { legendRevealStore, legendOf } from "@/features/legend-practice/legend-slots";
import { trackGame } from "@/lib/analytics/game-events";
import { createGameStore, type GameStore } from "../store";
import { withTelemetry } from "../telemetryLazy";
import { createInertController, type GameController } from "../controller";
import { HintCache, nextHint, tookBackText } from "./hints";
import { createTabLock, type TabLock } from "./lock";
import { isFinalCompleteError, markCompleteInFlight, ownPendingComplete } from "./pendingCompletes";
import { afterHydration } from "./afterHydration";
import { clearResumeGuard } from "./resume-guard";
import { readJournal, removeJournal, sendCheckpoint, writeJournal } from "./persist";
import { useBotEngine, type BotEngine } from "./useBotEngine";

export interface LocalControllerDeps {
  engine: BotEngine;
  /** POST /api/games for a rematch / restart; navigates to the new game on success; `onError` with the refusal. */
  createGame(body: GameCreateInput, onError?: (err: unknown) => void): void;
  /** POST /api/games/<ref>/complete with the 1 s / 4 s / 15 s retries. */
  complete(body: CompleteBody): Promise<CompleteResponse>;
  now(): number;
  random(): number;
  /** Persistence and the tab lock (fakes in unit tests). */
  journal?: {
    read(ref: string): BotJournal | null;
    write(ref: string, j: BotJournal): void;
    remove(ref: string): void;
  };
  checkpoint?(ref: string, body: ReturnType<typeof runner.checkpointBody>, mode: "beacon" | "fetch"): void;
  lock?(ref: string, events: { onLost(): void }): TabLock;
  /** Document hooks (visibility, pagehide, online); null in tests that drive them by hand. */
  dom?: LocalDom | null;
  track?: typeof trackGame<"hint_used" | "undo_used" | "resign_confirmed">;
  /**
   * fix-r24 B: the game telemetry observer of a local commit (the bot controller writes the store directly, not through
   * `dispatch`, so ../telemetry.ts never saw its transitions: no `game_over_viewed` for a bot game). Default: the lazy
   * telemetry chunk's `observeLocal`.
   */
  observe?(prev: ClientGame, next: ClientGame): void;
  /**
   * Runs the start of attach() (resume, engine, bot). The browser default (afterHydration.ts) waits for the next
   * frame plus a task, so the first store writes land after hydration has finished (an early write while parts of the
   * screen are still hydrating shows up as a hydration mismatch), or for a short timer when no frame comes (a page
   * that gets no frames must still resume). Tests pass `(fn) => fn()`.
   */
  defer?(fn: () => void): void;
  /**
   * fix-r10: the server's current snapshot of this game (GET /api/games/<ref>), for the reconcile step: after a reload or
   * a Back/Forward the page's own render can be older than the server (a write that landed after the render was read),
   * and a rejected write means the server knows something this page does not. Null: unknown (no reconcile).
   */
  fetchSnapshot?(ref: string): Promise<GameSnapshot | null>;
  /** The document's navigation type ("navigate" | "reload" | "back_forward"); the browser's by default. */
  navigationType?(): string | null;
}

export interface LocalDom {
  hidden(): boolean;
  on(event: "visibilitychange" | "pagehide" | "online", fn: () => void): () => void;
}

export interface LocalController extends GameController {
  /** Binds timers, listeners, the tab lock and the engine; returns the unbind (React effect shape). */
  attach(): () => void;
  /** P8 legend games: Hint (H) and Takeback (U) work only once the member turned the assists on (D8-8). */
  setAssists(on: boolean): void;
  assistsOn(): boolean;
  /** Tests: the runner state. */
  peek(): LocalGame;
  /** Tests and the visibility listener: page hidden / shown. */
  setHidden(hidden: boolean): void;
}

const browserDom: LocalDom = {
  hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  on(event, fn) {
    const target: EventTarget = event === "visibilitychange" ? document : window;
    target.addEventListener(event, fn);
    return () => target.removeEventListener(event, fn);
  },
};

const plyCount = (g: LocalGame) => splitMoves(g.state.moves).length;

/** How long a Rematch / Restart create may stay unanswered before a press sends again (the API's own budget is 15 s). */
const CREATE_STALE_MS = 20_000;

/** fix-r10: the resume breadcrumb on <html data-rc-resume> (not on production builds). */
function noteResume(value: string): void {
  if (typeof document === "undefined" || process.env.NEXT_PUBLIC_APP_ENV === "production") return;
  document.documentElement.setAttribute("data-rc-resume", value);
}

function browserNavigationType(): string | null {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav?.type ?? null;
  } catch {
    return null;
  }
}

/** Rebuilds an ended game from a journal's pending complete (the other tab or a crash ended it). */
function endedFromComplete(g: LocalGame, body: NonNullable<BotJournal["pendingComplete"]>, now: number): LocalGame {
  const winner: Side | null = body.result === "w" || body.result === "b" ? body.result : null;
  const c = g.state.clocks;
  const result: NonNullable<GameState["result"]> = {
    winner,
    method: body.method,
    ply: g.state.startPly + plyCount(g),
    endedAt: body.endedAtClient || now,
  };
  if (body.method === "aborted") result.abortedBy = g.human;
  return {
    ...g,
    ended: true,
    paused: null,
    state: { ...g.state, phase: "ended", clocks: { ...c, run: null, at: now }, drawOffer: null, result },
  };
}

/** Shifts the running clock's reference time (the bot's clock while the page was hidden). */
function shiftClock(g: LocalGame, ms: number): LocalGame {
  const c = g.state.clocks;
  if (!c.run || ms <= 0) return g;
  return { ...g, state: { ...g.state, clocks: { ...c, at: c.at + ms } } };
}

function legalMoveCount(fen: string): number {
  try {
    return new Chess(fen).moves().length;
  } catch {
    return 0;
  }
}

/** The first legal move (the bot's last resort when the engine answered nothing usable). */
function anyLegalMove(fen: string): string | null {
  try {
    const m = new Chess(fen).moves({ verbose: true })[0];
    return m ? `${m.from}${m.to}${m.promotion ?? ""}` : null;
  } catch {
    return null;
  }
}

/** The local game a snapshot starts with (server `rev` kept, so later checkpoints are newer). */
function fromSnapshot(snapshot: GameSnapshot, now: number): LocalGame {
  const g = runner.createLocalGame(snapshot, now);
  return { ...g, rev: snapshot.rev };
}

export function createLocalController(snapshot: GameSnapshot, deps: LocalControllerDeps): LocalController {
  const ref = snapshot.ref;
  const journal = deps.journal ?? { read: (r: string) => readJournal(r), write: (r: string, j: BotJournal) => void writeJournal(r, j), remove: (r: string) => removeJournal(r) };
  const checkpoint = deps.checkpoint ?? ((r, body, mode) => sendCheckpoint(r, body, mode));
  const makeLock = deps.lock ?? ((r, events) => createTabLock(r, events));
  const dom = deps.dom === undefined ? browserDom : deps.dom;
  const track = deps.track ?? ((name, props) => trackGame(name, props));
  const observe = deps.observe ?? ((prev: ClientGame, next: ClientGame) => withTelemetry((m) => m.observeLocal(prev, next)));
  const elo = snapshot.bot?.elo ?? FALLBACK_BOT_ELO;
  const defer = deps.defer ?? ((fn: () => void) => afterHydration(fn));
  let attachGeneration = 0;

  // The first render (server and hydration) uses the snapshot at its own render time, so both sides agree;
  // attach() then resumes from the journal or rebases the clocks to the real time.
  let game: LocalGame = fromSnapshot(snapshot, snapshot.serverNow);
  const store: GameStore = createGameStore(game.state, { joined: true, conn: "live", bot: true, now: snapshot.serverNow });
  // fix-r6 (staging m3): the snapshot's clocks are the server's last checkpoint, which can be several moves behind this
  // device's journal; until resume() picked the newer line the clock digits stay hidden (server render included).
  if (snapshot.you.role === "player" && snapshot.status === "IN_PROGRESS" && snapshot.phase !== "ended" && snapshot.tc) {
    const s0 = store.getState();
    store.setState({ ...s0, bot: { ...(s0.bot ?? { thinking: false, hint: null, engineError: false, otherTab: false }), clocksPending: true } }, true);
  }
  const human: Side = game.human;
  const botSide: Side = otherSide(human);

  let attached = false;
  let viewedOnce = false;
  let lost = false;
  let hidden = false;
  let botHiddenAt: number | null = null;
  let botToken = 0;
  let botAbort: AbortController | null = null;
  let hintToken = 0;
  let hintAbort: AbortController | null = null;
  let drawToken = 0;
  let flagTimer: ReturnType<typeof setTimeout> | null = null;
  let studyTimer: ReturnType<typeof setTimeout> | null = null;
  const legend = legendOf(snapshot);
  // Legend games: assists are opt-in (D8-8); a game that already used one keeps them on after a reload.
  let assists = !legend;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let lastCheckpointRev = snapshot.rev;
  let lastCheckpointPly = splitMoves(snapshot.moves).length;
  let completing = false;
  let lock: TabLock | null = null;
  let unlisten: (() => void)[] = [];
  let releaseEngine: (() => void) | null = null;
  let releaseOwnership: (() => void) | null = null;
  let stopLoading: (() => void) | null = null;
  const hintCache = new HintCache();

  // ── store ──

  const setBot = (patch: Partial<BotView>) => store.dispatch({ type: "bot", patch });

  /** Publishes the runner state; `patch` merges UI fields in the same store update (one render). */
  function publish(opts: { reason?: "local" | "snapshot"; patch?: Partial<ClientGame>; toast?: { code: ToastCode; params?: Record<string, string | number> } } = {}) {
    const t = deps.now();
    const prev = store.getState();
    const { store: next } = reduceClient(prev, { type: "replace", state: game.state, reason: opts.reason ?? "local", now: t });
    let merged: ClientGame = opts.patch ? { ...next, ...opts.patch } : next;
    if (opts.toast) merged = reduceClient(merged, { type: "toast", code: opts.toast.code, now: t, params: opts.toast.params }).store;
    store.setState(merged, true);
    if (merged !== prev) observe(prev, merged);
  }

  // ── persistence ──

  function persist() {
    if (lost) return;
    const t = deps.now();
    const j: BotJournal = runner.toJournal(game, t);
    const pending = game.ended ? runner.completeBody(game, t) : null;
    if (pending) j.pendingComplete = pending;
    journal.write(ref, j);
  }

  function sendCheckpointNow(mode: "beacon" | "fetch") {
    if (lost || game.ended || game.rev <= lastCheckpointRev) return;
    checkpoint(ref, runner.checkpointBody(game), mode);
    lastCheckpointRev = game.rev;
    lastCheckpointPly = plyCount(game);
  }

  function maybeCheckpoint() {
    if (!hidden && plyCount(game) - lastCheckpointPly >= CHECKPOINT_PLIES) sendCheckpointNow("fetch");
  }

  // ── timers ──

  function later(fn: () => void, ms: number) {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, Math.max(0, ms));
    timers.add(id);
    return id;
  }

  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const id = later(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(id);
          timers.delete(id);
          resolve();
        },
        { once: true },
      );
    });

  function clearFlagTimer() {
    if (flagTimer) clearTimeout(flagTimer);
    flagTimer = null;
  }

  function clearStudyTimer() {
    if (studyTimer) clearTimeout(studyTimer);
    studyTimer = null;
  }

  /** P8: the study phase's timeout (the runner's endsAt is on this clock). */
  function scheduleStudy() {
    clearStudyTimer();
    const st = game.state.study;
    if (!attached || lost || game.ended || game.state.phase !== "study" || !st) return;
    studyTimer = setTimeout(() => {
      studyTimer = null;
      endStudyNow();
    }, Math.max(0, st.endsAt - deps.now()));
  }

  function endStudyNow() {
    if (game.state.phase !== "study") return;
    clearStudyTimer();
    commit(runner.endStudy(game));
    void runBot();
  }

  function scheduleFlag() {
    clearFlagTimer();
    if (!attached || lost || game.ended || game.paused || hidden) return;
    const c = game.state.clocks;
    if (!game.state.tc || !c.run) return;
    const left = remainingRaw(c, c.run, deps.now());
    flagTimer = setTimeout(onFlagTimer, Math.max(0, left) + FLAG_TIMER_SLACK_MS);
  }

  function onFlagTimer() {
    flagTimer = null;
    const next = runner.tick(game, deps.now());
    if (next === game) return scheduleFlag();
    commit(next);
  }

  // ── commits ──

  /** Applies a new runner state: store, journal, flag timer, checkpoint cadence, and `complete` once it ended. */
  function commit(
    next: LocalGame,
    opts: { positionChanged?: boolean; toast?: { code: ToastCode; params?: Record<string, string | number> } } = {},
  ) {
    const wasEnded = game.ended;
    // fix-r3 (staging 2026-12-04 minor 9): the member's draw offer ended without an answer of its own: the engine moved
    // while it was open, which declines it (the machine's implicit decline, T7: offer cleared, cooldown set). That
    // decline was silent (the pending answer then found no offer and returned): it says so now, as an answer does.
    const offer = game.state.drawOffer;
    const toast =
      opts.toast ??
      (offer?.by === human && !next.state.drawOffer && !next.ended
        ? { code: "engine_declined_draw" as const, params: { canOfferAtPly: next.state.canOfferAtPly[human] } }
        : undefined);
    game = next;
    const patch: Partial<ClientGame> = {};
    if (opts.positionChanged) Object.assign(patch, { selected: null, promotion: null, view: null, flashBackToLive: false });
    if (game.ended) Object.assign(patch, { resignOpen: false, promotion: null });
    const bot = store.getState().bot;
    if (bot && (opts.positionChanged || game.ended)) patch.bot = { ...bot, hint: null, thinking: game.ended ? false : bot.thinking };
    publish({ patch, toast });
    persist();
    scheduleFlag();
    if (game.ended && !wasEnded) {
      cancelBot();
      void finish();
    } else if (!game.ended) maybeCheckpoint();
  }

  async function finish() {
    if (completing) return;
    const body = runner.completeBody(game, deps.now());
    if (!body) return;
    completing = true;
    const unmark = markCompleteInFlight(ref);
    try {
      await deps.complete(body);
      // fix-r10 (staging e3085453, 2 of 17 reloads stuck "in progress"): kept, marked as answered, not removed. A reload
      // started before this answer is still waiting for its document, which the server read BEFORE the end landed, and
      // this page stays alive (and runs this line) until that document arrives: removing the journal here left the new
      // page with neither the end nor the moves. A later page that renders the server's ended game removes it (resume).
      journal.write(ref, { ...runner.toJournal(game, deps.now()), pendingComplete: body, completeAcked: true });
    } catch (err) {
      // Network errors and 5xx after the retries stay in the journal for the pending queue; final refusals go.
      if (isFinalCompleteError(err)) {
        journal.remove(ref);
        // The server refused the end (an end it already has, or a game it no longer counts): take its state.
        void reconcile();
      }
    } finally {
      unmark();
      completing = false;
    }
  }

  // ── fix-r10: reconcile with the server ──
  // After a reload or Back/Forward, or when the server refused a write, the server's current state is read once and
  // the newer of the two is shown: a game the server says has ended is never left on screen as playable, whatever this
  // page resumed from (its render, the journal, or neither).
  let reconciling = false;
  async function reconcile(): Promise<void> {
    if (reconciling || !attached || lost || !deps.fetchSnapshot) return;
    reconciling = true;
    try {
      const fresh = await deps.fetchSnapshot(ref);
      if (!fresh || !attached || lost) return;
      const serverEnded = fresh.phase === "ended" || (fresh.status !== "IN_PROGRESS" && fresh.status !== "WAITING_FOR_OPPONENT");
      if (serverEnded) {
        if (game.ended) return;
        cancelBot();
        clearFlagTimer();
        clearStudyTimer();
        journal.remove(ref);
        game = fromSnapshot(fresh, deps.now());
        publish({ reason: "snapshot" });
        noteResume("reconciled:ended");
        return;
      }
      if (!game.ended && fresh.rev > game.rev) {
        cancelBot();
        game = fromSnapshot(fresh, deps.now());
        publish({ reason: "snapshot" });
        persist();
        noteResume("reconciled:newer");
        scheduleFlag();
        void runBot();
      }
    } catch {
      // Unknown: the page keeps what it shows; the next write or reload tries again.
    } finally {
      reconciling = false;
    }
  }

  // ── the bot ──

  const canAct = () => attached && !lost && !game.ended && snapshot.you.role === "player";

  function botShouldMove() {
    return canAct() && !hidden && game.state.phase === "playing" && game.state.turn === botSide && !store.getState().bot?.engineError;
  }

  function cancelBot() {
    botToken++;
    botAbort?.abort();
    botAbort = null;
    if (store.getState().bot?.thinking) setBot({ thinking: false });
  }

  async function runBot() {
    if (!botShouldMove()) return;
    const token = ++botToken;
    botAbort?.abort();
    const ac = new AbortController();
    botAbort = ac;
    setBot({ thinking: true });
    try {
      const uci = await deps.engine.reply(game.state, elo, ac.signal);
      if (token !== botToken || uci === null) return;
      const c = game.state.clocks;
      const remainingMs = game.state.tc ? (c.run === botSide ? remainingRaw(c, botSide, deps.now()) : c[botSide]) : null;
      await sleep(botThinkDelayMs({ rand: deps.random(), legalMoves: legalMoveCount(game.state.fen), remainingMs }), ac.signal);
      if (token !== botToken || !botShouldMove()) return;
      let r = runner.botMove(game, uci, deps.now());
      if (!r.ok) {
        const fallback = anyLegalMove(game.state.fen);
        if (fallback) r = runner.botMove(game, fallback, deps.now());
      }
      if (!r.ok) return;
      botAbort = null;
      const bot = store.getState().bot;
      if (bot) store.setState({ ...store.getState(), bot: { ...bot, thinking: false } }, true);
      commit(r.game, { positionChanged: true });
    } catch {
      if (token !== botToken) return;
      setBot({ thinking: false, engineError: true });
    } finally {
      if (token === botToken && store.getState().bot?.thinking) setBot({ thinking: false });
    }
  }

  function startEngine() {
    if (game.ended || snapshot.you.role !== "player") return;
    releaseEngine ??= deps.engine.retain();
    // "Loading the engine… N %" while its files download: a slow network is not an engine failure.
    stopLoading ??= deps.engine.onLoading((p) => {
      const now = store.getState().bot?.engineLoading ?? null;
      if (p ? !now || now.loaded !== p.loaded || now.total !== p.total : now) setBot({ engineLoading: p });
    });
    deps.engine.newGame();
    deps.engine.ready().then(
      () => {
        if (store.getState().bot?.engineError) setBot({ engineError: false });
      },
      () => {
        if (attached) setBot({ engineError: true, thinking: false });
      },
    );
  }

  // ── resume (plan 5.3.2: the journal when its rev is newer than the snapshot's, else the snapshot) ──

  function resume() {
    const t = deps.now();
    const j = journal.read(ref);
    if (snapshot.phase === "ended" || (snapshot.status !== "IN_PROGRESS" && snapshot.status !== "WAITING_FOR_OPPONENT")) {
      // The server already has the result (this device, another one, or the stale sweep): nothing to resume.
      if (j) journal.remove(ref);
      game = fromSnapshot(snapshot, t);
      publish({ reason: "snapshot" });
      return;
    }
    let next: LocalGame | null = null;
    if (j && chooseResume(j, snapshot.rev) === "journal") {
      const resumed = runner.resumeFromJournal(snapshot, j, t);
      if (resumed) next = j.pendingComplete ? endedFromComplete(resumed, j.pendingComplete, t) : resumed;
    }
    game = next ?? fromSnapshot(snapshot, t);
    if (legend && (game.assists.hints > 0 || game.assists.undos > 0)) assists = true;
    publish({ reason: "snapshot" });
    // fix-r10: which source the page resumed from (a breadcrumb for the e2e and for a support look at the page). Set
    // after the state, so nothing reading the page on this mutation sees the breadcrumb before the screen it names.
    noteResume(`${next ? "journal" : "render"};j=${j ? `${j.rev}${j.pendingComplete ? "+end" : ""}${j.completeAcked ? "+acked" : ""}` : "none"};s=${snapshot.rev}`);
    if (!next && j) persist(); // an older journal (another device moved on) is replaced by the snapshot's line
    if (game.ended) void finish();
    else if (game.rev > lastCheckpointRev) sendCheckpointNow("fetch"); // the server is behind this device
  }

  /** "Use this tab" / "Reload game": re-read the journal another tab may have advanced. */
  function reloadFromJournal() {
    const j = journal.read(ref);
    if (!j || j.rev <= game.rev) return;
    const resumed = runner.resumeFromJournal(snapshot, j, deps.now());
    if (!resumed) return;
    const next = j.pendingComplete ? endedFromComplete(resumed, j.pendingComplete, deps.now()) : resumed;
    const wasEnded = game.ended;
    game = next;
    publish({ reason: "snapshot", patch: { selected: null, promotion: null, view: null } });
    if (game.ended && !wasEnded) void finish();
  }

  // ── visibility, page hide, lock ──

  function setHidden(next: boolean) {
    if (next === hidden) return;
    hidden = next;
    const t = deps.now();
    if (hidden) {
      clearFlagTimer();
      if (game.ended || lost) return;
      if (game.state.clocks.run === human) game = runner.hide(game, t);
      else if (game.state.turn === botSide) {
        cancelBot();
        botHiddenAt = t;
      }
      // The journal keeps the running clock as of now (fix-b, staging m17): a reload resumes it, not the clock of the
      // last move (the time already spent on this turn stays spent; the time away is not charged, owner Q6).
      persist();
      sendCheckpointNow("beacon");
      return;
    }
    if (game.paused) game = runner.show(game, t);
    if (botHiddenAt !== null) {
      game = shiftClock(game, t - botHiddenAt);
      botHiddenAt = null;
    }
    if (game.ended || lost) return;
    publish();
    scheduleFlag();
    void runBot();
  }

  function onPageHide() {
    // The journal gets the running clock as of now (fix-b, staging m17; a reload may skip visibilitychange); the
    // server gets the line too.
    if (!game.ended) persist();
    sendCheckpointNow("beacon");
  }

  function onLost() {
    lost = true;
    cancelBot();
    hintAbort?.abort();
    clearFlagTimer();
    // Freeze the clocks on this tab; the other tab owns the game now.
    const c = game.state.clocks;
    const frozen = c.run ? { ...c, [c.run]: Math.max(0, remainingRaw(c, c.run, deps.now())), run: null, at: deps.now() } : c;
    const { store: next } = reduceClient(store.getState(), { type: "replace", state: { ...game.state, clocks: frozen }, reason: "local", now: deps.now() });
    store.setState({ ...next, bot: next.bot ? { ...next.bot, otherTab: true, thinking: false, hint: null } : next.bot }, true);
  }

  // ── the controller ──

  const controller: LocalController = {
    kind: "local",
    store,
    serverNow: () => deps.now(),

    move(m: BoardMove) {
      if (!canAct()) return;
      const t = deps.now();
      const r = runner.humanMove(game, m.uci, t);
      if (!r.ok) {
        if (r.reason === "promotion_required") store.dispatch({ type: "promotion", open: { from: m.from, to: m.to } });
        else if (r.reason === "illegal") store.dispatch({ type: "illegal", from: m.from, to: m.to, now: t });
        return;
      }
      hintToken++;
      hintAbort?.abort();
      commit(r.game, { positionChanged: true });
      void runBot();
    },

    setPremove() {
      // No premoves against the bot (owner Q10).
    },
    ready() {
      // P8: "I'm Ready" ends a legend game's study phase early.
      if (canAct()) endStudyNow();
    },

    abort() {
      if (!canAct()) return;
      const r = runner.abort(game, deps.now());
      if (r.ok) commit(r.game);
    },

    resign() {
      if (!canAct()) {
        store.dispatch({ type: "resign", open: false });
        return;
      }
      const ply = absPly(game.state);
      const r = runner.resign(game, deps.now());
      if (!r.ok) return;
      // fix-r24 B: the live controller's resign is a `confirmResign` dispatch the observer reports; this one is not.
      track("resign_confirmed", { ply });
      commit(r.game);
    },

    offerDraw() {
      if (!canAct()) return;
      const s = game.state;
      const plies = plyCount(game);
      const ply = s.startPly + plies;
      if (s.drawOffer || !canOfferDrawToBot(plies)) return;
      if (ply < s.canOfferAtPly[human]) {
        store.dispatch({ type: "toast", code: "draw_cooldown", now: deps.now(), params: { canOfferAtPly: s.canOfferAtPly[human] } });
        return;
      }
      game = { ...game, state: { ...s, drawOffer: { by: human, ply } } };
      // The offer is acknowledged at once (fix-r3: an offer showed nothing for 2 s, the engine's answer comes after a
      // 1.5–2.5 s "thinking" delay); the answer's toast replaces this one.
      publish({ toast: { code: "engine_draw_offered" } });
      persist();
      const token = ++drawToken;
      const started = deps.now();
      void (async () => {
        let evalCp: number | null = null;
        try {
          evalCp = await deps.engine.evaluate(game.state);
        } catch {
          evalCp = null; // no evaluation: the bot declines
        }
        await sleep(drawAnswerDelayMs(deps.random()) - (deps.now() - started));
        const offer = game.state.drawOffer;
        if (token !== drawToken || !canAct() || !offer || offer.by !== human || offer.ply !== ply) return;
        const accepted = botAcceptsDraw({ plies: plyCount(game), evalCp });
        const r = runner.drawAnswered(game, accepted, deps.now());
        if (!r.ok) return;
        if (accepted) {
          commit(r.game);
          return;
        }
        const g = r.game;
        commit(
          { ...g, state: { ...g.state, canOfferAtPly: { ...g.state.canOfferAtPly, [human]: ply + DRAW_COOLDOWN_PLIES } } },
          { toast: { code: "engine_declined_draw", params: { canOfferAtPly: ply + DRAW_COOLDOWN_PLIES } } },
        );
      })();
    },
    answerDraw() {},
    answerRematch() {},
    cancelRematch() {},

    offerRematch() {
      newGame("rematch");
    },
    restart() {
      newGame("restart");
    },

    hint() {
      if (!assists || !canAct() || game.state.turn !== human || store.getState().bot?.thinking) return;
      // A hint is about the live position. Pressed while viewing an earlier ply (the `viewing` zone replaces the
      // coach zone and the board shows no marks), it returns to live first so the hint and its arrow are seen.
      if (store.getState().view !== null) store.dispatch({ type: "view", ply: null });
      const state = game.state;
      const fen = state.fen;
      const token = ++hintToken;
      hintAbort?.abort();
      const ac = new AbortController();
      hintAbort = ac;
      void nextHint(state, game.hint, deps.engine, hintCache, ac.signal).then(
        (out) => {
          if (token !== hintToken || !canAct() || game.state.fen !== fen) return;
          if (out.kind === "shown") {
            game = runner.hintShown(game, out.level);
            const bot = store.getState().bot;
            if (bot) store.setState({ ...store.getState(), bot: { ...bot, hint: out.view } }, true);
            persist();
            track("hint_used", { level: out.level });
          } else if (out.kind === "repeat") {
            const bot = store.getState().bot;
            if (bot) store.setState({ ...store.getState(), bot: { ...bot, hint: out.view } }, true);
          }
        },
        () => {
          if (token === hintToken && attached) setBot({ engineError: true });
        },
      );
    },

    undo() {
      if (!assists || !canAct()) return;
      const thinking = store.getState().bot?.thinking ?? false;
      if (thinking) cancelBot();
      const r = runner.undo(game, deps.now(), { botThinking: thinking || game.state.turn === botSide });
      if (!r) {
        if (thinking) void runBot(); // nothing to take back: let the bot carry on
        return;
      }
      drawToken++;
      hintToken++;
      hintAbort?.abort();
      commit(r.game, { positionChanged: true, toast: { code: "took_back", params: { text: tookBackText(r.sans, r.firstPly, game.state.startPly) } } });
      track("undo_used", {});
      void runBot();
    },

    sync() {
      if (lost) {
        lost = false;
        lock?.claim();
        setBot({ otherTab: false });
        reloadFromJournal();
        if (!game.ended) {
          // The clocks were frozen on this tab while the other one played: rebase them to now.
          game = { ...game, state: { ...game.state, clocks: { ...game.state.clocks, at: deps.now() } } };
          publish();
        }
        scheduleFlag();
        void runBot();
        return;
      }
      if (store.getState().bot?.engineError) {
        setBot({ engineError: false });
        deps.engine.retry().then(
          () => void runBot(),
          () => {
            if (attached) setBot({ engineError: true });
          },
        );
        return;
      }
      reloadFromJournal();
      scheduleFlag();
      void runBot();
    },

    attach() {
      if (!attached && !viewedOnce) {
        viewedOnce = true;
        withTelemetry((t) => t.trackGameViewed(snapshot));
      }
      attached = true;
      if (snapshot.you.role !== "player") {
        return () => {
          attached = false;
        };
      }
      lost = false;
      // This page sends its own complete (and reads the answer): the layout's pending queue leaves the ref alone while
      // it is open. Claimed now, not in the deferred start, because the layout's flush runs right after this effect.
      releaseOwnership ??= ownPendingComplete(ref);
      const generation = ++attachGeneration;
      const start = () => {
        if (!attached || generation !== attachGeneration) return;
        lock = makeLock(ref, { onLost });
        lock.claim();
        resume();
        // fix-r10: a reload or Back/Forward of a game still shown as playable checks the server once; the screen stays
        // hidden (the inline guard, capped) until it has, so it never shows a playable game the server has ended.
        const nav = deps.navigationType ? deps.navigationType() : browserNavigationType();
        if (!game.ended && deps.fetchSnapshot && (nav === "reload" || nav === "back_forward")) void reconcile().finally(clearResumeGuard);
        else clearResumeGuard();
        if (store.getState().bot?.clocksPending) setBot({ clocksPending: false });
        if (dom) {
          unlisten = [
            dom.on("visibilitychange", () => setHidden(dom.hidden())),
            dom.on("pagehide", onPageHide),
            dom.on("online", () => {
              if (game.ended) void finish();
            }),
          ];
          hidden = false;
          if (dom.hidden()) setHidden(true);
        }
        startEngine();
        scheduleFlag();
        scheduleStudy();
        void runBot();
      };
      defer(start);
      return () => controller.destroy();
    },

    destroy() {
      if (!attached) return;
      attached = false;
      attachGeneration++;
      for (const off of unlisten) off();
      unlisten = [];
      sendCheckpointNow("beacon");
      cancelBot();
      hintAbort?.abort();
      drawToken++;
      clearFlagTimer();
      clearStudyTimer();
      for (const id of timers) clearTimeout(id);
      timers.clear();
      lock?.close();
      lock = null;
      releaseEngine?.();
      releaseEngine = null;
      releaseOwnership?.();
      releaseOwnership = null;
      stopLoading?.();
      stopLoading = null;
    },

    peek: () => game,
    setHidden,
    setAssists(on: boolean) {
      assists = on || !legend;
    },
    assistsOn: () => assists,
  };

  let createPress = 0;
  function newGame(reason: "rematch" | "restart") {
    if (snapshot.you.role !== "player") return;
    // One create at a time; the buttons read `bot.creating` for their busy state until the new game's page replaces
    // this one (fix-b, staging m13: Restart took ~5 s with no feedback). A failure clears it (the error UI answers).
    // fix-r12 item A (staging 7428ca70: after a 429's countdown, Restart on the legend card sent nothing; not reproduced
    // locally): a create that never settled (no answer, no error: a request the browser dropped) no longer leaves the
    // buttons busy for good; after CREATE_STALE_MS they are free again and the next press sends again.
    if (store.getState().bot?.creating) return;
    const press = ++createPress;
    setBot({ creating: reason, createError: null, createErrorAt: null });
    setTimeout(() => {
      if (press === createPress && attached && store.getState().bot?.creating) setBot({ creating: null });
    }, CREATE_STALE_MS);
    const failed = (err: unknown) => {
      if (press !== createPress) return;
      // fix-r11 item 3: the refusal is shown beside the buttons (a 429's wait, or the error line); they stay usable.
      setBot({ creating: null, createError: err ?? new Error("create failed"), createErrorAt: Date.now() });
      // fix-r10 (staging: the first Restart on a stuck page did nothing): a refused create means the server's game is
      // not what this page shows; take its state, so the next press works on the real game.
      void reconcile();
    };
    const tc = snapshot.tc
      ? { initialSeconds: Math.round(snapshot.tc.initialMs / 1000), incrementSeconds: Math.round(snapshot.tc.incrementMs / 1000) }
      : null;
    // P8: a legend game's rematch/restart is a LEGEND_BOT create (the server takes the position from the parent).
    if (legend) deps.createGame({ mode: "LEGEND_BOT", start: { kind: "legend_position", slug: legend.slug }, parentGameRef: ref, reason, tc }, failed);
    else deps.createGame({ mode: "BOT", parentGameRef: ref, reason, tc }, failed);
  }

  return controller;
}

/**
 * The bot game controller for `/game/[ref]` (BotGameScreen). Spectators of a bot game (not watchable in P2) get
 * an inert controller and never start the engine.
 */
export function useLocalGame(snapshot: GameSnapshot): GameController {
  const create = useCreateBotGame();
  const complete = useCompleteBotGame(snapshot.ref);
  const engine = useBotEngine();
  const [controller] = useState<GameController & { attach?: () => () => void }>(() =>
    snapshot.you.role === "player"
      ? createLocalController(snapshot, {
          engine,
          createGame: (body, onError) => create.mutate(body, { onError: (err) => onError?.(err) }),
          complete: (body) =>
            complete.mutateAsync(body).then((r) => {
              // P8: the legend reveal for the result card's teaser (legend games only).
              if (r.legend) legendRevealStore.set(snapshot.ref, r.legend);
              return r;
            }),
          now: () => Date.now(),
          random: () => Math.random(),
          // fix-r10: the reconcile read (GET /api/games/<ref>, no-store while the game is live).
          fetchSnapshot: async (r) => {
            const { data } = await api(gamePath(endpoints.gameDetail, r));
            return ((data as { snapshot?: GameSnapshot } | undefined)?.snapshot ?? null) as GameSnapshot | null;
          },
        })
      : createInertController(snapshot, { bot: true, now: snapshot.serverNow }),
  );
  useEffect(() => controller.attach?.(), [controller]);
  return controller;
}
