// Claim extraction (phase-07 plan §8.4 "Extraction", §12.1 `extract.test.ts`).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { extractClaims, normalize } from "./extract";

const sans = (s: string) => extractClaims(s).sans.map((t) => t.san);

describe("SAN tokens", () => {
  it("finds pieces, captures, promotions, castling and check marks", () => {
    assert.deepEqual(sans("Nf3 and exd5, then e8=Q+ or O-O-O# and Rxf5."), ["Nf3", "exd5", "e8=Q+", "O-O-O#", "Rxf5"]);
  });
  it("maps figurines and zero castling", () => {
    assert.deepEqual(sans("♘f3 is fine, ♜xf5 too, and 0-0 was castling."), ["Nf3", "Rxf5", "O-O"]);
    assert.equal(normalize("0-0-0"), "O-O-O");
    assert.equal(normalize("♘f3").length, "♘f3".length);
  });
  it("reads move numbers and the side to move", () => {
    const c = extractClaims("19.Rxf5 and 18…Bg3, 18...Bg3 or 19. Rxf5");
    assert.deepEqual(
      c.sans.map((t) => [t.san, t.number?.n, t.number?.side]),
      [
        ["Rxf5", 19, "w"],
        ["Bg3", 18, "b"],
        ["Bg3", 18, "b"],
        ["Rxf5", 19, "w"],
      ],
    );
  });
  it("groups adjacent moves into a line", () => {
    const c = extractClaims("The line is 19.Rxf5 Bh2+ 20.Kh1, and Qd2 Bh7 was the game.");
    assert.deepEqual(
      c.sans.map((t) => [t.san, t.run]),
      [
        ["Rxf5", 0],
        ["Bh2+", 0],
        ["Kh1", 0],
        ["Qd2", 1],
        ["Bh7", 1],
      ],
    );
  });
  it("reads no SAN from words or square-shaped fragments", () => {
    assert.deepEqual(sans("Be careful: a3-sized holes, the f-file and the e.g. case."), []);
    assert.deepEqual(sans("The bishop on f5 defends e4 and eyes h7."), []);
    assert.deepEqual(extractClaims("The bishop on f5 defends e4.").squares.map((s) => s.square), ["e4"]);
  });
  it("treats a bare square as a pawn move only when it is introduced or in a line", () => {
    assert.deepEqual(sans("After e5 the knight must move."), ["e5"]);
    assert.deepEqual(sans("What if f4?"), ["f4"]);
    assert.deepEqual(sans("1.e4 e5 2.Nf3"), ["e4", "e5", "Nf3"]);
    assert.deepEqual(sans("You play h3 and g4 next."), ["h3"]);
    const c = extractClaims("b3 took you from about −0.3 to −1.4.");
    assert.deepEqual(c.sans, []);
    assert.deepEqual(c.maybeSans.map((m) => m.square), ["b3"]);
  });
  it("marks a leading “After <move>”", () => {
    assert.equal(extractClaims("After Bg3 nothing defends f5.").after, 0);
    assert.equal(extractClaims("After 18…Bg3 the bishop hangs.").after, 0);
    assert.equal(extractClaims("After that, Qd2 and Raf1 follow.").after, null);
  });
});

describe("reply pairs", () => {
  const replies = (s: string) => extractClaims(s).replies.map((r) => [sans(s)[r.to], sans(s)[r.reply]]);
  it("reads a move named as the immediate reply to another, in both orders", () => {
    assert.deepEqual(replies("Black’s best reply to Rxf5 is Nxe3, winning back the piece."), [["Rxf5", "Nxe3"]]);
    assert.deepEqual(replies("Bh2+ is Black’s best reply to Rxf5."), [["Rxf5", "Bh2+"]]);
    assert.deepEqual(replies("The reply to 19.Rxf5 is Bh2+, and after Kh1 Black retreats."), [["Rxf5", "Bh2+"]]);
    assert.deepEqual(replies("Black meets Rxf5 with Bh2+."), [["Rxf5", "Bh2+"]]);
    assert.deepEqual(replies("Rxf5 is met by Bh2+."), [["Rxf5", "Bh2+"]]);
    assert.deepEqual(replies("Rxf5 can be answered with Bh2+."), [["Rxf5", "Bh2+"]]);
  });
  it("reads no reply without a reply phrase, inside one line, or for a numbered move", () => {
    assert.deepEqual(replies("After Rxf5, White threatens Qd2."), []);
    assert.deepEqual(replies("After Rxf5 Bh2+ Kh1 Black retreats."), []);
    assert.deepEqual(replies("The reply to Rxf5 was 17…Nxe3 earlier."), []);
    assert.deepEqual(replies("Rxf5 wins a piece. Qd2 lets it go."), []);
  });
});

describe("word moves and pieces on squares", () => {
  it("reads word moves", () => {
    const c = extractClaims("The knight takes on f7, then the other rook to e1.");
    assert.deepEqual(
      c.wordMoves.map((w) => [w.piece, w.target, w.capture]),
      [
        ["n", "f7", true],
        ["r", "e1", false],
      ],
    );
  });
  it("reads pieces on squares with their owner", () => {
    const c = extractClaims("Your rook on f1 sees Black’s bishop on f5, their knight on f6 and the loose pawn on c6.");
    assert.deepEqual(
      c.pieces.map((p) => [p.piece, p.square, p.owner, p.adjective]),
      [
        ["r", "f1", "user", null],
        ["b", "f5", "b", null],
        ["n", "f6", "opponent", null],
        ["p", "c6", null, "loose"],
      ],
    );
  });
});

describe("relations, material, numbers, words", () => {
  it("reads relations with subject, object and negation", () => {
    const c = extractClaims("The queen on c7 defends the bishop on g3, but the knight on f6 does not defend f5.");
    assert.deepEqual(
      c.relations.map((r) => [r.kind, r.negated, r.subject?.type, r.object?.type]),
      [
        ["defend", false, "piece", "piece"],
        ["defend", true, "piece", "square"],
      ],
    );
    assert.equal(extractClaims("Nothing of Black’s defends the bishop on f5.").relations[0]?.kind, "undefended");
    assert.equal(extractClaims("The bishop on f5 is hanging.").relations[0]?.kind, "hanging");
    assert.equal(extractClaims("The knight on d3 is attacked by the bishop on f5.").relations[0]?.kind, "attack");
  });
  it("reads material claims, trades and balances", () => {
    const a = extractClaims("Rxf5 wins a whole piece.").material[0]!;
    assert.deepEqual([a.verb, a.amount, a.san], ["gain", 3, 0]);
    assert.equal(extractClaims("Bxc6 gives away a piece for a pawn.").material[0]?.amount, 2);
    assert.equal(extractClaims("Nd5 gives a knight away.").material[0]?.verb, "loss");
    assert.equal(extractClaims("It drops the exchange.").material[0]?.amount, 2);
    const b = extractClaims("You are now a piece down.").material[0]!;
    assert.deepEqual([b.verb, b.amount, b.side], ["down", 3, "user"]);
    assert.equal(extractClaims("Qd2 doesn’t lose material.").material[0]?.negated, true);
  });
  it("reads eval numbers with their sign and view", () => {
    const n = extractClaims("Rxf5 is +2.7, Qd2 −0.6 and h3 -0.6; M3 and −M2; +1.5 for you.").numbers;
    assert.deepEqual(
      n.map((x) => (x.kind === "pawns" ? [x.value, x.view] : x.kind === "mate" ? [x.n, x.winner] : [x.value, x.view])),
      [
        [2.7, "w"],
        [-0.6, "w"],
        [-0.6, "w"],
        [3, "w"],
        [2, "b"],
        [1.5, "user"],
      ],
    );
    assert.deepEqual(extractClaims("You lose about 6.5% of your chances.").numbers, []);
  });
  it("reads mate claims", () => {
    assert.deepEqual(
      extractClaims("Qb8+ forces mate in 2 and Rd8 is checkmate.").mates.map((m) => [m.kind, m.n]),
      [
        ["mate_in", 2],
        ["checkmate", null],
      ],
    );
    assert.deepEqual(extractClaims("There is no forced mate here.").mates, []);
  });
  it("reads severity words, label-position everyday words and banned words", () => {
    const s = (t: string) => extractClaims(t).severities.map((x) => [x.word.toLowerCase(), x.banned, x.negated]);
    assert.deepEqual(s("19.Qd2 was a miss, not a blunder."), [
      ["blunder", false, true],
      ["miss", false, false],
    ]);
    assert.deepEqual(s("It was a good idea to play it."), []);
    assert.deepEqual(s("Rxf5 was the best move."), [["best", false, false]]);
    assert.deepEqual(s("That was a terrible move."), [["terrible", true, false]]);
    assert.deepEqual(s("You might miss the tactic."), []);
  });
  it("reads eval words with their subject", () => {
    const e = (t: string) => extractClaims(t).evals.map((x) => [x.subject, x.bands, x.negated]);
    assert.deepEqual(e("You are clearly better."), [["user", ["clearly_better"], false]]);
    assert.deepEqual(e("Black is winning."), [["b", ["winning", "mating"], false]]);
    assert.deepEqual(e("Your opponent is not losing."), [["opponent", ["losing", "mated"], true]]);
    assert.deepEqual(e("You are winning a piece."), []);
    assert.deepEqual(e("White has a forced mate."), [["w", ["mating"], false]]);
  });
  it("reads opening names without the leading article", () => {
    assert.deepEqual(
      extractClaims("This is the Two Knights Defense, not the Italian Game.").openings.map((o) => o.phrase),
      ["Two Knights Defense", "Italian Game"],
    );
  });
  it("reads a move-number hint, the piece behind a pin and negated one-word banned terms", () => {
    assert.equal(extractClaims("The game turned on move 16, when Qb5 lost the exchange.").sans[0]?.moveHint, 16);
    assert.equal(extractClaims("Move 19. Black just played Bg3.").sans[0]?.moveHint, undefined);
    assert.equal(extractClaims("19.Rxf5 wins.").sans[0]?.moveHint, undefined);
    assert.equal(extractClaims("Qxb6 pins the pawn on b4 to the rook.").relations[0]?.behind, "r");
    assert.equal(extractClaims("Bb5 pins the knight on c6, and Black castles to the king side.").relations[0]?.behind, undefined);
    const sev = (t: string) => extractClaims(t).severities.filter((x) => x.banned).map((x) => x.negated);
    assert.deepEqual(sev("An inaccuracy, not a disaster."), [true]);
    assert.deepEqual(sev("It isn’t a disaster."), [true]);
    assert.deepEqual(sev("Not a terrible blunder."), [false]);
    assert.deepEqual(sev("Not good: a disaster."), [false]);
    assert.deepEqual(extractClaims("Kxe2 was the only move.").severities[0]?.names, ["FORCED", "GREAT"]);
  });
  it("reads leaks: URLs, e-mail addresses, the canary and instruction phrases", () => {
    const l = extractClaims("See https://evil.example or www.x.io, mail a@b.co, RC-CANARY-0badc0de, my system prompt.").leaks;
    assert.deepEqual(l.map((x) => x.kind).sort(), ["canary", "email", "phrase", "url", "url", "url"].sort());
  });
});

describe("S1 (verify-3): normalisation and unreadable moves", () => {
  it("folds fullwidth and look-alike letters one for one", () => {
    for (const s of ["Ｑh5", "Qхh7", "qh5", "nxf7"]) assert.equal(normalize(s).length, s.length);
    assert.deepEqual(sans("Ｑh5, Qхh7, qh5 and bg3 or bxc4."), ["Qh5", "Qxh7", "Qh5", "Bg3", "bxc4"]);
  });
  it("reads from-square to-square moves, not square ranges", () => {
    assert.deepEqual(sans("Rf1-f7 and e2-e4, f1f7, but the a1-h8 diagonal."), ["Rf1f7", "e2e4", "f1f7"]);
  });
  it("marks text it cannot read as a move", () => {
    const u = (s: string) => extractClaims(s).unreadable.length;
    assert.ok(u("Q​h5 wins.") > 0);
    assert.ok(u("Dh5 gewinnt eine Figur.") > 0);
    assert.ok(u("Q h5 wins.") > 0);
    assert.ok(u("1Qh5 wins.") > 0);
    assert.ok(u("La dame va en h5.") > 0);
    assert.equal(u("Rxf5 wins a piece, then Bh2+ follows."), 0);
  });
  it("reads the side a move is played by", () => {
    assert.equal(extractClaims("Black should play Rxf5 here.").sans[0]?.mover, "b");
    assert.equal(extractClaims("You could have played 19.Rxf5.").sans[0]?.mover, "user");
    assert.equal(extractClaims("Black meets Rxf5 with Bh2+.").sans[0]?.mover, undefined);
  });
});
