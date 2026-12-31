// Round 11 (the independent judge's run 10 on the deployed round 10 build 59201199): the catalogue, route and composer
// rules that close its findings, on the positions of the real games (fixtures/coach/real-games.json) and the staging
// fixtures. Each test failed on 59201199.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { INITIAL_FEN } from "../board";
import { encodeMove, J } from "../codec";
import { verifySentence } from "../verify/index";
import * as S from "../../fixtures/coach/staging";
import { renderAnswer, repetitionAtoms } from "./answer";
import { buildGameCatalogue, buildGeneralCatalogue, catalogueWhatIf, nullMoveFen, positivePly, pvLoss, type Catalogue } from "./claims";
import { replayOf, type CoachGameInput, type RecentGameInput } from "./facts";
import { routeQuestion } from "./route";

const REAL = JSON.parse(readFileSync(new URL("../../fixtures/coach/real-games.json", import.meta.url), "utf8")) as { games: { ref: string; moves: string }[] };
const movesOf = (ref: string) => REAL.games.find((g) => g.ref === ref)!.moves.split(" ");

function game(ref: string, user: "w" | "b", over: { evals?: Record<number, number>; best?: Record<number, string>; lines?: Record<number, { pv: string; e?: number }>; base?: number; judgements?: Record<number, number>; bestPly?: number; upTo?: number } = {}): CoachGameInput {
  const moves = movesOf(ref).slice(0, over.upTo ?? undefined);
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
const text = (cat: Catalogue, key: string) => cat.claims.find((c) => c.key === key)?.text;
const answer = (cat: Catalogue, q: string, opts: { ply?: number; recent?: string[]; recentText?: string[]; whatIf?: boolean } = {}) => {
  const r = routeQuestion(cat.claims, { text: q, ply: opts.ply ?? 0, whatIf: opts.whatIf ?? false });
  const out = renderAnswer(cat, [], { required: r.required, core: r.core, avoid: r.avoid, recent: opts.recent ?? [], recentText: opts.recentText ?? [] });
  return { route: r, sentences: out.sentences.map((s) => s.text), keys: out.sentences.flatMap((s) => s.keys) };
};

describe("round 11 (judge run 10 on 59201199)", () => {
  it("1: a what-if never names a move the engine's choice when the move played there is better by the analysis' own eval", () => {
    // A's Italian after 14…Qxd6: the stored/base search says 15.Nxe6 at +2.8, the game's 15.Ne4 is +4.0 after it.
    const input = game("cmxpp6v81", "w", { base: 400, best: { 28: "d4e6" }, evals: { 28: 280 }, lines: { 29: { pv: "d6e7 d4e6 e8f7 e4d6" } } });
    const fen = "r3k1nr/pp4bp/1npqbpp1/8/3N4/2N5/PPP1BPPP/R2QR1K1 w kq - 1 15";
    const wi = catalogueWhatIf({ kind: "legal", fen, uci: "h2h3", san: "h3", anchor: null } as never, { replyPv: ["e6d5", "c3d5", "c6d5", "c2c4"], eval: -10, baseEval: 280, basePv: ["d4e6", "d6d1", "a1d1", "e8f7"] });
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: wi });
    const all = cat.claims.map((c) => c.text).join(" ");
    assert.ok(!/engine plays 15\.Nxe6|engine's choice here is 15\.Nxe6|engine's line 15\.Nxe6/.test(all), all);
    assert.match(text(cat, "whatif.missed") ?? text(cat, "whatif.slower") ?? "", /15\.Ne4/);
  });

  it("3: the direct answer is said again in full when an earlier answer of the thread said it (side remarks are not)", () => {
    const input = game("cmx8dwallo", "w", { base: 40, best: { 26: "c1e3" } });
    const fen = replayOf(input).fens[26]!;
    const cat = buildGameCatalogue(input, { ply: 26, question: { kind: "typed", text: "What is my opponent threatening?" }, nullThreat: { fen: nullMoveFen(fen)!, pv: ["g6g3"], eval: -430 } });
    const once = answer(cat, "What is my opponent threatening?", { ply: 26 });
    const threats = once.keys.filter((k) => /^threat\./.test(k));
    assert.ok(threats.length > 1, once.sentences.join(" | "));
    const again = answer(cat, "What is my opponent threatening?", { ply: 26, recent: once.keys, recentText: once.sentences });
    for (const k of threats) assert.ok(again.keys.includes(k), `${k} dropped: ${again.sentences.join(" | ")}`);
  });

  it("4: one relation is one atom however it is worded (move, piece, trade, pin, capture)", () => {
    const a = (t: string) => new Set(repetitionAtoms(t));
    assert.ok(a("Note that 14.Nh4 attacks the queen on g6.").has("rel:h4>g6"));
    assert.ok(a("After 14.Nh4 your knight on h4 attacks the queen on g6.").has("rel:h4>g6"));
    assert.ok(a("Then 14…Bxe3 15.Rxe3 trades the bishops.").has("trade:bishops"));
    assert.ok(a("In that line the bishops are traded.").has("trade:bishops"));
    assert.ok(a("After 14.b4, the bishop on a7 pins your pawn on f2 to your king on g1.").has("pin:f2"));
    assert.ok(a("14…Qxg3 takes your knight on g3, whose only defender, your pawn on f2, is pinned.").has("pin:f2"));
    assert.ok(a("Your opponent's best reply is 14…Qxg3, which takes your knight on g3.").has("take:14…Qxg3"));
    assert.ok(a("Then 14…Qxg3 takes your knight on g3.").has("take:14…Qxg3"));
    // (A move that blocks a pin asserts no pin.)
    assert.ok(!a("Your best move here is 14.Be3, which blocks the pin on f2.").has("pin:f2"));
  });

  it("5: 'which of my pieces are undefended right now?' with none says none, first", () => {
    const input = game("cmwks24r7kjuz8", "b", { base: -300 });
    const cat = buildGameCatalogue(input, { ply: 102, question: { kind: "typed", text: "Which of my pieces are undefended right now?" } });
    const r = answer(cat, "Which of my pieces are undefended right now?", { ply: 102 });
    assert.equal(r.keys[0], "pos.undefended");
    assert.match(r.sentences[0] ?? "", /no piece without a defender/);
  });

  it("6/7: 'why was X bad' and 'what instead' carry what the better move does", () => {
    const cat = buildGameCatalogue(S.GAME_A_9, { ply: 0, question: { kind: "typed", text: "Why was 9.Bxa6 bad?" } });
    const r = routeQuestion(cat.claims, { text: "Why was 9.Bxa6 bad?", ply: 0 });
    assert.ok(r.required.some((k) => /^move\.0\.bestfx\./.test(k)), r.required.join(","));
    const alt = routeQuestion(cat.claims, { text: "What should I have played instead of 9.Bxa6, and why is it better?", ply: 0 });
    assert.ok(alt.required.some((k) => /^move\.0\.bestfx\./.test(k)), alt.required.join(","));
  });

  it("doubtful: a mate count is the count of the position the sentence names ('With 12.Qg5+ …')", () => {
    const cat = buildGameCatalogue(S.GAME_A_12, { ply: 0, question: { kind: "typed", text: "" } });
    assert.equal(text(cat, "move.0.best_eval"), "With 12.Qg5+ you had a forced mate in 2.");
    assert.ok(verifySentence(text(cat, "move.0.best_eval")!, cat.verifyScope).ok);
  });

  it("doubtful: no material count in one side's favour while the other side promotes next (72.h8=Q c1=Q)", () => {
    const seg = S.segment({ fen: "8/7P/8/8/8/k7/2p5/4K3 w - - 0 72", san: ["Kd2"], evals: [0, 0], lines: { 0: ["h8=Q", "c1=Q+", "Ke2"] }, judgements: {}, userColor: "w", result: null, endMethod: null, moments: [] });
    const cat = buildGameCatalogue(seg, { ply: 0, question: { kind: "typed", text: "" } });
    for (const c of cat.claims) assert.ok(!/72\.h8=Q (?:you|material)|eight pawns/.test(c.text), c.text);
  });

  it("doubtful: a line's material change says who wins it", () => {
    const cat = buildGameCatalogue(S.GAME_A_9, { ply: 1, question: { kind: "typed", text: "" } });
    for (const c of cat.claims.filter((x) => x.kind === "line_material")) assert.ok(!/^[^,]*\d[^,]* (?:wins|gives up) a/.test(c.text), c.text);
  });

  it("8: an opening-plan question gets a plan from the position (said as such), never 'the opening phase is over'", () => {
    const input = game("cmx8dwallo", "w", { base: 40, best: { 26: "c1e3" } });
    const q = "What is the usual plan in this opening?";
    const cat = buildGameCatalogue(input, { ply: 26, question: { kind: "typed", text: q } });
    const r = answer(cat, q, { ply: 26 });
    assert.ok(!r.keys.includes("game.opening_over"));
    assert.ok(r.keys.includes("plan.basis"), r.keys.join(","));
    assert.ok(r.keys.filter((k) => /^plan\.(?!basis)/.test(k)).length >= 1, r.sentences.join(" | "));
    assert.ok(r.keys.includes("pos.best"), r.keys.join(","));
  });

  it("2: the week's best move is found in every analysed game of the week, not only the five newest", () => {
    const now = new Date("2026-12-18T06:00:00Z");
    const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
    const rated: RecentGameInput = { ...game("cmxqq86sq", "b", { base: -100, judgements: { 19: J.BEST }, bestPly: 19 }), ref: "rated", accuracy: 80, endedAt: ago(30) };
    const newer: RecentGameInput[] = [1, 2, 3, 4, 5].map((i) => ({ ...game("cmxpxj6it", "w", { base: 0, upTo: 12 }), ref: `newer${i}`, accuracy: 70, endedAt: ago(i) }));
    const input = { recentGames: newer, weakness: null, bank: null, weekGames: [...newer, rated], timeZone: "Asia/Kolkata" };
    const cat = buildGeneralCatalogue(input, { question: { kind: "chip", text: "What was my best move this week?" }, askedFen: INITIAL_FEN, userColor: "w", now });
    assert.match(text(cat, "week.best") ?? "", /^Your best move this week was 10…Kg7 in your game on 17 December \(you had Black\)/);
    assert.equal(text(cat, "week.best_none"), undefined);
  });
});

describe("round 11 calibration findings", () => {
  it("a line that stops on a capture the other side can take back loses nothing there (15.Qd3 … 18…Qxe3, 19.fxe3 next)", () => {
    const fen = "r3k1nr/pp4bp/1npqbpp1/8/3N4/2N5/PPP1BPPP/R2QR1K1 w kq - 1 15";
    const uci = ["d1d3", "e8c8", "d3e3", "e6d7", "a1d1", "d6e5", "d4c6", "e5e3"];
    assert.equal(pvLoss(fen, uci, "w", "w"), null);
  });
});

describe("round 11 scorer r11a findings", () => {
  it("a line's mate is one fact however it is worded", () => {
    assert.ok(repetitionAtoms("From here the engine's line is 52.Ka3 Qa1#, which ends in checkmate.").includes("mate:line"));
    assert.ok(repetitionAtoms("52…Qa1# is checkmate.").includes("mate:line"));
  });
  it("winning back a piece just taken is not the week's standout move (5…dxc3 after 5.exf6)", () => {
    const g = game("cmwks24r7kjuz8", "b", { judgements: { 9: J.GREAT }, upTo: 20 });
    assert.notEqual(positivePly(g), 9);
  });
});
