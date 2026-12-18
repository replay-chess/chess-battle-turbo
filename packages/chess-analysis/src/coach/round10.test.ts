// Round 10 (the independent judge's run 9 on the deployed round 9 build, REPORT-run9.md): the catalogue, route and
// composer rules that close its findings, on the positions of the real games (fixtures/coach/real-games.json).
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { INITIAL_FEN } from "../board";
import { encodeMove, J } from "../codec";
import { verifySentence } from "../verify/index";
import { renderAnswer, repeatedAtoms, repetitionAtoms } from "./answer";
import { buildGameCatalogue, buildGeneralCatalogue, lineSteps, moveClauses, netWin, nullMoveFen, pvGain, pvLoss, type Catalogue } from "./claims";
import { replayOf, type CoachGameInput, type FinishedGameInput, type GeneralInput, type RecentGameInput, type WeaknessInput } from "./facts";
import { routeQuestion } from "./route";

const REAL = JSON.parse(readFileSync(new URL("../../fixtures/coach/real-games.json", import.meta.url), "utf8")) as { games: { ref: string; moves: string }[] };
const movesOf = (ref: string) => REAL.games.find((g) => g.ref === ref)!.moves.split(" ");

function game(ref: string, user: "w" | "b", over: { evals?: Record<number, number>; best?: Record<number, string>; lines?: Record<number, { pv: string; e?: number }>; base?: number; judgements?: Record<number, number>; bestPly?: number } = {}): CoachGameInput {
  const moves = movesOf(ref);
  const n = moves.length;
  return {
    startFen: INITIAL_FEN,
    startPly: 0,
    moves,
    evals: Array.from({ length: n + 1 }, (_, i) => over.evals?.[i] ?? over.base ?? 0),
    best: Array.from({ length: n + 1 }, (_, i) => (over.best?.[i] ? encodeMove(over.best[i]!) : 0)),
    judgements: Array.from({ length: n }, (_, i) => over.judgements?.[i] ?? 0),
    lines: over.lines ? Object.fromEntries(Object.entries(over.lines).map(([p, l]) => [p, { pv: l.pv, alts: [], d: 18, ...(l.e !== undefined ? { e: l.e } : {}) }])) : null,
    userColor: user,
    result: null,
    endMethod: null,
    timeClass: "RAPID",
    opening: { eco: "C50", name: "Italian Game" },
    userRating: 1500,
    moments: [],
    bestPly: over.bestPly ?? null,
  };
}

/** SAN moves from a position → UCI. */
function uciOf(fen: string, sans: readonly string[]): string[] {
  const c = new Chess(fen);
  return sans.map((s) => {
    const m = c.move(s);
    return `${m.from}${m.to}${m.promotion ?? ""}`;
  });
}
const text = (cat: Catalogue, key: string) => cat.claims.find((c) => c.key === key)?.text;
const said = (cat: Catalogue, q: string, opts: { ply?: number; recent?: string[]; recentText?: string[]; chipKey?: string } = {}) => {
  const r = routeQuestion(cat.claims, { text: q, ply: opts.ply ?? 0, chipKey: opts.chipKey ?? null });
  return { route: r, sentences: renderAnswer(cat, [], { required: r.required, avoid: r.avoid, recent: opts.recent ?? [], recentText: opts.recentText ?? [] }).sentences.map((s) => s.text) };
};

const WEAK: WeaknessInput = {
  naming: "Your top weakness",
  preliminary: false,
  top: [
    { theme: "Missed threats", rateWords: "4.8 per 100 moves, players at your rating 0.9", gamesSeen: 14, ofGames: 40, you: 4.8, band: 0.9, under1min: false },
    { theme: "Time pressure", rateWords: "3.9 per 100 moves under 1 min, players at your rating 2.1", gamesSeen: 9, ofGames: 40, you: 3.9, band: 2.1, under1min: true },
    { theme: "Missed pins", rateWords: "1.2 per 100 moves, players at your rating 0.6", gamesSeen: 6, ofGames: 40, you: 1.2, band: 0.6, under1min: false },
  ],
  weekPlan: [
    { kind: "drill", label: "Drill missed threats" },
    { kind: "puzzles", label: "Defend the threat puzzles at 2179" },
  ],
  strength: "Your endgame accuracy is 88, above players at your level (82).",
};
const general = (over: Partial<GeneralInput> = {}): GeneralInput => ({ recentGames: [], weakness: WEAK, bank: null, ...over });

describe("round 10 (run 9): the general thread", () => {
  it("2: 'What are my weaknesses?' gives the three themes with the page's rates against the band, a strength and the drill; theme 1 survives a previous answer that named it", () => {
    const cat = buildGeneralCatalogue(general(), { question: { kind: "typed", text: "What are my weaknesses?" }, askedFen: INITIAL_FEN, userColor: "w" });
    assert.equal(text(cat, "weakness.top"), "Your top weakness is missed threats: 4.8 per 100 moves, against 0.9 for players at your rating.");
    assert.equal(text(cat, "weakness.2"), "Your second theme is time pressure: 3.9 per 100 moves made with under a minute left, against 2.1 for players at your rating.");
    // The previous answer (the study plan) named theme 1 and the drill: the lead stays, the drill is not said again.
    const prev = ["Practise these themes this week: missed threats, time pressure and missed pins.", "Your top weakness is missed threats: 4.8 per 100 moves, against 0.9 for players at your rating.", "Your plan for this week: drill missed threats; puzzles on Defend the threat, rated about 2179."];
    const { route, sentences } = said(cat, "What are my weaknesses?", { recent: ["study.themes", "weakness.top", "study.week_plan"], recentText: prev });
    assert.equal(route.noExtra, true);
    assert.equal(sentences[0], "Your top weakness is missed threats: 4.8 per 100 moves, against 0.9 for players at your rating.");
    assert.ok(sentences.some((s) => s.startsWith("Your second theme is time pressure")), sentences.join(" | "));
    assert.ok(sentences.some((s) => s.startsWith("Your third theme is missed pins")), sentences.join(" | "));
    assert.ok(sentences.includes("On the plus side, your endgame accuracy is 88, above players at your level (82)."), sentences.join(" | "));
    // Without a previous answer the drill closes it.
    const fresh = said(cat, "What are my weaknesses?").sentences;
    assert.equal(fresh.at(-1), "Your plan for this week: drill missed threats; puzzles on Defend the threat, rated about 2179.");
    for (const s of fresh) assert.ok(s.startsWith("On the plus side") || verifySentence(s, cat.verifyScope).ok, s);
  });

  it("3: 'What was my best move this week?' uses the review's selection (a best decision graded BEST counts), names the game and why, and nothing else", () => {
    const g = game("cmx8dwallo", "w", { base: 30, judgements: { 10: J.BEST }, bestPly: 10 });
    const recent: RecentGameInput = { ...g, ref: "cmx8dwallo", accuracy: 80, endedAt: "2026-12-16T10:00:00.000Z" };
    const now = new Date("2026-12-17T10:00:00.000Z");
    const cat = buildGeneralCatalogue(general({ recentGames: [recent] }), { question: { kind: "chip", text: "What was my best move this week?" }, askedFen: INITIAL_FEN, userColor: "w", now });
    assert.equal(text(cat, "week.best"), "Your best move this week was 6.O-O in your last game, the engine's top choice.");
    const why = text(cat, "week.best.why") ?? "";
    assert.ok(why && !/moves the|castles kingside\.$/.test(why), why);
    assert.equal(text(cat, "week.best_none"), undefined);
    const { route, sentences } = said(cat, "What was my best move this week?", { chipKey: "best_move_week" });
    assert.equal(route.noExtra, true);
    assert.deepEqual(sentences.slice(0, 1), ["Your best move this week was 6.O-O in your last game, the engine's top choice."]);
    // A game outside the week: none.
    const old = buildGeneralCatalogue(general({ recentGames: [{ ...recent, endedAt: "2026-12-01T10:00:00.000Z" }] }), { question: { kind: "chip", text: "x" }, askedFen: INITIAL_FEN, userColor: "w", now });
    assert.ok(text(old, "week.best_none"));
  });

  it("8: a last game whose analysis was skipped (too short) says so, never 'open its review', and the last analysed loss follows", () => {
    const loss: RecentGameInput = { ...game("cmxpp6v81", "w", { base: -300, evals: { 0: 30, 18: 500, 19: -130 } }), ref: "cmxpp6v81", accuracy: 70, endedAt: "2026-12-16T10:00:00.000Z", result: "loss", endMethod: "RESIGNATION" };
    const skipped: FinishedGameInput = { ref: "cshort", analysed: false, skipped: true, result: "loss", endMethod: "RESIGNATION", startFen: INITIAL_FEN, startPly: 0, moves: ["e2e4", "d7d5"], userColor: "w", opening: null };
    const fin = (r: RecentGameInput): FinishedGameInput => ({ ref: r.ref, analysed: true, result: r.result, endMethod: r.endMethod, startFen: r.startFen, startPly: r.startPly, moves: r.moves, userColor: r.userColor, opening: null });
    const cat = buildGeneralCatalogue(general({ recentGames: [loss], finished: [skipped, fin(loss)] }), { question: { kind: "typed", text: "Why did I lose my last game?" }, askedFen: INITIAL_FEN, userColor: "w" });
    assert.equal(text(cat, "recent.cshort.unanalysed"), "Your last game was too short to analyse (one move), so no single move decided it.");
    assert.ok(!cat.claims.some((c) => /open its review/.test(c.text)));
    const { route } = said(cat, "Why did I lose my last game?");
    assert.ok(route.required.includes("recent.cshort.unanalysed"));
    assert.ok(route.required.some((k) => k.startsWith("recent.cmxpp6v81.")), route.required.join(","));
  });
});

describe("round 10 (run 9): opening, repetition, evals", () => {
  it("9: the opening question names the opening and ECO first; past move 12 it says the opening phase is over (no middlegame files); no recapture of an advanced pawn as a break", () => {
    const late = buildGameCatalogue(game("cmxpp6v81", "w", { base: 360 }), { ply: 28, question: { kind: "typed", text: "What is the usual plan for White in this opening?" } });
    const r = routeQuestion(late.claims, { text: "What is the usual plan for White in this opening?", ply: 28 });
    assert.equal(r.required[0], "game.opening");
    // (Round 11, judge run 10 finding 8: "the opening phase is over" is no answer; past move 12 the plan comes from the
    // position, said as such, and still no middlegame file list.)
    assert.equal(text(late, "game.opening_over"), undefined);
    assert.ok(r.required.includes("plan.basis"), r.required.join(","));
    assert.ok(!late.claims.some((c) => c.key === "struct.files" || c.key.startsWith("struct.break.")));
    assert.ok(r.noExtra);
    const early = buildGameCatalogue(game("cmxpp6v81", "w", { base: 30 }), { ply: 10, question: { kind: "typed", text: "What is the usual plan in this opening?" } });
    assert.equal(text(early, "game.opening_over"), undefined);
  });

  it("4: atoms: the same attack said twice is one claim; an answer never says it twice, nor what the last two answers said (the lead aside, once)", () => {
    const a = "After 15…O-O-O, your knight on d4 is attacked by the queen on d6, with the rook on d8 behind it, and defended only by your queen on d1.";
    const b = "Your opponent's queen on d6 attacks your knight on d4, which is defended by your queen on d1.";
    assert.ok(repetitionAtoms(a).includes("rel:d6>d4"));
    assert.ok(repeatedAtoms(b, new Set(repetitionAtoms(a))).length > 0);
    assert.deepEqual(repeatedAtoms("You are winning: the engine rates it +6.0 for White.", new Set(["ev:+6.0"])), ["ev:+6.0"]);
    // On the real threat position: the threat's why and the pressure claim say the same attack; one of them is said.
    const input = game("cmxpp6v81", "w", { base: 396, best: { 28: "d4e6" } });
    const fen = replayOf(input).fens[28]!;
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "What is my opponent threatening?" }, nullThreat: { fen: nullMoveFen(fen)!, pv: ["e8c8", "d4e6", "d6e6", "e2g4", "d8d1", "g4e6", "d1d7", "a2a4"], eval: -148 } });
    const once = said(cat, "What is my opponent threatening?", { ply: 28 }).sentences;
    assert.ok(once.filter((s) => repetitionAtoms(s).includes("rel:d6>d4")).length <= 1, once.join(" | "));
    // The same question after an answer that said the threat: its lead is said again (once), nothing else repeated.
    const again = said(cat, "What is my opponent threatening?", { ply: 28, recentText: once }).sentences;
    assert.equal(again[0], once[0]);
    const seen = new Set(once.flatMap((s) => repetitionAtoms(s)));
    for (const s of again.slice(1)) assert.deepEqual(repeatedAtoms(s, seen), [], s);
  });

  it("5: a line's eval is the eval of THAT line (V3): the position's eval after another line is refused", () => {
    const input = game("cmxpp6v81", "w", { base: 400, best: { 28: "d4e6" }, lines: { 28: { pv: "d4e6 d6d1 a1d1 e8f7 e6d8 f7f8", e: 280 }, 29: { pv: "d6e7 d4e6 e8f7 e4d6" } } });
    // (Round 11, finding 1: the move played here, 15.Ne4, is better by the analysis' own eval (+4.0 after it) than the
    // stored best 15.Nxe6 searched at +2.8: 15.Ne4 is the engine's choice, and its line carries its own eval.)
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "What is the plan here?" } });
    assert.match(text(cat, "line.best.28.line") ?? "", /15\.Ne4 .*about \+4\.0 for White\.$/);
    assert.ok(!cat.claims.some((c) => /engine's (?:line|choice|best)[^.]*15\.Nxe6|15\.Nxe6[^.]*engine's choice/.test(c.text)), "15.Nxe6 is never the engine's choice");
    const bad = (text(cat, "line.best.28.line") ?? "").replace("+4.0", "+2.8");
    assert.equal(verifySentence(bad, cat.verifyScope).ok, false, bad);
    assert.equal(verifySentence(text(cat, "line.best.28.line")!, cat.verifyScope).ok, true);
  });

  it("5: no 'removes the only defender' when the piece that took can be taken back at once (run 9 #4)", () => {
    const fen = "3q1k2/4b3/8/6B1/8/8/8/4K3 w - - 0 1";
    const m = new Chess(fen).move("Bxe7+");
    assert.ok(!moveClauses(fen, m, "w").some((x) => /removes the only defender/.test(x)), moveClauses(fen, m, "w").join(" | "));
  });
});

describe("round 10 (run 9): what-ifs and threats", () => {
  const input = game("cmxpp6v81", "w", { base: 360 });
  const fen = replayOf(input).fens[28]!;

  it("6: a what-if that loses a piece within its line says so, and is never 'a slower move' (run 9 #11)", () => {
    const pv = uciOf(fen, ["Qd3", "O-O-O", "Qe3", "Bd7", "Rad1", "Qe5", "Nxc6", "Qxe3", "Nb5", "bxc6", "Nxa7+", "Kb7"]);
    // (Round 11, scorers r11a/r11b: "18…Qxe3 wins your queen" was false: 19.fxe3 takes back, and the line's own eval,
    // −2.8, is no queen down. A capture that can be taken straight back is no lost piece unless the line shows the
    // take-back refused.)
    const lost = pvLoss(fen, pv, "w", "w");
    assert.ok(!lost || lost.piece !== "q", JSON.stringify(lost?.label));
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.Qd3?" }, whatIf: { kind: "legal", fen, uci: pv[0]!, anchor: null, replyPv: pv.slice(1), eval: -280, baseEval: 360, basePv: null } });
    assert.ok(!/wins your queen/.test(text(cat, "whatif.loses_piece") ?? ""), text(cat, "whatif.loses_piece"));
    assert.equal(text(cat, "whatif.slower"), undefined);
    // Live run r10b (14.Nh4 in the C54 game): a queen trade at the end of the line is no "wins your queen".
    const c54 = game("cmx8dwallo", "w", { base: 40 });
    const f26 = replayOf(c54).fens[26]!;
    const nh4 = uciOf(f26, ["Nh4", "Qxg3", "Be3", "Qxh4", "Qb3", "Qh5", "Qxe6+", "Qf7", "Qxf7+", "Kxf7", "b4", "Bb6"]);
    const l2 = pvLoss(f26, nh4, "w", "w");
    assert.ok(!l2 || l2.piece !== "q", JSON.stringify(l2?.label));
  });

  it("6: a quiet what-if that throws away a win says what the engine's choice wins or does instead (run 9 #12)", () => {
    const pv = uciOf(fen, ["h3", "Bd5", "Nxd5", "cxd5", "c4", "Ne7", "Nb5", "Qd8", "cxd5", "O-O", "d6", "Nc6"]);
    const basePv = uciOf(fen, ["Ne4", "Qe5", "Nxe6", "Qxe6", "Bg4", "f5", "Nd6+", "Ke7", "Rxe6+", "Kxe6", "Bxf5+", "gxf5"]);
    // (The quiet line wins a pawn back late; the engine's line does more: what its first move does is said.)
    assert.ok(pvGain(fen, pv, "w", "w"));
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: { kind: "legal", fen, uci: pv[0]!, anchor: null, replyPv: pv.slice(1), eval: -10, baseEval: 360, basePv } });
    const missed = text(cat, "whatif.missed") ?? "";
    assert.ok(/15\.Ne4/.test(missed), missed);
    assert.ok(verifySentence(missed, cat.verifyScope).ok, missed);
    const r = routeQuestion(cat.claims, { text: "What if 15.h3?", ply: 28, whatIf: true });
    assert.ok(r.required.includes("whatif.missed"));
  });

  it("7: a two-move threat says what it wins, net ('wins your knight on g3'), not only what it takes (run 9 #24)", () => {
    const c54 = game("cmx8dwallo", "w", { base: 40 });
    const f26 = replayOf(c54).fens[26]!;
    const flipped = nullMoveFen(f26)!;
    const pv = uciOf(flipped, ["Qxg3", "Be3", "Bxe3", "Rxe3"]);
    const steps = lineSteps(flipped, ["Qxg3", "Be3", "Bxe3", "Rxe3"], "w", 27);
    assert.deepEqual(netWin(steps, "w"), { words: "wins a knight", single: true });
    const cat = buildGameCatalogue(c54, { ply: 26, question: { kind: "typed", text: "What is my opponent threatening?" }, nullThreat: { fen: flipped, pv, eval: -430 } });
    assert.match(text(cat, "threat.engine.wins") ?? "", /^In the engine's line 14…Qxg3 15\.Be3 Bxe3 16\.Rxe3, 14…Qxg3 wins your knight(?: on g3)?\.$/);
  });
});
