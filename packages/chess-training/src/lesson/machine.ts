// The legend lesson player's state machine (phase-08 plan S7, §8.7, §9.1). Pure and browser-safe
// (`/lesson/machine`): no ts-fsrs, no zod, no React. chess.js only to check that a guessed move is legal and to name it
// ("Not Morphy's move: Qe2."); the lesson player's board loads chess.js anyway.
//
// Positions: `pl` is the number of plies played from the game's start, so the board shows the position after ply `pl`
// (`startFen` at `startPly`, `steps[ply].fen` after). Steps cover the plies `(startPly, endPly]`; a step whose
// `checkpoint` is set is a ply of the legend's side that the member has to guess.
//
//   phase      enter when                                   exits
//   watch      load, Prev, a played ply                     Play/Tick → next ply; next ply is a checkpoint → guess
//   guess      the next ply is a checkpoint (a resume too)  correct/alsoAccept → answered; wrong → wrong; Show → answered
//   wrong      a legal move that is neither                 correct → answered; Show → answered (unlimited retries)
//   answered   correct or shown: the ply is played          autoplay resumes (Tick → next ply)
//   done       after endPly                                 Prev (clears done); Restart (a new run)
//
// `playing` runs one ply every `2000 / speed` ms (`createAutoplay`, drift-compensated), only in watch/answered.
// Hint once per checkpoint. Next skips one ply but never a guess; Prev never goes before `startPly`.
//
// Every state change that the server keeps is an outbound LRN-2 event in `state.events` with a run-local `seq` (D8-4:
// `eventId = runId:seq`): `start` (load or restart), `position` (each new ply, the resume point), `checkpoint` (the
// first result of each checkpoint in a run) and `complete` (the first time a run reaches done). The player sends the
// events after the last seq it sent (`nextBatch`).
import { Chess } from "chess.js";
import { moveLabel, possessive } from "./sentence";
import { countResults, MAX_STARS, starsFor, type CheckpointResult } from "./stars";

// ── Content (the shape of the LRN payload's steps, `LessonPayload` in plan §8.6; structural, no contracts import) ──

export type LessonColor = "w" | "b";

export interface LessonCheckpoint {
  prompt: string;
  hint: string;
  correctText: string;
  /** "best" | "brilliant" | "great_find" (J7 checks it). */
  badge: string;
  /** Other UCI moves accepted at this checkpoint ("Also strong."). */
  alsoAccept: readonly string[];
}

export interface LessonStep {
  ply: number;
  san: string;
  uci: string;
  /** The position after this ply. */
  fen: string;
  narration: string | null;
  checkpoint: LessonCheckpoint | null;
}

/** What the machine reads of `LessonPayload`. */
export interface LessonScript {
  legend: { short: string };
  legendColor: LessonColor;
  startPly: number;
  endPly: number;
  startFen: string;
  steps: readonly LessonStep[];
  intro: string;
  outro: string;
  contentVersion: number;
}

// ── State, actions, events ─────────────────────────────────────────────────────────────────────────────────────

export type LessonSpeed = 1 | 1.5 | 2;
export const LESSON_SPEEDS = [1, 1.5, 2] as const satisfies readonly LessonSpeed[];
/** One ply every `AUTOPLAY_BASE_MS / speed` ms. */
export const AUTOPLAY_BASE_MS = 2000;
/** The wire's `Seq` maximum (LRN-2). Position events stop `SEQ_RESERVE` short of it so checkpoints and complete fit. */
export const SEQ_MAX = 2000;
export const SEQ_RESERVE = 50;
/** The wire's `complete.durationMs` maximum. */
export const DURATION_MAX_MS = 14_400_000;
/** Events per LRN-2 request (the wire's `events.max(20)`). */
export const BATCH_MAX = 20;

export type LessonPhase = "watch" | "guess" | "wrong" | "answered" | "done";

/** The LRN-2 events (the wire's `LessonEvent`, plan §7.3). */
export type LessonEvent =
  | { type: "start"; seq: number; resume: boolean; contentVersion: number }
  | { type: "checkpoint"; seq: number; ply: number; result: CheckpointResult }
  | { type: "position"; seq: number; ply: number }
  | { type: "complete"; seq: number; hints: number; shown: number; firstTry: number; durationMs: number };

export interface LessonState {
  runId: string;
  /** Plies played from the game's start: the board shows the position after ply `pl`. */
  pl: number;
  phase: LessonPhase;
  playing: boolean;
  speed: LessonSpeed;
  story: boolean;
  /** Hint used on the current checkpoint. */
  hint: boolean;
  /**
   * Checkpoint plies whose Hint was used in this run and not yet resolved (2026-12-15 staging: a hint used in
   * challenge 2, then Home and back, was forgotten and the checkpoint counted "first try"). Coming back to that
   * checkpoint — after Previous, or on a resume that restored them (`RESTORE_HINTS`) — keeps the hint used, so the
   * plan's rule "hints count checkpoints solved after using Hint" holds and the sentence agrees with the stars.
   */
  hinted?: readonly number[];
  /** Wrong moves at the current checkpoint. */
  wrongs: number;
  /** The last wrong move (red rings on from/to). */
  wrong: { uci: string; san: string; from: string; to: string } | null;
  /** The checkpoint just resolved ("answered" text, the badge). */
  answer: { ply: number; via: "move" | "also" | "shown"; uci: string; san: string } | null;
  /** The first result of each checkpoint in this run, by ply. */
  results: Record<number, CheckpointResult>;
  hints: number;
  shown: number;
  firstTry: number;
  /** This run's `complete` was emitted. */
  completed: boolean;
  /** This run's start (ms since the epoch), for `complete.durationMs`. */
  startedAt: number;
  /** The last seq used in this run. */
  seq: number;
  /** Every event of this run, in seq order. */
  events: LessonEvent[];
}

/**
 * The machine's inputs. `at` (ms since the epoch) is the moment of the action: an action that completes the run uses
 * it for `durationMs`. The plan's events are PLAY, PAUSE, TICK, NEXT, PREV, MOVE, HINT, SHOW, TOGGLE_STORY and
 * CYCLE_SPEED; CLOSE_STORY (Esc), SET_SPEED (keys 1/2/3) and RESTART ("Replay for 3 Stars") complete the key map.
 */
export type LessonAction =
  | { type: "PLAY"; at?: number }
  | { type: "PAUSE"; at?: number }
  | { type: "TICK"; at?: number }
  | { type: "NEXT"; at?: number }
  | { type: "PREV"; at?: number }
  | { type: "MOVE"; uci: string; at?: number }
  | { type: "HINT"; at?: number }
  | { type: "SHOW"; at?: number }
  | { type: "TOGGLE_STORY"; at?: number }
  | { type: "CLOSE_STORY"; at?: number }
  | { type: "CYCLE_SPEED"; at?: number }
  | { type: "SET_SPEED"; speed: LessonSpeed; at?: number }
  | { type: "RESTART"; runId: string; at: number }
  /** The player restores the hints this member used before leaving the page (its local copy; see `hinted`). */
  | { type: "RESTORE_HINTS"; plies: readonly number[]; at?: number };

// ── Content helpers ────────────────────────────────────────────────────────────────────────────────────────────

/** The step of ply `ply`, or null outside `(startPly, endPly]`. */
export function stepAt(lesson: LessonScript, ply: number): LessonStep | null {
  const direct = lesson.steps[ply - lesson.startPly - 1];
  if (direct && direct.ply === ply) return direct;
  return lesson.steps.find((s) => s.ply === ply) ?? null;
}

/** The position after ply `pl`. */
export function fenAt(lesson: LessonScript, pl: number): string {
  if (pl <= lesson.startPly) return lesson.startFen;
  return stepAt(lesson, pl)?.fen ?? lesson.startFen;
}

/** The checkpoint plies, ascending. */
export function checkpointPlies(lesson: LessonScript): number[] {
  return lesson.steps.filter((s) => s.checkpoint).map((s) => s.ply).sort((a, b) => a - b);
}

const isGuessing = (s: Pick<LessonState, "phase">) => s.phase === "guess" || s.phase === "wrong";
const nextIsCheckpoint = (lesson: LessonScript, pl: number) => pl < lesson.endPly && !!stepAt(lesson, pl + 1)?.checkpoint;

/**
 * The resume point of a member's progress row (S7, §8.7): an IN_PROGRESS row of the same `contentVersion` resumes (a
 * content change resets it); `ply` is its `lastPly` (null → the start, still a resume: no attempt counted).
 *
 * A COMPLETED row resumes too while a replay of it is unfinished: `complete` clears `lastPly`, and only a later run's
 * `position` events set it again, so a non-null `lastPly` on a completed lesson is a replay the member left mid-way.
 * Acceptance 10 ("leave a lesson at move 12 and reopen it: it resumes at move 12") holds for a replay as well; before,
 * a member who had finished the lesson once restarted at the intro every time (2026-12-04 staging, Learn minor 5).
 * A completed lesson with no replay in progress still opens at the start.
 */
export function resumePoint(
  progress: { status: string; lastPly: number | null; contentVersion: number | null } | null | undefined,
  lesson: Pick<LessonScript, "contentVersion">,
): { ply: number | null } | undefined {
  if (!progress) return undefined;
  const status = progress.status.toLowerCase();
  const replaying = status === "completed" && progress.lastPly !== null;
  if (status !== "in_progress" && !replaying) return undefined;
  if (progress.contentVersion !== lesson.contentVersion) return undefined;
  return { ply: progress.lastPly };
}

// ── Events ─────────────────────────────────────────────────────────────────────────────────────────────────────

type EventBody = LessonEvent extends infer E ? (E extends LessonEvent ? Omit<E, "seq"> : never) : never;

function emit(s: LessonState, body: EventBody): LessonState {
  if (body.type === "position") {
    if (s.seq >= SEQ_MAX - SEQ_RESERVE) return s;
    const last = s.events[s.events.length - 1];
    if (last && last.type === "position" && last.ply === body.ply) return s;
  }
  if (s.seq >= SEQ_MAX) return s;
  const seq = s.seq + 1;
  return { ...s, seq, events: [...s.events, { ...body, seq } as LessonEvent] };
}

/**
 * The events after `lastSentSeq`, at most `max`, with every `position` that a later `position` in the same batch
 * supersedes dropped (the server keeps only the last ply; seqs need not be contiguous).
 */
export function nextBatch(s: Pick<LessonState, "events">, lastSentSeq: number, max: number = BATCH_MAX): LessonEvent[] {
  const pending = s.events.filter((e) => e.seq > lastSentSeq).slice(0, max);
  return pending.filter((e, i) => e.type !== "position" || !pending.slice(i + 1).some((l) => l.type === "position"));
}

// ── The reducer ────────────────────────────────────────────────────────────────────────────────────────────────

export interface InitOptions {
  runId: string;
  /** The run's start (ms since the epoch). */
  now: number;
  /** A resume (`resumePoint`): starts at `ply` when it lies inside `[startPly, endPly)`, else at `startPly`. */
  resume?: { ply: number | null };
  speed?: LessonSpeed;
}

/**
 * Where a resume starts (fix-r3, staging 2026-12-04 Learn: a member who left mid-challenge 2 came back a few moves
 * earlier, at the last saved ply, under "Challenge 1 / 3"). The resume point is the START OF THE CURRENT CHALLENGE: the
 * prompt of the first checkpoint after the saved ply (the position before it, in `guess`), so the member is back at the
 * decision they were working on, however far the saved ply lagged; after the last checkpoint, the saved ply itself.
 */
export function resumePlyOf(lesson: LessonScript, ply: number): number {
  const next = checkpointPlies(lesson).find((c) => c > ply);
  return next !== undefined && next - 1 >= ply && next - 1 < lesson.endPly ? next - 1 : ply;
}

/** A new run: `watch` paused at `startPly`, or a resume at its current challenge (`resumePlyOf`, in `guess`). */
export function initLessonState(lesson: LessonScript, o: InitOptions): LessonState {
  const r = o.resume?.ply;
  const pl =
    typeof r === "number" && Number.isInteger(r) && r >= lesson.startPly && r < lesson.endPly ? resumePlyOf(lesson, r) : lesson.startPly;
  const base: LessonState = {
    runId: o.runId,
    pl,
    phase: nextIsCheckpoint(lesson, pl) ? "guess" : "watch",
    playing: false,
    speed: o.speed ?? 1,
    story: false,
    hint: false,
    wrongs: 0,
    wrong: null,
    answer: null,
    results: {},
    hints: 0,
    shown: 0,
    firstTry: 0,
    completed: false,
    startedAt: o.now,
    seq: 0,
    events: [],
  };
  return emit(base, { type: "start", resume: o.resume !== undefined, contentVersion: lesson.contentVersion });
}

/** The hint of checkpoint `ply` was used earlier in this run (and the checkpoint is still open). */
const hintedAt = (s: Pick<LessonState, "hinted">, ply: number) => (s.hinted ?? []).includes(ply);

const durationOf = (s: LessonState, at: number | undefined) =>
  at === undefined ? 0 : Math.min(DURATION_MAX_MS, Math.max(0, Math.round(at - s.startedAt)));

function toDone(s: LessonState, lesson: LessonScript, at: number | undefined): LessonState {
  const next: LessonState = { ...s, pl: lesson.endPly, phase: "done", playing: false, hint: false, wrongs: 0, wrong: null };
  if (s.completed) return next;
  return emit({ ...next, completed: true }, { type: "complete", hints: s.hints, shown: s.shown, firstTry: s.firstTry, durationMs: durationOf(s, at) });
}

/** One ply forward from watch/answered: into `guess` before a checkpoint, `done` after `endPly`. */
function advance(s: LessonState, lesson: LessonScript, at: number | undefined): LessonState {
  if (s.pl >= lesson.endPly) return toDone(s, lesson, at);
  if (nextIsCheckpoint(lesson, s.pl)) return { ...s, phase: "guess", playing: false, hint: hintedAt(s, s.pl + 1), wrongs: 0, wrong: null };
  const pl = s.pl + 1;
  if (pl >= lesson.endPly) return toDone({ ...s, pl }, lesson, at);
  return emit({ ...s, pl, phase: "watch", wrong: null }, { type: "position", ply: pl });
}

/** The checkpoint at `pl + 1` is resolved: its ply is played and autoplay resumes. */
function resolve(s: LessonState, lesson: LessonScript, via: "move" | "also" | "shown", uci: string, at: number | undefined): LessonState {
  const step = stepAt(lesson, s.pl + 1)!;
  let next: LessonState = s;
  if (next.results[step.ply] === undefined) {
    const result: CheckpointResult = via === "shown" ? "shown" : s.hint ? "hint" : s.wrongs > 0 ? "after_wrong" : "first_try";
    const results = { ...s.results, [step.ply]: result };
    const { hints, shown, firstTry } = countResults(results);
    next = emit({ ...s, results, hints, shown, firstTry }, { type: "checkpoint", ply: step.ply, result });
  }
  const pl = step.ply;
  const hinted = (next.hinted ?? []).filter((p) => p !== pl);
  next = { ...next, pl, hint: false, hinted, wrongs: 0, wrong: null, answer: { ply: pl, via, uci, san: step.san } };
  if (pl >= lesson.endPly) return toDone(next, lesson, at);
  return emit({ ...next, phase: "answered", playing: true }, { type: "position", ply: pl });
}

/** Legal from the position after `pl`, by the side to move: `{san, from, to}`, else null. */
function tryMove(fen: string, uci: string): { san: string; from: string; to: string } | null {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
  try {
    const m = new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length === 5 ? { promotion: uci[4] } : {}) });
    return { san: m.san, from: m.from, to: m.to };
  } catch {
    return null;
  }
}

/** The pure transition. Actions that do not apply in the current phase return `s` unchanged. */
export function lessonReducer(s: LessonState, action: LessonAction, lesson: LessonScript): LessonState {
  switch (action.type) {
    case "PLAY":
      return s.phase === "watch" || s.phase === "answered" ? (s.playing ? s : { ...s, playing: true }) : s;
    case "PAUSE":
      return s.playing ? { ...s, playing: false } : s;
    case "TICK":
      return s.playing && (s.phase === "watch" || s.phase === "answered") ? advance(s, lesson, action.at) : s;
    case "NEXT":
      return s.phase === "watch" || s.phase === "answered" ? advance({ ...s, playing: false }, lesson, action.at) : s;
    case "PREV": {
      if (s.pl <= lesson.startPly) return s.playing ? { ...s, playing: false } : s;
      const pl = s.pl - 1;
      const back: LessonState = { ...s, pl, phase: "watch", playing: false, hint: false, wrongs: 0, wrong: null, answer: null };
      return emit(back, { type: "position", ply: pl });
    }
    case "MOVE": {
      if (!isGuessing(s)) return s;
      const step = stepAt(lesson, s.pl + 1);
      if (!step?.checkpoint) return s;
      const fen = fenAt(lesson, s.pl);
      if (new Chess(fen).turn() !== lesson.legendColor) return s;
      const uci = action.uci.toLowerCase();
      const played = tryMove(fen, uci);
      if (!played) return s;
      if (uci === step.uci.toLowerCase()) return resolve(s, lesson, "move", uci, action.at);
      if (step.checkpoint.alsoAccept.some((a) => a.toLowerCase() === uci)) return resolve(s, lesson, "also", uci, action.at);
      return { ...s, phase: "wrong", wrongs: s.wrongs + 1, wrong: { uci, ...played } };
    }
    case "HINT": {
      if (!isGuessing(s) || s.hint) return s;
      const ply = s.pl + 1;
      return { ...s, hint: true, hinted: hintedAt(s, ply) ? s.hinted : [...(s.hinted ?? []), ply] };
    }
    case "RESTORE_HINTS": {
      const open = action.plies.filter((p) => Number.isInteger(p) && s.results[p] === undefined && !!stepAt(lesson, p)?.checkpoint);
      if (open.length === 0) return s;
      const hinted = [...new Set([...(s.hinted ?? []), ...open])].sort((a, b) => a - b);
      return { ...s, hinted, hint: s.hint || (isGuessing(s) && hinted.includes(s.pl + 1)) };
    }
    case "SHOW": {
      if (!isGuessing(s)) return s;
      const step = stepAt(lesson, s.pl + 1);
      return step?.checkpoint ? resolve(s, lesson, "shown", step.uci, action.at) : s;
    }
    case "TOGGLE_STORY":
      return { ...s, story: !s.story };
    case "CLOSE_STORY":
      return s.story ? { ...s, story: false } : s;
    case "CYCLE_SPEED":
      return { ...s, speed: s.speed === 1 ? 1.5 : s.speed === 1.5 ? 2 : 1 };
    case "SET_SPEED":
      return s.speed === action.speed ? s : { ...s, speed: action.speed };
    case "RESTART":
      return initLessonState(lesson, { runId: action.runId, now: action.at, speed: s.speed });
  }
}

/** `lessonReducer` bound to one lesson, for `useReducer`. */
export function createLessonReducer(lesson: LessonScript): (s: LessonState, a: LessonAction) => LessonState {
  return (s, a) => lessonReducer(s, a, lesson);
}

// ── Autoplay ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The delay before the next autoplay ply, or null when nothing autoplays. */
export function autoplayDelayMs(s: Pick<LessonState, "playing" | "phase" | "speed">): number | null {
  return s.playing && (s.phase === "watch" || s.phase === "answered") ? AUTOPLAY_BASE_MS / s.speed : null;
}

export interface AutoplayDeps {
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/**
 * The autoplay clock (§9.1: drift ≤ 50 ms per step). Each schedule is anchored when playing starts (or the speed or
 * run changes): tick k is due at `anchor + k × 2000/speed`, so a late timer shortens the next delay instead of pushing
 * every later ply back. A timer more than a whole step late (a background tab) re-anchors instead of catching up.
 * Call `sync()` after every state change (and on mount); `stop()` on unmount.
 */
export function createAutoplay(getState: () => LessonState, dispatch: (a: LessonAction) => void, deps: AutoplayDeps = {}) {
  const now = deps.now ?? (() => Date.now());
  const set = deps.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clear = deps.clearTimeout ?? ((h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>));
  let handle: unknown = null;
  let key = "";
  let anchor = 0;
  let k = 0;

  const cancel = () => {
    if (handle !== null) clear(handle);
    handle = null;
  };

  function sync(): void {
    const s = getState();
    const d = autoplayDelayMs(s);
    if (d === null) {
      cancel();
      key = "";
      return;
    }
    const id = `${s.runId}|${s.speed}`;
    if (id !== key) {
      cancel();
      key = id;
      anchor = now();
      k = 0;
    }
    if (handle !== null) return;
    const dueAt = anchor + (k + 1) * d;
    handle = set(() => {
      handle = null;
      const at = now();
      if (at - dueAt > d) {
        anchor = at;
        k = 0;
      } else {
        k += 1;
      }
      dispatch({ type: "TICK", at });
      sync();
    }, Math.max(0, dueAt - now()));
  }

  return {
    sync,
    stop(): void {
      cancel();
      key = "";
    },
  };
}

// ── The view (what S7 renders from a state) ────────────────────────────────────────────────────────────────────

export interface LessonView {
  fen: string;
  /** The ply just played (from, to), or null at `startPly`. */
  lastMove: readonly [string, string] | null;
  orient: LessonColor;
  /** The colour the board accepts moves for (the legend's while guessing), else null. */
  movable: LessonColor | null;
  /** The aside's text: intro, the ply's narration, the prompt, the wrong-move line, the answer, the outro. */
  text: string;
  /** Narration is announced (aria-live) only when paused, at checkpoints and at the end. */
  announce: boolean;
  /** The badge on the square of a resolved checkpoint ply. */
  badge: { square: string; quality: string } | null;
  rings: { square: string; kind: "wrong" | "hint" }[];
  challenge: { current: number; total: number; label: string; aria: string; chips: ("done" | "current" | "pending")[] };
  stars: number;
  starsLine: string;
  /** "Lesson finished · 2 of 3 stars" (done only). */
  doneLine: string | null;
  boardLabel: string;
  primary: { kind: "play" | "resume" | "pause" | "guess" | "finish"; label: string };
  showMeLabel: string;
  canPrev: boolean;
  canNext: boolean;
  canHint: boolean;
  /** 0–1 through `(startPly, endPly]`. */
  progress: number;
}

/** Everything the player renders, derived from the state (no React; the player's components only lay it out). */
export function lessonView(s: LessonState, lesson: LessonScript): LessonView {
  const short = lesson.legend.short;
  const guessing = isGuessing(s);
  const step = s.pl > lesson.startPly ? stepAt(lesson, s.pl) : null;
  const next = stepAt(lesson, s.pl + 1);

  let text: string;
  if (s.phase === "done") text = lesson.outro;
  else if (s.phase === "wrong" && s.wrong) text = `Not ${possessive(short)} move: ${s.wrong.san}. ${next?.checkpoint?.hint ?? ""}`.trimEnd();
  else if (s.phase === "guess") text = next?.checkpoint?.prompt ?? "";
  else if (s.phase === "answered" && s.answer && step?.checkpoint) {
    const said = s.answer.via === "shown" ? (step.narration ?? step.checkpoint.correctText) : step.checkpoint.correctText || (step.narration ?? "");
    text = s.answer.via === "also" ? `Also strong. ${short} played ${step.san}. ${said}`.trimEnd() : said;
  } else if (s.pl <= lesson.startPly) text = lesson.intro;
  else text = step?.narration ?? "";

  const rings: LessonView["rings"] = [];
  if (s.phase === "wrong" && s.wrong) rings.push({ square: s.wrong.from, kind: "wrong" }, { square: s.wrong.to, kind: "wrong" });
  if (guessing && s.hint && next) rings.push({ square: next.uci.slice(0, 2), kind: "hint" });

  const badge = step?.checkpoint && s.results[step.ply] !== undefined ? { square: step.uci.slice(2, 4), quality: step.checkpoint.badge } : null;

  const cps = checkpointPlies(lesson);
  const doneCount = cps.filter((p) => p <= s.pl).length;
  // fix-r3: the challenge being worked on — the next unresolved one while watching or guessing, the one just resolved
  // while its answer shows, the last at the end (it read "Challenge 1 / 3" between challenges 1 and 2).
  const current = Math.min(cps.length, Math.max(1, s.phase === "done" ? cps.length : s.phase === "answered" ? doneCount : doneCount + 1));
  const chips = cps.map((p) => (p <= s.pl ? "done" : guessing && p === s.pl + 1 ? "current" : "pending") as "done" | "current" | "pending");

  const stars = starsFor(s);
  const label = step ? moveLabel(step.ply, step.san) : null;
  const legendMove = `${possessive(short)} Move`;
  const primary: LessonView["primary"] =
    s.phase === "done"
      ? { kind: "finish", label: "Finish Lesson" }
      : guessing
        ? { kind: "guess", label: `Play ${legendMove} on the Board` }
        : s.playing
          ? { kind: "pause", label: "Pause" }
          : s.pl <= lesson.startPly
            ? { kind: "play", label: "Play Lesson" }
            : { kind: "resume", label: "Resume" };

  const span = Math.max(1, lesson.endPly - lesson.startPly);
  return {
    fen: fenAt(lesson, s.pl),
    lastMove: step ? [step.uci.slice(0, 2), step.uci.slice(2, 4)] : null,
    orient: lesson.legendColor,
    movable: guessing ? lesson.legendColor : null,
    text,
    announce: !s.playing || s.phase !== "watch",
    badge,
    rings,
    challenge: { current, total: cps.length, label: `Challenge ${current} / ${cps.length}`, aria: `Challenge ${current} of ${cps.length}`, chips },
    stars,
    starsLine: `${stars} of ${MAX_STARS} stars so far`,
    doneLine: s.phase === "done" ? `Lesson finished · ${stars} of ${MAX_STARS} stars` : null,
    boardLabel: label ? `Lesson board. After ${label}` : "Lesson board. Start position",
    primary,
    showMeLabel: `Show Me ${legendMove}`,
    canPrev: s.pl > lesson.startPly,
    canNext: s.phase === "watch" || s.phase === "answered",
    canHint: guessing && !s.hint,
    progress: Math.min(1, Math.max(0, (s.pl - lesson.startPly) / span)),
  };
}
