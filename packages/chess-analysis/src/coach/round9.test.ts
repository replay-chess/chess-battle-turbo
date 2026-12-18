// Round 9 (the independent judge's run 8 on real member games, REPORT-run8.md): the claims the catalogue now proves,
// on the positions of the five real games (fixtures/coach/real-games.json). Evals are White-POV stored values of the
// kind the analysis writes; the engine lines are the ones the worker's Stockfish gave for these positions.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { INITIAL_FEN } from "../board";
import { encodeMove, J } from "../codec";
import { verifySentence } from "../verify/index";
import { buildGameCatalogue, buildGeneralCatalogue, nullMoveFen, type Catalogue } from "./claims";
import { replayOf, type CoachGameInput, type RecentGameInput } from "./facts";
import { routeQuestion } from "./route";

const REAL = JSON.parse(readFileSync(new URL("../../fixtures/coach/real-games.json", import.meta.url), "utf8")) as { games: { ref: string; moves: string }[] };
const movesOf = (ref: string) => REAL.games.find((g) => g.ref === ref)!.moves.split(" ");

/** A game input from a real game: evals flat at `eval` unless given per ply, the best moves given per ply. */
function game(ref: string, user: "w" | "b", over: { evals?: Record<number, number>; best?: Record<number, string>; lines?: Record<number, string>; base?: number; notes?: string[]; judgements?: Record<number, number> } = {}): CoachGameInput {
  const moves = movesOf(ref);
  const n = moves.length;
  const evals = Array.from({ length: n + 1 }, (_, i) => over.evals?.[i] ?? over.base ?? 0);
  const best = Array.from({ length: n + 1 }, (_, i) => (over.best?.[i] ? encodeMove(over.best[i]!) : 0));
  const judgements = Array.from({ length: n }, (_, i) => over.judgements?.[i] ?? 0);
  const lines = over.lines ? Object.fromEntries(Object.entries(over.lines).map(([p, pv]) => [p, { pv, alts: [], d: 18 }])) : null;
  return {
    startFen: INITIAL_FEN,
    startPly: 0,
    moves,
    evals,
    best,
    judgements,
    lines,
    userColor: user,
    result: null,
    endMethod: null,
    timeClass: "RAPID",
    opening: { eco: "C54", name: "Italian Game: Classical Variation, Giuoco Pianissimo" },
    userRating: 1500,
    moments: [],
    ...(over.notes ? { openingNotes: { opening: "Italian Game", notes: over.notes } } : {}),
  };
}

const text = (cat: Catalogue, key: string) => cat.claims.find((c) => c.key === key)?.text;
const verified = (cat: Catalogue) => {
  for (const c of cat.claims) if (!c.quoted && !c.key.startsWith("meta.")) assert.ok(verifySentence(c.text, cat.verifyScope).ok, `${c.key}: ${c.text}`);
};

describe("round 9: claims proven on the real games", () => {
  it("E: the null-move threat (run 8 #6: 15…O-O-O at −1.5 against +4.0) is the threat, with what it would do to the eval", () => {
    const input = game("cmxpp6v81", "w", { base: 396, best: { 28: "d4e6" } });
    const fen = replayOf(input).fens[28]!;
    const flipped = nullMoveFen(fen)!;
    assert.equal(flipped.split(" ")[1], "b");
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "What is my opponent threatening?" }, nullThreat: { fen: flipped, pv: ["e8c8", "d4e6", "d6e6", "e2g4", "d8d1", "g4e6", "d1d7", "a2a4"], eval: -148 } });
    assert.equal(text(cat, "threat.engine"), "Your opponent's real threat is 15…O-O-O, which castles queenside.");
    assert.equal(text(cat, "threat.engine.eval"), "If you made a move that changed nothing, after 15…O-O-O it would be about −1.5 for White."); // (round 11: on a band boundary, the number only)
    // Follow-up 4a: why it is a threat (the rook joins the queen against the knight on d4).
    assert.equal(text(cat, "threat.engine.why"), "After 15…O-O-O, your knight on d4 is attacked by the queen on d6, with the rook on d8 behind it, and defended only by your queen on d1.");
    const r = routeQuestion(cat.claims, { text: "What is my opponent threatening?", ply: 28 });
    assert.equal(r.required[0], "threat.engine");
    assert.ok(r.required.includes("threat.engine.why"));
    // A swing under 1.5 pawns is no threat.
    const small = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "x" }, nullThreat: { fen: flipped, pv: ["e8c8"], eval: 300 } });
    assert.equal(text(small, "threat.engine"), undefined);
    verified(cat);
  });

  it("E: no 'pins your knight to your queen' when moving the knight only allows an even queen trade (run 8 #6)", () => {
    const input = game("cmxpp6v81", "w", { base: 396 });
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "What is my opponent threatening?" } });
    assert.ok(!cat.claims.some((c) => /pins your knight on d4 to your queen on d1/.test(c.text)), cat.claims.filter((c) => /pins/.test(c.text)).map((c) => c.text).join(" | "));
  });

  it("D: the bishop on a2 (run 8 #19, #21): no safe square, why each square is unsafe, not lost yet, the king kept off b2", () => {
    const input = game("cmwks24r7kjuz8", "b", { base: 30 });
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "typed", text: "Is my bishop on a2 in danger of being trapped?" } });
    assert.equal(text(cat, "mob.a2.squares"), "Your bishop on a2 has no safe square.");
    assert.equal(text(cat, "mob.a2.status"), "Your bishop on a2 is not attacked right now, so it is not lost yet.");
    assert.equal(text(cat, "mob.a2.unsafe.b3"), "15…Bxb3 16.cxb3 costs you a bishop for a pawn.");
    assert.equal(text(cat, "mob.a2.unsafe.b1"), "The square b1 is covered by your opponent's king on c1.");
    assert.equal(text(cat, "mob.a2.king.b2"), "Your bishop on g7 covers b2, so your opponent's king cannot come to b2 next to it.");
    const r = routeQuestion(cat.claims, { text: "Is my bishop on a2 in danger of being trapped?", ply: 28 });
    assert.equal(r.type, "trap");
    assert.equal(r.required[0], "mob.a2.status");
    verified(cat);
  });

  it("C: 14.Be3 blocks the pin on f2 so the pawn defends the knight on g3 again (run 8 #34)", () => {
    const input = game("cmx8dwallo", "w", { base: 40, best: { 26: "c1e3" }, lines: { 26: "c1e3 a7e3 e1e3 g6f7 d3d4 a8e8" } });
    const cat = buildGameCatalogue(input, { ply: 26, question: { kind: "typed", text: "Why is 14.Be3 so strong?" } });
    assert.match(text(cat, "pos.best")!, /^Your best move here is 14\.Be3, which blocks the pin on f2, so your pawn on f2 defends your knight on g3 again/);
    assert.match(text(cat, "line.best.26.note.0")!, /blocks the pin on f2/);
    verified(cat);
  });

  it("C: a quiet move with nothing the board proves gets no note; never 'pushes the pawn' or 'moves the king'", () => {
    const input = game("cmxpp6v81", "w", { base: 540, best: { 18: "d6c7" }, lines: { 18: "d6c7 d8c7 a2a4 a7a5 c3b5 d7b5 e2b5 e8f7 d1d3 f8c5 e4e5 f7g7" } });
    const cat = buildGameCatalogue(input, { ply: 18, question: { kind: "typed", text: "Show me the best line from here move by move" } });
    const notes = cat.claims.filter((c) => /^line\.best\.18\.note\.\d+$/.test(c.key));
    assert.ok(notes.length >= 3);
    for (const n of notes) assert.doesNotMatch(n.text, /pushes the pawn to|moves the (?:king|queen|rook|bishop|knight) to/, n.text);
    assert.equal(text(cat, "line.best.18.note.2"), undefined, "11.a4: no note");
  });

  it("F: every what-if is compared with the position now, and its material is the change it causes (run 8 #12)", () => {
    const input = game("cmxpp6v81", "w", { base: 396 });
    const fen = replayOf(input).fens[28]!;
    const cat = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.h3?" }, whatIf: { kind: "legal", fen, uci: "h2h3", anchor: null, replyPv: ["e6d5", "c3d5", "c6d5", "c2c4", "g8e7"], eval: -10, baseEval: 396 } });
    assert.equal(text(cat, "whatif.compare"), "Here you are winning (+4.0 for White); after 15.h3 the position would be about equal (−0.1 for White).");
    assert.ok(!cat.claims.some((c) => /a knight down/.test(c.text)), "no pre-existing balance as the line's result");
    const good = buildGameCatalogue(input, { ply: 28, question: { kind: "whatif", text: "What if 15.Ne4?" }, whatIf: { kind: "legal", fen, uci: "c3e4", anchor: null, replyPv: ["d6e7"], eval: 430, baseEval: 396 } });
    assert.equal(text(good, "whatif.compare"), "Here you are winning (+4.0 for White); after 15.Ne4 you would still be winning (+4.3 for White).");
    const r = routeQuestion(good.claims, { text: "What if 15.Ne4?", whatIf: true, ply: 28 });
    assert.equal(r.required[0], "whatif.compare");
  });

  it("F: a reply that exploits a pin says so (run 8 #35: 14…Qxg3 with f2 pinned)", () => {
    const input = game("cmx8dwallo", "w", { base: 40 });
    const fen = replayOf(input).fens[26]!;
    const cat = buildGameCatalogue(input, { ply: 26, question: { kind: "whatif", text: "What if Nh4?" }, whatIf: { kind: "legal", fen, uci: "f3h4", anchor: null, replyPv: ["g6g3", "c1e3"], eval: -600 } });
    assert.match(text(cat, "whatif.reply")!, /^After 14\.Nh4 your opponent's best reply is 14…Qxg3, which takes your knight on g3, whose only defender, your pawn on f2, is pinned/);
    verified(cat);
  });

  it("L: opening notes stop where the game left them (run 8 #36: 5.d3, not the notes' 5.d4)", () => {
    const notes = ["1.e4 takes the centre.", "1…e5 claims the same space.", "2.Nf3 develops.", "2…Nc6 defends.", "3.Bc4 eyes f7.", "3…Bc5 mirrors it.", "4.c3 prepares d4.", "4…Nf6 hits e4.", "5.d4 strikes the centre."];
    const cat = buildGameCatalogue(game("cmx8dwallo", "w", { notes }), { ply: 26, question: { kind: "typed", text: "What is the usual plan in this opening?" } });
    assert.doesNotMatch(text(cat, "game.opening_notes")!, /5\.d4/);
    assert.equal(text(cat, "game.opening_notes_end"), "The library's notes go on with 5.d4; this game went 5.d3, and the library has no notes for that line yet.");
  });

  it("G and D: the last FINISHED game, the analysed game the question means, and the week's best move", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const casual = { ...game("cmxpxj6it", "w", { judgements: { 6: J.GREAT } }), ref: "casual", accuracy: 80, result: "win" as const, endMethod: "RESIGNATION", endedAt: "2026-12-16T09:40:00Z" } satisfies RecentGameInput;
    const finished = [
      { ref: "last", analysed: false, result: "loss" as const, endMethod: "RESIGNATION", startFen: INITIAL_FEN, startPly: 0, moves: movesOf("cmxqq86sq"), userColor: "w" as const, opening: null },
      { ref: "casual", analysed: true, result: "win" as const, endMethod: "RESIGNATION", startFen: INITIAL_FEN, startPly: 0, moves: casual.moves, userColor: "w" as const, opening: null },
    ];
    const cat = buildGeneralCatalogue({ recentGames: [casual], weakness: null, bank: null, finished }, { question: { kind: "typed", text: "Why did I lose my last game?" }, askedFen: INITIAL_FEN, userColor: "w", now });
    // (Round 11: the resignation is said once, with the last move.)
    assert.equal(text(cat, "recent.last.result"), "Your last game was a loss.");
    assert.equal(text(cat, "recent.last.last_move"), "In your last game you resigned after 10…Kg7.");
    assert.match(text(cat, "recent.last.unanalysed")!, /^Your last game has not been analysed yet/);
    assert.match(text(cat, "recent.casual.opening") ?? "The game before that", /^The game before that/);
    const r = routeQuestion(cat.claims, { text: "Why did I lose my last game?" });
    assert.deepEqual(r.required.slice(0, 3), ["recent.last.result", "recent.last.last_move", "recent.last.unanalysed"]);
    assert.equal(text(cat, "week.best"), "Your best move this week was 4.Nbc3 in the game before that, a great move.");
    const wr = routeQuestion(cat.claims, { text: "What was my best move this week?", chipKey: "best_move_week" });
    assert.equal(wr.required[0], "week.best");
    verified(cat);
  });
});
