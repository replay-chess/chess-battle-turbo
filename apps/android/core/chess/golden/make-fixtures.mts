// Writes the web's own fixtures and what the web's code answers for them, for the Kotlin tests to repeat
// (src/test/resources/golden). make-golden.mts does the same for the rules of chess.
//
//   cd apps/android/core/chess && ../../../../apps/web/node_modules/.bin/tsx golden/make-fixtures.mts
//
// Run it again when one of the web files imported here changes. Do not edit the output.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "../../../../../packages/game-core/src/rules/chess";
import { mulberry32 } from "../../../../../packages/game-core/src/bot/strength";
import { hintText } from "../../../../../packages/chess-analysis/src/coach/hint";
import { encodeCp, encodeMate } from "../../../../../packages/chess-analysis/src/codec";
import { bestDecisionText } from "../../../../../packages/chess-analysis/src/text/clean";
import { exchangeGain } from "../../../../../packages/chess-analysis/src/text/facts";
import { plyReason } from "../../../../../packages/chess-analysis/src/text/reasons";
import { winPct } from "../../../../../packages/chess-analysis/src/winpct";
import { stepHints } from "../../../../../packages/chess-training/src/explain";
import { initLessonState, lessonReducer, lessonView, type LessonAction, type LessonScript, type LessonState, type LessonStep } from "../../../../../packages/chess-training/src/lesson/machine";
import { buildCompleteSentence } from "../../../../../packages/chess-training/src/lesson/sentence";
import { extendResultFixture, sessionPayloadFixture } from "../../../../../packages/contracts/src/http/fixtures/p05";
import { REVIEW_FIXTURE_STATES, reviewFixture } from "../../../../../packages/contracts/src/http/fixtures/review";
import * as model from "../../../../../apps/web/features/review/model";
import * as moments from "../../../../../apps/web/features/review/moments";
import * as copy from "../../../../../apps/web/features/review/copy";
import { flagsOf, initialRun, step, viewOf, type ItemRun, type RunEvent } from "../../../../../apps/web/features/train/machine";
import { prepareItem } from "../../../../../apps/web/features/train/validate";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "../src/test/resources/golden");
const fixtures = path.join(here, "../../../../../packages/chess-fixtures");
const write = (name: string, value: unknown) => writeFileSync(path.join(out, name), `${JSON.stringify(value, null, 1)}\n`);
const sha = (lines: string[]) => createHash("sha256").update(lines.join("\n")).digest("hex");
const pair = (p: readonly [string, string] | readonly string[] | null | undefined) => (p ? p.join("") : "-");
const picker = (rng: () => number) => <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;

type Puzzle = { fen: string; moves: string[]; theme: string };
const puzzles: Puzzle[] = readdirSync(path.join(fixtures, "puzzles"))
  .filter((f) => f.endsWith(".json"))
  .sort()
  .flatMap((f) => {
    const { with: rows } = JSON.parse(readFileSync(path.join(fixtures, "puzzles", f), "utf8")) as { with: [string, string, string][] };
    return rows.slice(0, 6).map(([, fen, moves]) => ({ fen, moves: moves.split(" "), theme: f.replace(".json", "") }));
  });

// ── The trainer: the fixtures of its tests, and random clicks through real puzzles ──

const fork = sessionPayloadFixture("puzzles").items[0]!;
const forkBase = new Chess(fork.fen);
forkBase.move({ from: fork.setup[0]!.slice(0, 2), to: fork.setup[0]!.slice(2, 4) });

function trainerRun(seed: number) {
  const rng = mulberry32(1000 + seed);
  const pick = picker(rng);
  const puzzle = puzzles[(seed * 7) % puzzles.length]!;
  const isReview = seed % 3 === 0;
  const board = new Chess(puzzle.fen);
  board.move({ from: puzzle.moves[0]!.slice(0, 2), to: puzzle.moves[0]!.slice(2, 4), promotion: puzzle.moves[0]![4] });
  const base = board.fen();
  const legal = () => board.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
  const item = {
    ...fork,
    itemId: `g${seed}`,
    kind: isReview ? "review_position" : "puzzle",
    fen: isReview ? base : puzzle.fen,
    setup: isReview ? [] : [puzzle.moves[0]!],
    solution: puzzle.moves.slice(1),
    accept: isReview ? [pick(legal()), pick(legal()), "a1a1", puzzle.moves[1]!] : [],
    lastMove: isReview ? [puzzle.moves[0]!.slice(0, 2), puzzle.moves[0]!.slice(2, 4)] : null,
    text: { hint: "HINT.", stepHints: seed % 2 ? ["HINT.", "SECOND.", "THIRD."] : undefined, look: null, correct: "CORRECT.", wrongGameMove: seed % 4 ? "GAME MOVE." : null, verified: seed % 2 === 0 },
  } as unknown as typeof fork;
  const gameMove = pick(legal());
  const p = prepareItem(item)!;
  let run: ItemRun = initialRun(p, gameMove);
  const events: string[] = [];
  const lines: string[] = [];
  const note = () => {
    const v = viewOf(item, p, run);
    const f = flagsOf(run, item);
    lines.push(
      [
        run.phase, run.ply, run.hints, run.wrongs, run.wrongMoves.join(","), run.shown, v.fen, pair(v.lastMove), v.check ?? "-",
        Object.entries(v.highlights).map(([sq, c]) => `${sq}=${c}`).sort().join(","),
        Object.keys(v.rings).join(""), v.arrows.map((a) => `${a.from}${a.to}`).join(""), v.badge ? `${v.badge.sq}${v.badge.kind}` : "-",
        v.mover ?? "-", v.status, v.coach ? `${v.coach.text}/${v.coach.tone}/${v.coach.verified}` : "-", v.hintNote ?? "-", v.hint.label,
        v.hint.disabled, v.suggested ?? "-", v.gradeNote ?? "-", v.streakReset, v.tried, f.acceptedNonBest, v.score, v.firstTry,
      ].join("|"),
    );
  };
  note();
  for (let i = 0; i < 40 && run.phase !== "graded"; i++) {
    const roll = rng();
    let ev: RunEvent;
    let name: string;
    if (run.phase === "setup" || run.phase === "reply" || run.phase === "sol") {
      ev = run.phase === "setup" ? { type: "setup_done" } : run.phase === "reply" ? { type: "reply_done" } : { type: "sol_step" };
      name = "tick";
      if (roll < 0.12) [ev, name] = roll < 0.06 ? [{ type: "show_solution" }, "solution"] : [{ type: "hint" }, "hint"];
    } else if (roll < 0.45) {
      board.load(run.ply === 0 ? base : p.line[run.ply - 1]!.fen);
      const uci = pick(roll < 0.1 ? [gameMove, "e2e4", "zz"] : legal());
      [ev, name] = [{ type: "move", uci }, `move ${uci}`];
    } else if (roll < 0.75) {
      const uci = p.line[run.ply]?.uci ?? "a1a2";
      [ev, name] = [{ type: "move", uci }, `move ${uci}`];
    } else if (roll < 0.86) [ev, name] = [{ type: "hint" }, "hint"];
    else if (roll < 0.98) [ev, name] = [{ type: "retry" }, "retry"];
    else [ev, name] = [{ type: "show_solution" }, "solution"];
    run = step(p, run, ev);
    events.push(name);
    note();
  }
  const { fen, kind, setup, solution, accept, lastMove, text } = item;
  return { item: { fen, kind, setup, solution, accept, lastMove, text }, gameMove, events, end: run.phase, answers: sha(lines) };
}

write("train.json", {
  bank: sessionPayloadFixture("bank"),
  puzzles: sessionPayloadFixture("puzzles"),
  extend: extendResultFixture(),
  forkStepHints: stepHints({ fen: forkBase.fen(), solution: fork.solution, theme: fork.theme.key, kind: "puzzle" }),
  runs: Array.from({ length: 120 }, (_, seed) => trainerRun(seed)),
});

// ── The hints of the coach, the exchanges behind them and the reasons of a graded move ──

function hintOf(puzzle: Puzzle, seed: number) {
  const pick = picker(mulberry32(5000 + seed));
  const chess = new Chess(puzzle.fen);
  const plies = seed % 3 === 0 ? 1 : seed % 3;
  for (const uci of puzzle.moves.slice(0, plies)) chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const fen = chess.fen();
  const mover = chess.turn();
  const legal = chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
  const best = seed % 3 === 2 && legal.length ? pick(legal) : (puzzle.moves[plies] ?? pick(legal));
  const evalBefore = seed % 5 === 0 ? encodeMate(seed % 2 ? "w" : "b", seed % 4) : encodeCp((seed * 137) % 900 - 450);
  const text = (level: 1 | 2) => {
    const r = hintText({ fen, bestUci: best, level });
    return r.ok ? r.hint.text : r.code;
  };
  const winBefore = winPct(mover === "w" ? evalBefore : -evalBefore);
  return {
    fen,
    best,
    evalBefore,
    hints: [text(1), text(2)],
    gain: exchangeGain(fen, best),
    reasons: [2, 4, 11].map((code) => plyReason({ code: code as 2 | 4 | 11, fenBefore: fen, bestUci: best, evalBefore, mover, winBefore })),
  };
}

write("hints.json", puzzles.flatMap((p, i) => (p.moves.length > 2 ? [hintOf(p, i)] : [])));

// ── The review screen ──

function reviewOf(state: (typeof REVIEW_FIXTURE_STATES)[number]) {
  const dto = reviewFixture(state);
  const plies = model.reviewPlies(dto);
  const a = dto.analysis;
  const cell = (c: model.MoveCell | null) => (c ? `${c.ply}:${c.text}:${c.key ?? "-"}` : "-");
  const boards: string[] = [];
  for (const moment of dto.review?.moments ?? []) {
    const line = moments.lineOf(plies.fens[moment.ply]!, moment.line);
    const other = new Chess(plies.fens[moment.ply]!).moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`)[3]!;
    const states: [moments.MomentPhase, string | null, string | null, number][] = [
      ["ask", null, null, -1],
      ["tried", other, null, -1],
      ["pickLine", null, null, -1],
      ["found", null, moment.bestUci, -1],
      ["found_retry", other, other, -1],
      ["reveal", null, null, -1],
      ...Array.from({ length: line.length + 2 }, (_, n) => ["line", null, null, n] as [moments.MomentPhase, null, null, number]),
    ];
    for (const [phase, tried, accepted, lineN] of states) {
      const b = moments.momentBoard({ plies, moment, phase, tried, accepted, lineN });
      boards.push(
        [
          moment.ply, phase, tried ?? "-", accepted ?? "-", lineN, b.fen, pair(b.lastMove), b.check ?? "-", b.badge ? `${b.badge.sq}${b.badge.kind}${b.badge.label}` : "-",
          b.arrows.map((x) => `${x.from}${x.to}`).join(","), Object.keys(b.rings).join(","), Object.keys(b.highlights).join(","), b.mover ?? "-", b.label, b.position,
        ].join("|"),
      );
    }
    boards.push(moments.playedRow(moment), moments.bestRow(moment), moments.foundLine(moment, "Qx", "alt"), moments.foundLine(moment, "Qx", "best"));
  }
  return {
    state,
    dto,
    plies: plies.fens.map((fen, k) =>
      [
        fen, plies.checks[k] ?? "-", model.evalAt(a, k) ?? "-", model.evalWords(model.evalAt(a, k)), model.whiteShare(model.evalAt(a, k)),
        ...(model.evalAt(a, k) === null ? [] : [model.scoreText(model.evalAt(a, k)!, "w"), model.scoreText(model.evalAt(a, k)!, "b")]),
        ...(k < plies.san.length ? [model.moveText(plies, k), model.moverOf(plies, k), model.judgementAt(a, k) ?? "-", model.bestUciAt(a, k) ?? "-", model.reasonAt(plies, a, k)] : []),
      ].join("|"),
    ),
    rows: model.moveRows(plies, a).map((r) => `${r.no} ${cell(r.w)} ${cell(r.b)}`),
    strips: [-1, 0, 2, 20, plies.san.length - 1].map((ply) => model.stripCells(plies, a, ply).map(cell).join(" ")),
    graphs: a ? (["w", "b"] as const).map((side) => { const g = model.graphOf(a, plies, side); return { line: g.line, ticks: g.ticks.map((t) => `${t.x.toFixed(3)} ${t.ply} ${t.key}`) }; }) : [],
    counts: a?.counts ? (["w", "b"] as const).map((side) => model.countRows(a.counts, side).map((r) => `${r.key} ${r.you} ${r.opp}`)) : [],
    progress: [model.progressOf(a, false), model.progressOf(a, true, { at: 2, of: 3 })].map((p) => `${p.pct} ${p.movesDone} ${p.movesTotal}`),
    meta: copy.reviewMeta("Rapid 10+0", dto.game.opening ?? null, "0–1 resigned"),
    clean: dto.review ? [true, false].map((lost) => copy.cleanText(lost, dto.review!.bestDecision ?? null, dto.review!.summary ?? [])) : [],
    boards,
  };
}

write("review.json", {
  states: REVIEW_FIXTURE_STATES.map(reviewOf),
  decisions: [1, 2, 3].flatMap((code) => [29_997, -29_997, 120].map((evalAfter) => bestDecisionText({ ply: 30, startPly: 1, san: "Qb8+", code: code as 1 | 2 | 3, evalAfter, member: "w" }))),
  opening: ["Two Knights Defense: Main Line", "English Opening", "System", "Ruy Lopez", "Queen's Gambit Declined"].map((name) => [name, copy.shortOpening(name)]),
  queued: [null, 0, 0.4, 20.5, 59.6, 60, 89, 90, 150].map((eta) => copy.queuedLine(eta)),
});

// ── The lesson player: random clicks through the Opera Game ──

function operaLesson(): LessonScript {
  const chess = new Chess();
  chess.loadPgn(readFileSync(path.join(fixtures, "pgn/rules/checkmate-opera.pgn"), "utf8"));
  const history = chess.history({ verbose: true });
  const checkpoints: Record<number, [prompt: string, hint: string, badge: string, alsoAccept: string[]]> = {
    25: ["Your turn. Black has guarded d7 twice. What did Morphy play?", "Count the attackers and defenders of d7. Can you remove one?", "best", ["b5d7"]],
    31: ["Your turn. Only one black piece guards d8. What did Morphy play?", "A check that the knight must answer. It is a sacrifice.", "brilliant", []],
    33: ["Your turn. Finish it the way Morphy did.", "The rook on d1 has a clear path.", "best", []],
  };
  const steps: LessonStep[] = [];
  for (let ply = 19; ply <= 33; ply++) {
    const m = history[ply - 1]!;
    const c = checkpoints[ply];
    steps.push({
      ply,
      san: m.san,
      uci: `${m.from}${m.to}${m.promotion ?? ""}`,
      fen: m.after,
      narration: ply % 4 === 0 || ply === 33 ? null : `Narration ${ply}.`,
      checkpoint: c ? { prompt: c[0], hint: c[1], correctText: ply === 31 ? "" : `Correct ${ply}.`, badge: c[2], alsoAccept: c[3] } : null,
    });
  }
  return { legend: { short: "Morphy" }, legendColor: "w", startPly: 18, endPly: 33, startFen: history[17]!.after, steps, intro: "Intro.", outro: "Outro.", contentVersion: 3 };
}

function lessonRun(lesson: LessonScript, seed: number) {
  const rng = mulberry32(9000 + seed);
  const pick = picker(rng);
  let at = 1_000_000;
  const resume = seed % 4 === 0 ? { ply: pick([null, 18, 21, 24, 28, 30, 32, 33, 40]) } : undefined;
  let s: LessonState = initLessonState(lesson, { runId: `run-${seed}`, now: at, resume });
  const actions: string[] = [];
  const lines: string[] = [];
  const note = () => {
    const v = lessonView(s, lesson);
    lines.push(
      [
        s.runId, s.pl, s.phase, s.playing, s.speed, s.story, s.hint, (s.hinted ?? []).join(","), s.wrongs, s.wrong ? `${s.wrong.uci}${s.wrong.san}` : "-",
        s.answer && s.phase === "answered" ? `${s.answer.ply}${s.answer.via}` : "-", Object.entries(s.results).map(([p, r]) => `${p}=${r}`).join(","), s.hints, s.shown, s.firstTry, s.completed, s.seq,
        JSON.stringify(s.events[s.events.length - 1]), v.fen, pair(v.lastMove), v.movable ?? "-", v.text, v.announce, v.badge ? `${v.badge.square}${v.badge.quality}` : "-",
        v.rings.map((r) => `${r.square}${r.kind}`).join(","), v.challenge.label, v.challenge.aria, v.challenge.chips.join(","), v.stars, v.starsLine, v.doneLine ?? "-", v.boardLabel,
        v.primary.kind, v.primary.label, v.showMeLabel, v.canPrev, v.canNext, v.canHint, v.progress.toFixed(4), buildCompleteSentence(s.results, lesson.steps, lesson.legend),
      ].join("|"),
    );
  };
  note();
  for (let i = 0; i < 90; i++) {
    at += Math.floor(rng() * 5000);
    const roll = rng();
    let a: LessonAction;
    let name: string;
    const guessing = s.phase === "guess" || s.phase === "wrong";
    if (guessing && roll < 0.55) {
      const chess = new Chess(lessonView(s, lesson).fen);
      const legal = chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
      const next = lesson.steps.find((x) => x.ply === s.pl + 1)!;
      const uci = roll < 0.2 ? next.uci : roll < 0.25 ? pick([...(next.checkpoint?.alsoAccept ?? []), "e8e7", "zz"]) : pick(legal);
      [a, name] = [{ type: "MOVE", uci, at }, `MOVE ${uci}`];
    } else if (roll < 0.62 && !guessing) [a, name] = s.playing ? [{ type: "TICK", at }, "TICK"] : roll < 0.4 ? [{ type: "NEXT", at }, "NEXT"] : [{ type: "PLAY", at }, "PLAY"];
    else if (roll < 0.7) [a, name] = [{ type: "HINT", at }, "HINT"];
    else if (roll < 0.76) [a, name] = [{ type: "SHOW", at }, "SHOW"];
    else if (roll < 0.86) [a, name] = [{ type: "PREV", at }, "PREV"];
    else if (roll < 0.9) [a, name] = [{ type: "PAUSE", at }, "PAUSE"];
    else if (roll < 0.92) [a, name] = [{ type: "TOGGLE_STORY", at }, "STORY"];
    else if (roll < 0.93) [a, name] = [{ type: "CLOSE_STORY", at }, "CLOSE_STORY"];
    else if (roll < 0.96) [a, name] = [{ type: "CYCLE_SPEED", at }, "SPEED"];
    else if (roll < 0.98) {
      const plies = [pick([25, 31, 33, 26]), pick([25, 31, 33, 99])];
      [a, name] = [{ type: "RESTORE_HINTS", plies, at }, `RESTORE ${plies.join(",")}`];
    } else [a, name] = [{ type: "RESTART", runId: `run-${seed}-${i}`, at }, `RESTART run-${seed}-${i}`];
    s = lessonReducer(s, a, lesson);
    actions.push(`${at} ${name}`);
    note();
  }
  return { resume: resume ? resume.ply : "none", actions, end: `${s.phase} ${s.pl}`, answers: sha(lines) };
}

const lesson = operaLesson();
write("lesson.json", { lesson, runs: Array.from({ length: 80 }, (_, seed) => lessonRun(lesson, seed)) });
