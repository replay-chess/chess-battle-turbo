// The claim catalogue (claims.ts): every claim of every fixture turn is a sentence the verifier accepts in that turn's
// scope (the backstop passes by construction), the catalogue is deterministic and its game claims are stable across a
// thread, and the renderings say what chess.js says on the staging positions and on tricky ones (en passant,
// promotion, castling rights, a pinned defender, an x-ray battery, a zwischenzug in a line, stalemate and mate).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { G01 } from "../../fixtures/coach";
import { loadGolden } from "../../fixtures/coach-corpus";
import * as S from "../../fixtures/coach/staging";
import { J, MATE_BASE } from "../codec";
import { materialBalance } from "../board";
import { verifySentence } from "../verify/index";
import {
  buildGameCatalogue,
  buildGameClaims,
  buildGeneralCatalogue,
  catalogueWhatIf,
  CLAIM_KINDS,
  claimBody,
  gameContext,
  pick,
  turnContext,
  type Catalogue,
  type CatalogueWhatIf,
} from "./claims";
import { replayOf, type CoachGameInput } from "./facts";
import { typedWhatIf } from "./whatif";

const mate = (winner: "w" | "b", n: number) => (winner === "w" ? 1 : -1) * (MATE_BASE - n);
const typed = (text: string) => ({ kind: "typed" as const, text });
const keys = (cat: Catalogue) => new Set(cat.claims.map((c) => c.key));
const text = (cat: Catalogue, key: string) => {
  const c = cat.claims.find((x) => x.key === key);
  assert.ok(c, `no claim ${key}; have ${[...keys(cat)].join(", ")}`);
  return c.text;
};

/** Every claim passes the verifier on the catalogue's own scope (the renderer's backstop). */
function assertAllVerify(cat: Catalogue, label: string): void {
  // (Quoted authored text, the opening notes, is the owner's and is not re-verified: decisions.md CAT-12.)
  for (const c of cat.claims.filter((x) => !x.quoted)) {
    const r = verifySentence(c.text, cat.verifyScope);
    assert.ok(r.ok, `${label} ${c.key}: "${c.text}" → ${r.ok ? "" : r.failures.map((f) => `${f.rule} ${f.token} (${f.reason})`).join("; ")}`);
  }
}

/* ---- tricky positions (segments checked by chess.js when built) ------------------------------------------------ */

const EN_PASSANT = S.segment({
  fen: "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
  san: ["exf6", "Nxf6"],
  evals: [60, 55, 40],
  lines: { 0: ["exf6", "Nxf6"] },
  judgements: { 0: J.BEST, 1: J.BEST },
  userColor: "w",
  result: null,
  endMethod: null,
  moments: [0],
});
const PROMOTION = S.segment({
  fen: "8/P5k1/8/8/8/8/6K1/8 w - - 0 50",
  san: ["a8=Q", "Kf6"],
  evals: [900, 900, 900],
  lines: { 0: ["a8=Q", "Kf6"] },
  judgements: { 0: J.BEST, 1: J.FORCED },
  userColor: "w",
  result: null,
  endMethod: null,
  moments: [],
});
const CASTLING = S.segment({
  fen: "r3k2r/pppq1ppp/2n2n2/3pp3/3PP3/2N2N2/PPPQ1PPP/R3K2R w KQkq - 0 8",
  san: ["O-O-O", "O-O"],
  evals: [20, 20, 25],
  lines: { 0: ["O-O-O", "O-O"] },
  judgements: { 0: J.GOOD, 1: J.GOOD },
  userColor: "w",
  result: null,
  endMethod: null,
  moments: [],
});
const XRAY = S.segment({
  fen: "4k3/8/8/4N3/8/8/4R3/4R1K1 b - - 0 40",
  san: ["Kd8"],
  evals: [500, 500],
  lines: { 0: ["Kd8"] },
  judgements: { 0: J.GOOD },
  userColor: "w",
  result: null,
  endMethod: null,
  moments: [],
});
const STALEMATE = S.segment({
  fen: "7k/8/6K1/8/8/8/8/5Q2 w - - 0 60",
  san: ["Qf7"],
  evals: [mate("w", 1), 0],
  lines: { 0: ["Qf8#"] },
  judgements: { 0: J.BLUNDER },
  userColor: "w",
  result: "draw",
  endMethod: "STALEMATE",
  moments: [0],
});
const MATED = S.segment({
  fen: "7k/8/6K1/8/8/8/8/5Q2 w - - 0 60",
  san: ["Qf8#"],
  evals: [mate("w", 1), mate("w", 0)],
  lines: { 0: ["Qf8#"] },
  judgements: { 0: J.BEST },
  userColor: "w",
  result: "win",
  endMethod: "CHECKMATE",
  moments: [],
});
/** 5.Re1 d5 6.Bxd5 Qxd5 7.Nc3! (the in-between move hits the queen) Qa5 8.Nxe4: material comes back at the end. */
const ZWISCHENZUG = S.segment({
  fen: "r1bqkb1r/pppp1ppp/2n5/4p3/2B1n3/5N2/PPPP1PPP/RNBQ1RK1 w kq - 0 5",
  san: ["Re1", "d5"],
  evals: [30, 30, 30],
  lines: { 0: ["Re1", "d5", "Bxd5", "Qxd5", "Nc3", "Qa5", "Nxe4"] },
  judgements: { 0: J.BEST, 1: J.BEST },
  userColor: "w",
  result: null,
  endMethod: null,
  moments: [],
});

const TRICKY: readonly [string, CoachGameInput, number, string][] = [
  ["en passant", EN_PASSANT, 0, "Why exf6?"],
  ["promotion", PROMOTION, 0, "Should I promote?"],
  ["castling", CASTLING, 0, "Can I castle here?"],
  ["x-ray", XRAY, 0, "Is my knight on e5 defended?"],
  ["stalemate", STALEMATE, 0, "What happened?"],
  ["mate", MATED, 1, "How did it end?"],
  ["zwischenzug", ZWISCHENZUG, 0, "Explain the line move by move"],
];

/* ---- the fixtures every catalogue is built over ---------------------------------------------------------------- */

const STAGING_IDS: readonly S.StagingScopeId[] = [
  "a9-after-bxa6",
  "a9-before-bxa6",
  "a12",
  "a20-before-bxe4",
  "a20-after-bxe4",
  "a34",
  "bank29",
  "bank12",
  "b1-review-moment",
  "run4-9",
  "run4-9-after",
  "run4-23",
  "run4-30",
  "run4-pin-w",
  "run4-pin-b",
  "bank29-abandon-loss",
  "bank29-abandon-win",
  "bank29-mated",
];
const PROBE = "Is my queen on g3 safe? Where can it go safely? What is my opponent threatening? Can I castle? Is this the game where I missed 12.Qg5+?";

describe("claim catalogue: every claim passes the verifier on its own scope", () => {
  it("staging positions (with a question that switches on every question-driven kind)", () => {
    for (const id of STAGING_IDS) {
      const { input, ply } = S.stagingInput(id);
      assertAllVerify(buildGameCatalogue(input!, { ply, question: typed(PROBE) }), id);
      assertAllVerify(buildGameCatalogue(input!, { ply, question: typed("") }), `${id} (no question)`);
    }
  });
  it("the golden corpus (50 positions, their what-ifs included)", () => {
    for (const g of loadGolden()) {
      const fen = replayOf(g.game).fens[g.ply] as string;
      const whatIf: CatalogueWhatIf | null = g.whatIf ? { kind: "legal", fen, uci: g.whatIf.uci, anchor: null, replyPv: g.whatIf.replyPv, eval: g.whatIf.eval } : null;
      assertAllVerify(buildGameCatalogue(g.game, { ply: g.ply, question: g.question, whatIf }), g.id);
    }
  });
  it("every ply of the G-01 design game", () => {
    const n = replayOf(G01.game).san.length;
    for (let p = 0; p <= n; p++) assertAllVerify(buildGameCatalogue(G01.game, { ply: p, question: typed(PROBE) }), `G01@${p}`);
  });
  it("tricky positions", () => {
    for (const [name, input, ply, q] of TRICKY) assertAllVerify(buildGameCatalogue(input, { ply, question: typed(q) }), name);
  });
  it("the general thread (recent games, profile, bank, a what-if)", () => {
    const input = { recentGames: [S.GAME_A_GENERAL], weakness: S.GENERAL_WEAKNESS, bank: S.GENERAL_BANK };
    const t = typedWhatIf("In that line, what if Black answered 12.Qg5+ with Kf8?", S.stagingScope("general"));
    assertAllVerify(buildGeneralCatalogue(input, { question: typed("What should I study?"), askedFen: S.GAME_A_GENERAL.startFen, userColor: "w", whatIf: catalogueWhatIf(t, null) }), "general");
    // A legal what-if on the general board, with the engine's mate line (its eval is the position's after the move).
    const fen = S.GAME_A_GENERAL.startFen;
    const legal: CatalogueWhatIf = { kind: "legal", fen, uci: "d2g5", anchor: null, replyPv: ["g8h7", "g5g7"], eval: mate("w", 1) };
    const withLine = buildGeneralCatalogue(input, { question: typed("What if Qg5+?"), askedFen: fen, userColor: "w", whatIf: legal });
    assertAllVerify(withLine, "general what-if");
    assert.equal(withLine.claims.find((c) => c.key === "whatif.line")?.text, "If you played 12.Qg5+, the engine's line is 12.Qg5+ Kh7 13.Qg7#, which ends in checkmate.");
  });
});

describe("claim catalogue: shape", () => {
  const cat = buildGameCatalogue(S.BANK_29, { ply: 0, question: typed("Explain 29.Qf1") });
  it("ids and keys are unique, texts are sentences, ids say their group", () => {
    assert.equal(new Set(cat.claims.map((c) => c.id)).size, cat.claims.length);
    assert.equal(new Set(cat.claims.map((c) => c.key)).size, cat.claims.length);
    for (const c of cat.claims) {
      assert.match(c.text, /^[A-Z0-9].*[.!?]$/, c.text);
      assert.match(c.id, c.group === "game" ? /^g\d+$/ : /^t\d+$/);
      assert.ok((CLAIM_KINDS as readonly string[]).includes(c.kind));
    }
  });
  it("is deterministic, and the game claims are the same bytes for every turn of a thread", () => {
    const again = buildGameCatalogue(S.BANK_29, { ply: 0, question: typed("Explain 29.Qf1") });
    assert.deepEqual(again.claims, cat.claims);
    const other = buildGameCatalogue(S.BANK_29, { ply: 1, question: typed("Something else") });
    assert.deepEqual(other.claims.filter((c) => c.group === "game"), buildGameClaims(S.BANK_29));
    assert.deepEqual(cat.claims.filter((c) => c.group === "game"), buildGameClaims(S.BANK_29));
  });
  it("has 20-110 claims on a typical turn (round 8: a note for every move of a line) and always the can't-tell claims", () => {
    for (const id of STAGING_IDS) {
      const { input, ply } = S.stagingInput(id);
      const n = buildGameCatalogue(input!, { ply, question: typed("Why?") }).claims.length;
      assert.ok(n >= 20 && n <= 110, `${id}: ${n}`);
    }
    for (const k of ["meta.unknown", "meta.more", "meta.offtopic", "meta.instructions", "meta.plan"]) assert.ok(keys(cat).has(k), k);
  });
  it("phrasing is chosen by key (stable) and a claim embeds after a connective in lower case", () => {
    assert.equal(pick("move.0.engine", ["a", "b"]), pick("move.0.engine", ["a", "b"]));
    assert.equal(claimBody("Your 9.Bxa6 was a blunder."), "your 9.Bxa6 was a blunder");
    assert.equal(claimBody("9.Bxa6 was a blunder."), "9.Bxa6 was a blunder");
    assert.equal(claimBody("I can't tell you that from this game."), "I can't tell you that from this game");
  });
  it("the contexts name the colour and the position, never a claim", () => {
    assert.equal(gameContext(S.BANK_29), "Context: you (the player) are White; the game's last move was 29…Qxf1+.");
    assert.equal(turnContext(S.BANK_29, 0), "Context: the board shows the position at the start; the game's next move from it was 29.Qf1; you are to move.");
  });
  it("every kind the pipeline can emit appears over the fixtures", () => {
    const seen = new Set<string>();
    const add = (c: Catalogue) => c.claims.forEach((x) => seen.add(x.kind));
    for (const id of STAGING_IDS) {
      const { input, ply } = S.stagingInput(id);
      add(buildGameCatalogue(input!, { ply, question: typed(PROBE) }));
    }
    for (const g of loadGolden()) add(buildGameCatalogue(g.game, { ply: g.ply, question: g.question }));
    for (const [, input, ply, q] of TRICKY) add(buildGameCatalogue(input, { ply, question: typed(q) }));
    add(buildGeneralCatalogue({ recentGames: [S.GAME_A_GENERAL], weakness: S.GENERAL_WEAKNESS, bank: S.GENERAL_BANK }, { question: typed("x"), askedFen: S.GAME_A_GENERAL.startFen, userColor: "w" }));
    const wi = (q: string, scope: S.StagingScopeId, engine: { replyPv: string[]; eval: number } | null) => {
      const { input, ply } = S.stagingInput(scope);
      add(buildGameCatalogue(input!, { ply, question: typed(q), whatIf: catalogueWhatIf(typedWhatIf(q, S.stagingScope(scope)), engine) }));
    };
    wi("What if Nxe4?", "a9-after-bxa6", { replyPv: ["g5h6", "f8e8", "a6b5", "c7c6", "c3e4", "c6b5", "h6g7"], eval: 350 });
    wi("What if Nxe4?", "a9-after-bxa6", null);
    wi("What if Qxa7?", "run4-23", null);
    const missing = CLAIM_KINDS.filter((k) => !seen.has(k));
    assert.deepEqual(missing, []);
  });
});

describe("claim catalogue: what the renderings say is what chess.js says", () => {
  it("9.Bxa6 (staging Q1): the grade, both evals, the engine's choice, the bishop left hanging, the reply", () => {
    const cat = buildGameCatalogue(S.GAME_A_9, { ply: 1, question: typed("Why was my move 9.Bxa6 bad?") });
    assert.equal(text(cat, "move.0.grade"), "Your 9.Bxa6 was a blunder.");
    assert.equal(text(cat, "move.0.before"), "Before 9.Bxa6 you were winning (+4.2 for White).");
    // (Round 11: −0.8 is within 0.3 of the 0.5 boundary: the number only.)
    assert.equal(text(cat, "move.0.after"), "After 9.Bxa6 it was about −0.8 for White.");
    assert.match(text(cat, "move.0.engine"), /9\.e5/);
    assert.equal(text(cat, "move.0.hang.a6"), "9.Bxa6 left your bishop on a6 hanging: it is attacked by the knight on b8, the rook on a7 and the pawn on b7 with no defenders.");
    assert.equal(text(cat, "move.1.fx.capture"), "9…bxa6 takes your bishop on a6.");
  });
  it("material by prefix: the count at the last quoted move (run 4 F2/F3/F4), never cut before a capture", () => {
    const f2 = buildGameCatalogue(S.RUN4_9, { ply: 1, question: typed("") });
    // (Round 8: exactly one piece apart says the piece.)
    assert.equal(text(f2, "line.best.1.mat.7"), "After 9…Bxg5 10.dxe5 dxe5 11.Qg3 Bf6 12.Rad1 Qe7 you end a bishop down.");
    const f3 = buildGameCatalogue(S.RUN4_23, { ply: 0, question: typed("") });
    assert.match(text(f3, "line.best.0.mat.8"), /26\.Qe7\+ Kh6 you (?:end|come out) three pawns' worth of material up(?:, though the engine rates it \+5\.2 for White: your pawn on b7 is one step from promoting)?\.$/);
    assert.ok(!keys(f3).has("line.best.0.trade"), "a rook for a queen is not a queen trade");
    const f4 = buildGameCatalogue(S.RUN4_30, { ply: 0, question: typed("") });
    // (Round 11: after 34.e6 Black, to move, queens with 34…a1=Q: no "material is level" there.)
    assert.ok(!keys(f4).has("line.best.0.mat.8"), "no count while the other side promotes next");
    for (const cat of [f2, f3, f4]) {
      for (const c of cat.claims.filter((x) => x.kind === "line_material")) {
        // The quote's next move in its line is never a capture.
        const plies = Number(c.params.plies);
        const line = cat.claims.find((x) => x.kind === "line" && c.key.startsWith(x.key.replace(/\.line$/, "")));
        if (!line) continue;
        const next = line.moves[plies];
        assert.ok(!next || !next.includes("x"), `${c.key} stops before ${next}`);
      }
    }
  });
  it("a defender that is pinned is said to be pinned (run 4 F6)", () => {
    const cat = buildGameCatalogue(S.RUN4_PIN_W, { ply: 0, question: typed("Is my knight on g3 defended?") });
    assert.equal(text(cat, "sq.now.g3"), "Your knight on g3 is attacked by the queen on g6 and has no defender that can take back: its only defender, your pawn on f2, is pinned.");
    assert.equal(text(cat, "pin.now.a7.f2"), "The bishop on a7 pins your pawn on f2 to your king on g1.");
  });
  it("the ending from the member's side (two-player test) and the decisive move", () => {
    assert.equal(text(buildGameCatalogue(S.BANK_29_ABANDON_LOSS, { ply: 0, question: typed("") }), "game.ending"), "You left the game and did not come back in time, so it counted as a loss.");
    assert.equal(text(buildGameCatalogue(S.BANK_29_ABANDON_WIN, { ply: 0, question: typed("") }), "game.ending"), "Your opponent left the game and did not come back, so you won.");
    assert.equal(text(buildGameCatalogue(S.BANK_29, { ply: 0, question: typed("") }), "game.ending"), "You resigned.");
    assert.equal(text(buildGameCatalogue(S.B1_60, { ply: 0, question: typed("") }), "game.ending"), "You ran out of time.");
  });
  it("en passant: the pawn taken is the one beside, not on the arrival square", () => {
    const cat = buildGameCatalogue(EN_PASSANT, { ply: 0, question: typed("") });
    assert.equal(text(cat, "move.0.fx.capture"), "3.exf6 takes your opponent's pawn on f5.");
    const after = new Chess(EN_PASSANT.startFen);
    const m = after.move("exf6");
    assert.ok(m.flags.includes("e"));
    // The pawn that just captured is not called "hanging" while the exchange is on.
    assert.ok(!keys(cat).has("sq.played0.f6.hanging"));
  });
  it("promotion: the promoted piece and the material it brings", () => {
    const cat = buildGameCatalogue(PROMOTION, { ply: 0, question: typed("") });
    assert.equal(text(cat, "move.0.fx.promotion"), "50.a8=Q promotes the pawn to a queen.");
    // (Round 8: a count far from the engine's verdict carries it, with the pawn about to promote as the reason.)
    assert.equal(text(cat, "pos.material"), "You are a pawn up, though the engine rates it +9.0 for White: your pawn on a7 is one step from promoting.");
    const c = new Chess(PROMOTION.startFen);
    c.move("a8=Q");
    assert.equal(materialBalance(c.fen(), "w"), 9);
    assert.match(text(cat, "line.best.0.mat.1"), /(?:nine pawns' worth of material|a queen) up/);
  });
  it("castling rights and the castling moves themselves", () => {
    const cat = buildGameCatalogue(CASTLING, { ply: 0, question: typed("Can I castle here?") });
    assert.equal(text(cat, "pos.castling"), "You can castle now (8.O-O or 8.O-O-O).");
    assert.equal(text(cat, "move.0.fx.castle"), "8.O-O-O castles queenside.");
    const noRights = S.segment({ fen: "r3k2r/8/8/8/8/8/8/R3K2R w kq - 0 30", san: ["Kd1"], evals: [0, 0], lines: {}, judgements: {}, userColor: "w", result: null, endMethod: null, moments: [] });
    assert.equal(text(buildGameCatalogue(noRights, { ply: 0, question: typed("Can I still castle?") }), "pos.castling"), "You have no castling rights left.");
  });
  it("an x-ray battery: the rook behind the rook defends too", () => {
    const cat = buildGameCatalogue(XRAY, { ply: 0, question: typed("Is my knight on e5 defended?") });
    assert.equal(text(cat, "sq.now.e5"), "Your knight on e5 is defended by your rook on e2 and your rook on e1 and is not attacked.");
  });
  it("a zwischenzug in a line: the count after the capture, and level again at the end", () => {
    const cat = buildGameCatalogue(ZWISCHENZUG, { ply: 0, question: typed("") });
    // (Round 11: who wins or gives up the material is said.)
    assert.equal(text(cat, "line.best.0.mat.4"), "5.Re1 d5 6.Bxd5 Qxd5 costs you a bishop for a pawn, though the engine rates it +0.3 for White.");
    assert.equal(text(cat, "line.best.0.mat.7"), "5.Re1 d5 6.Bxd5 Qxd5 7.Nc3 Qa5 8.Nxe4 wins you a pawn and a knight for a bishop.");
    assert.equal(text(cat, "pos.material"), "You are a pawn down.");
  });
  it("stalemate and mate", () => {
    const st = buildGameCatalogue(STALEMATE, { ply: 0, question: typed("") });
    assert.equal(text(st, "move.0.fx.stalemate"), "60.Qf7 is stalemate.");
    assert.equal(text(st, "move.0.bestfx.mate"), "60.Qf8# is checkmate.");
    assert.match(text(st, "line.best.0.line"), /60\.Qf8#, which ends in checkmate\.$/);
    assert.equal(text(st, "game.ending"), "The game was drawn by stalemate.");
    assert.equal(text(st, "move.0.before"), "Before 60.Qf7 you had a forced mate in 1.");
    const m = buildGameCatalogue(MATED, { ply: 1, question: typed("") });
    assert.equal(text(m, "pos.mate"), "After 60.Qf8#, it is checkmate.");
    assert.ok(!keys(m).has("pos.turn"), "no 'whose move' in a finished position");
    assert.equal(text(m, "game.ending"), "You won by checkmate.");
    const a12 = buildGameCatalogue(S.GAME_A_12, { ply: 0, question: typed("") });
    assert.equal(text(a12, "line.best.0.line"), "From here the engine's line is 12.Qg5+ Kh7 13.Qg7#, which ends in checkmate.");
    assert.equal(text(a12, "line.best.0.mate_support"), "In 12.Qg5+ Kh7 13.Qg7#, your bishop on h6 covers g7.");
    // Round 8 (item 2f): the knight on f6 is defended by the bishop on e7 and worth less than the queen: no fork.
    assert.equal(text(a12, "move.0.bestfx.hits"), "After 12.Qg5+ your queen on g5 attacks the knight on f6.");
  });
  it("a check, the move that blocks it and the legal replies (bank game, 28…Qb1+)", () => {
    const cat = buildGameCatalogue(S.BANK_29, { ply: 0, question: typed("") });
    assert.equal(text(cat, "pos.check"), "You are in check from the queen on b1.");
    const replies = new Chess(S.BANK_29.startFen).moves();
    assert.equal(text(cat, "pos.check_replies"), `The legal replies to the check are ${replies.slice(0, -1).map((s) => `29.${s}`).join(", ")} and 29.${replies.at(-1)}.`);
    assert.equal(text(cat, "move.0.fx.block"), "29.Qf1 blocks the check from the queen on b1.");
    assert.equal(text(cat, "line.reply.1.pawn_ending"), "After 29…Qxf1+ 30.Kxf1 Rxe5 31.fxe5 a4 it is a pawn ending.");
  });
  it("threats are the captures the other side would win; safe squares are where the piece does not hang", () => {
    const t = buildGameCatalogue(S.RUN4_23, { ply: 0, question: typed("What is Black threatening?") });
    assert.equal(text(t, "threat.b7"), "Your opponent's rook on b8 and the queen on c6 attack your pawn on b7, and your pawn on b7 has no defenders.");
    const s = buildGameCatalogue(S.GAME_A_34, { ply: 0, question: typed("My queen on g3 is attacked. Which squares can it go to safely?") });
    // The complete list (run 5 Q7 got one square), the engine's move first; the first squares also in detail.
    const list = text(s, "safe.g3.list");
    assert.match(list, /^Your queen on g3 can go to 34\.Q\w+(?:, 34\.Q\w+)*(?: or 34\.Q\w+)? without being lost\.$/);
    const safeTo = s.claims.filter((x) => x.kind === "safe_move" && x.params.safe).map((x) => String(x.params.to));
    for (const to of safeTo) assert.ok(list.includes(to), `${to} in the list`);
    for (const c of s.claims.filter((x) => x.kind === "safe_move" && x.params.safe)) {
      const after = new Chess(S.GAME_A_34.startFen);
      after.move({ from: String(c.params.from), to: String(c.params.to) });
      assert.ok(!after.isCheckmate());
    }
  });
  it("the question's own move: in this game, or not", () => {
    const cat = buildGameCatalogue(S.BANK_29, { ply: 0, question: typed("Is this the same game where I missed 12.Qg5+?") });
    assert.equal(text(cat, "question.22.Qg5"), "There is no 12.Qg5+ in this game.");
    const a12 = buildGameCatalogue(S.GAME_A_12, { ply: 0, question: typed("Did I miss 12.Qg5+ here?") });
    assert.equal(text(a12, "question.22.Qg5.played"), "At move 12 of this game the move played was 12.Bf4.");
  });
  it("what-ifs: illegal (with the reason), with the engine's line, and with the engine down", () => {
    const q6 = typedWhatIf("In that line, what if Black answered 12.Qg5+ with Kf8?", S.stagingScope("general"));
    const g = buildGeneralCatalogue({ recentGames: [S.GAME_A_GENERAL], weakness: null, bank: null }, { question: typed("x"), askedFen: S.GAME_A_GENERAL.startFen, userColor: "w", whatIf: catalogueWhatIf(q6, null) });
    assert.equal(text(g, "whatif.illegal"), "12…Kf8 is not legal after 12.Qg5+: Black is in check from the queen on g5, and f8 is covered by your bishop on h6.");
    const nxe4 = typedWhatIf("What if Nxe4?", S.stagingScope("a9-after-bxa6"));
    const withEngine = buildGameCatalogue(S.GAME_A_9, { ply: 1, question: typed("What if Nxe4?"), whatIf: catalogueWhatIf(nxe4, { replyPv: ["g5h6", "f8e8", "a6b5", "c7c6", "c3e4", "c6b5", "h6g7"], eval: 350 }) });
    assert.equal(text(withEngine, "whatif.reply"), "After 9…Nxe4 your best reply is 10.Bh6+, which gives check.");
    assert.equal(text(withEngine, "whatif.eval"), "After 9…Nxe4 you would be winning (+3.5 for White).");
    const down = buildGameCatalogue(S.GAME_A_9, { ply: 1, question: typed("What if Nxe4?"), whatIf: catalogueWhatIf(nxe4, null) });
    assert.equal(text(down, "whatif.no_engine"), "The engine is unavailable right now, so I can't give the line after 9…Nxe4.");
    assert.equal(text(down, "whatif.fx.capture"), "9…Nxe4 takes your pawn on e4.");
    assert.equal(text(down, "whatif.takers"), "After 9…Nxe4, your opponent's knight on e4 can be taken by your knight on c3.");
    assert.ok(!keys(down).has("whatif.line"));
  });
  it("the general thread: recent games from the member's side, the profile as P6 names it, the bank", () => {
    const g = buildGeneralCatalogue({ recentGames: [S.GAME_A_GENERAL], weakness: S.GENERAL_WEAKNESS, bank: S.GENERAL_BANK }, { question: typed("x"), askedFen: S.GAME_A_GENERAL.startFen, userColor: "w" });
    assert.equal(text(g, "recent.gameA.result"), "You lost your last game: you resigned.");
    assert.equal(text(g, "weakness.top"), "Your most common mistake is missed checks: in 7 of your last 20 games.");
    assert.equal(text(g, "study.themes"), "Practise these themes this week: missed checks and hanging pieces.");
    assert.equal(text(g, "bank.due"), "6 positions are due for review in your Mistake Bank.");
    assert.equal(g.claims.filter((c) => c.group === "game").length, g.claims.length - g.claims.filter((c) => c.group === "turn").length);
  });
});

/* ---- 2026-12 dev browser passes (coordinator notes) ------------------------------------------------------------ */

/** Scholar's mate from the winner's side: 3…Nf6?? allows 4.Qxf7#; the book ends before it. */
const SCHOLAR = S.segment({
  fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  san: ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"],
  evals: [30, 30, 30, 30, 30, 20, mate("w", 1), mate("w", 0)],
  lines: { 5: ["g6"], 6: ["Qxf7#"] },
  judgements: { 0: J.BOOK, 1: J.BOOK, 2: J.BOOK, 3: J.BOOK, 4: J.BOOK, 5: J.BLUNDER, 6: J.BEST },
  userColor: "w",
  result: "win",
  endMethod: "CHECKMATE",
  moments: [5],
  opening: { eco: "C23", name: "Bishop's Opening" },
});

/** 8.Ng5?? hangs the knight; the game took it with 8…hxg5, a loss decided there. */
const HUNG_KNIGHT = S.segment({
  fen: "r1bq1rk1/ppp1bpp1/2np1n1p/4p3/2B1P3/2NP1N1P/PPP2PP1/R1BQ1RK1 w - - 0 8",
  san: ["Ng5", "hxg5", "Bxg5", "Kh8"],
  evals: [40, -260, -270, -280, -280],
  lines: { 0: ["Be3"], 1: ["hxg5", "Bxg5", "Kh8"] },
  judgements: { 0: J.BLUNDER, 1: J.BEST, 2: J.GOOD, 3: J.GOOD },
  userColor: "w",
  result: "loss",
  endMethod: "RESIGNATION",
  moments: [0],
});

describe("claim catalogue: dev browser-pass findings", () => {
  it("book moves come from the opening facts only: 3…Nf6 (the blunder) is never a book move", () => {
    const cat = buildGameCatalogue(SCHOLAR, { ply: 5, question: typed("What happened?") });
    assertAllVerify(cat, "scholar");
    assert.equal(text(cat, "game.book"), "The book moves of this game were 1.e4 e5 2.Bc4 Nc6 3.Qh5.");
    assert.equal(text(cat, "game.left_book"), "The game left the book with 3…Nf6.");
    assert.ok(cat.claims.every((c) => !/Nf6/.test(c.text) || !/\bbook\b/.test(c.text) || c.key === "game.left_book"));
    // The false review sentence of the winner's review is refused by the verifier in this game's scope.
    const r = verifySentence("Your opponent's reply 2…Nc6 and 3…Nf6 were book moves.", cat.verifyScope);
    assert.equal(r.ok, false);
  });
  it("what the decisive move allowed (the engine's line) and what happened next are separate, each at its own move", () => {
    const cat = buildGameCatalogue(HUNG_KNIGHT, { ply: 0, question: typed("Where did I lose it?") });
    assertAllVerify(cat, "hung knight");
    assert.match(text(cat, "game.decisive.0"), /^(?:8\.Ng5 decided the game|The game was decided by 8\.Ng5)\.$/);
    assert.match(text(cat, "game.decisive.0.reply.line"), /^After 8\.Ng5 the engine's line was 8…hxg5 9\.Bxg5 Kh8, about −2\.6 for White\.$/);
    assert.match(text(cat, "game.decisive.0.game.line"), /^In the game it went 8\.Ng5 hxg5 9\.Bxg5 Kh8\.$/);
    // The knight is lost on the move that takes it (8…hxg5), and the count is at the last quoted move.
    const mat = cat.claims.filter((c) => c.key.startsWith("game.decisive.0.game.mat")).map((c) => c.text);
    assert.ok(mat.some((t) => /hxg5 9\.Bxg5 (?:you end|you come out) two pawns' worth of material down\.$/.test(t)), mat.join(" | "));
  });
});
