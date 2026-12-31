// The Game of the Century article (content/blog/game-of-the-century-byrne-vs-fischer-1956.mdx; seo-r1). Every chess
// fact the article states is checked here against the game score with chess.js, so the prose cannot drift from the
// moves:
//   - the score (content/positions/sources/byrne-fischer-1956.pgn, the curated legend position's source) is legal from
//     move 1, ends 41...Rc2# with Black's win, and equals the design fixture's score (BYRNE_FISCHER_PGN);
//   - every ArticleBoard FEN is a position of the game (or the article's one side line), its last move is the move
//     played into it, and its side to move matches the caption;
//   - every MoveSequencePreview is legal from its FEN and its visible SAN label is the line chess.js writes;
//   - every move the prose cites ("11...Na4", "18.Bxe6 Qb5+ …") is legal where the prose plays it, and the claims
//     about attacks, captures, checks and material hold;
//   - the post's metadata board is the position before 17...Be6 and its positionSlug is that curated position.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { Chess, type Move } from "chess.js";
import { BYRNE_FISCHER_PGN } from "../../../../packages/db/prisma/fixtures/design-legend-positions";
import { PRACTICE_POSITIONS } from "../../scripts/backfill/legend-practice-seed";

const WEB = path.resolve(import.meta.dirname, "../..");
const SLUG = "game-of-the-century-byrne-vs-fischer-1956";
const SOURCE = readFileSync(path.join(WEB, `content/blog/${SLUG}.mdx`), "utf8");
const PGN = readFileSync(path.join(WEB, "content/positions/sources/byrne-fischer-1956.pgn"), "utf8");

function game(): { chess: Chess; moves: Move[] } {
  const chess = new Chess();
  chess.loadPgn(PGN);
  return { chess, moves: chess.history({ verbose: true }) };
}

/** Placement + side + castling + en passant (the clocks of a side line's FEN may differ). */
const epd = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

/** The SAN line with move numbers ("18...Bxc4+ 19.Kg1 …"), as the article writes it, from a FEN and UCI moves. */
function sanLine(fen: string, uci: readonly string[]): string {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const u of uci) {
    const n = Number(c.fen().split(" ")[5]);
    const white = c.turn() === "w";
    const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    out.push(white ? `${n}.${m.san}` : out.length === 0 ? `${n}...${m.san}` : m.san);
  }
  return out.join(" ");
}

/** Plays a numbered SAN line ("12.Nxa4 Nxe4") from a FEN; throws on an illegal move. */
function play(fen: string, line: string): Chess {
  const c = new Chess(fen);
  for (const tok of line.split(/\s+/)) {
    const san = tok.replace(/^\d+\.(\.\.)?/, "");
    if (san) c.move(san);
  }
  return c;
}

/** The black or white piece capturable by `side`'s pieces on `from` (target squares of its legal captures). */
function captureTargets(fen: string, from: string, side: "w" | "b"): string[] {
  const parts = fen.split(" ");
  parts[1] = side;
  parts[3] = "-";
  return new Chess(parts.join(" ")).moves({ square: from as never, verbose: true }).filter((m) => m.captured).map((m) => m.to);
}

function material(fen: string): { w: Record<string, number>; b: Record<string, number> } {
  const out = { w: {} as Record<string, number>, b: {} as Record<string, number> };
  for (const ch of fen.split(" ")[0]!) {
    if (!/[pnbrqk]/i.test(ch)) continue;
    const side = ch === ch.toUpperCase() ? "w" : "b";
    out[side][ch.toLowerCase()] = (out[side][ch.toLowerCase()] ?? 0) + 1;
  }
  return out;
}

describe("Game of the Century article: the game score", () => {
  it("is legal from move 1 and ends 41...Rc2#, Black wins (0-1)", () => {
    const { chess, moves } = game();
    assert.equal(moves.length, 82, "41 moves each");
    assert.equal(chess.isCheckmate(), true);
    assert.equal(chess.turn(), "w", "White is mated");
    assert.equal(moves.at(-1)!.san, "Rc2#");
    assert.match(PGN, /\[Result "0-1"\]/);
    assert.match(PGN, /\[Date "1956\.10\.17"\]/);
    assert.match(PGN, /\[Event "Rosenwald Memorial"\]/);
    assert.match(PGN, /\[Site "New York, NY USA"\]/);
    assert.match(PGN, /\[White "Donald Byrne"\]/);
    assert.match(PGN, /\[Black "Bobby Fischer"\]/);
  });

  it("equals the design fixture's score move for move", () => {
    const fixture = new Chess();
    fixture.loadPgn(BYRNE_FISCHER_PGN);
    assert.deepEqual(fixture.history(), game().chess.history());
  });

  it("the article's cited game moves are the game's moves, in order", () => {
    const { moves } = game();
    const sans = moves.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}.${m.san}` : `${(i - 1) / 2 + 1}...${m.san}`));
    // Every "N.Move" / "N...Move" token of the prose outside the side lines must be the game's move with that number.
    const prose = SOURCE.split("};").slice(1).join("};").replace(/<MoveSequencePreview[\s\S]*?<\/MoveSequencePreview>/g, "");
    const sideLine = /18\.Bxe6|18\.\.\.Qb5\+|19\.Kg1 Ne2\+ 20\.Kf1 Ng3\+|21\.Kg1 Qf1\+|22\.Rxf1|22\.\.\.Ne2#|12\.Nxa4|12\.\.\.Nxe4/;
    const cited = [...prose.matchAll(/\b(\d{1,2})\.(\.\.)?([KQRBNO][^\s,.;:)]*|[a-h][^\s,.;:)]*)/g)];
    assert.ok(cited.length > 20, `cited moves found (${cited.length})`);
    for (const m of cited) {
      const token = `${m[1]}.${m[2] ?? ""}${m[3]}`;
      const around = prose.slice(Math.max(0, m.index! - 30), m.index! + 40);
      if (sideLine.test(around) && /Bxe6|Qb5|Ng3|Qf1|Rxf1|Ne2#|Nxa4|12\.\.\.Nxe4/.test(token)) continue;
      assert.ok(sans.includes(token), `"${token}" is a move of the game (near "${around.replace(/\s+/g, " ")}")`);
    }
  });
});

describe("Game of the Century article: boards and move previews", () => {
  it("every ArticleBoard is a position of the game, after its last move, with the caption's side to move", () => {
    const { moves } = game();
    const boards = [...SOURCE.matchAll(/<ArticleBoard\s+fen="([^"]+)"\s+lastMove=\{\["([a-h][1-8])", "([a-h][1-8])"\]\}\s+label="([^"]+)"\s+caption="([^"]+)"/g)];
    assert.equal(boards.length, 4);
    for (const [, fen, from, to, label, caption] of boards) {
      const at = moves.findIndex((m) => m.after === fen);
      assert.ok(at >= 0, `${fen} is a position of the game`);
      assert.equal(`${moves[at]!.from}${moves[at]!.to}`, `${from}${to}`, `${fen}: the last move`);
      const toMove = fen!.split(" ")[1] === "w" ? "White" : "Black";
      const mated = new Chess(fen!).isCheckmate();
      assert.ok(mated ? /checkmated/.test(label!) : label!.includes(`${toMove} to move`), `${label}`);
      if (!mated) assert.ok(caption!.includes(`${toMove} to move`), caption);
    }
  });

  it("every MoveSequencePreview is legal from its FEN and its label is the line chess.js writes", () => {
    const previews = [...SOURCE.matchAll(/<MoveSequencePreview fen=\{"([^"]+)"\} moves=\{\[([^\]]*)\]\}>([^<]+)<\/MoveSequencePreview>/g)];
    assert.equal(previews.length, 3);
    const { moves } = game();
    for (const [, fen, list, label] of previews) {
      const uci = JSON.parse(`[${list}]`) as string[];
      assert.equal(sanLine(fen!, uci), label!.trim());
      // Each preview starts from a position of the game (or the start) and replays the game's own moves.
      const start = fen === new Chess().fen() ? -1 : moves.findIndex((m) => m.after === fen);
      assert.ok(start >= -1 && (start >= 0 || fen === new Chess().fen()), `${fen} is a position of the game`);
      uci.forEach((u, i) => assert.equal(`${moves[start + 1 + i]!.from}${moves[start + 1 + i]!.to}${moves[start + 1 + i]!.promotion ?? ""}`, u));
    }
  });

  it("the search phrase is in the title, the slug, the description; the <title> and description fit the result snippet", () => {
    const title = /^\s*title: "([^"]+)"/m.exec(SOURCE)![1]!;
    const seoTitle = /^\s*seoTitle: "([^"]+)"/m.exec(SOURCE)![1]!;
    const description = /^\s*description: "([^"]+)"/m.exec(SOURCE)![1]!;
    for (const s of [title, seoTitle, description]) assert.match(s, /Game of the Century/);
    assert.match(SLUG, /^game-of-the-century-/);
    assert.ok(`${seoTitle} | ReplayChess`.length <= 60, seoTitle);
    assert.ok(description.length >= 120 && description.length <= 160, `${description.length}`);
    assert.match(SOURCE, /authorId: "replay-chess"/);
  });

  it("the post's metadata board is the position before 17...Be6, and its positionSlug is that curated position", () => {
    const { moves } = game();
    const fen = /fen: "([^"]+)"/.exec(SOURCE)![1]!;
    assert.equal(moves[33]!.before, fen);
    assert.equal(moves[33]!.san, "Be6");
    const curated = PRACTICE_POSITIONS.find((p) => p.slug === "byrne-fischer-1956");
    assert.equal(curated?.fen, fen);
    assert.match(SOURCE, /positionSlug: "byrne-fischer-1956"/);
  });
});

describe("Game of the Century article: the claims in the prose", () => {
  const { moves } = game();
  const after = (ply: number) => moves[ply]!.after;

  it("the opening is the Grünfeld position after 1.d4 Nf6 2.c4 g6 3.Nc3 d5 4.Nf3 Bg7 5.Bf4 O-O", () => {
    const grunfeld = play(new Chess().fen(), "1.d4 Nf6 2.c4 g6 3.Nc3 d5 4.Nf3 Bg7 5.Bf4 O-O");
    assert.equal(epd(grunfeld.fen()), epd(after(9)), "after 5...d5");
  });

  it("White's queen moved three times in the first ten moves; by move 11 the king is on e1 and the bishop on f1", () => {
    assert.deepEqual(moves.slice(0, 20).filter((m) => m.color === "w" && m.piece === "q").map((m) => m.san), ["Qb3", "Qxc4", "Qc5"]);
    const before11 = new Chess(after(19));
    assert.equal(before11.get("e1")?.type, "k");
    assert.equal(before11.get("f1")?.type, "b");
    assert.equal(before11.getCastlingRights("b").k, false, "Black has castled");
    assert.equal(before11.get("g8")?.type, "k");
  });

  it("11...Na4: 12.Nxa4 Nxe4 would attack the queen on c5, the bishop on g5 and the pawn on f2", () => {
    assert.equal(moves[21]!.san, "Na4");
    assert.ok(new Chess(after(21)).isAttacked("c3", "b"), "the knight on a4 attacks the knight on c3");
    assert.deepEqual(new Chess(after(21)).attackers("a4", "b"), [], "and nothing defends it");
    assert.ok(new Chess(after(21)).attackers("a4", "w").includes("c3"), "a white knight could take it");
    assert.deepEqual(moves.slice(0, 20).filter((m) => m.captured).map((m) => m.san), ["dxc4", "Qxc4"], "one pair of pawns exchanged");
    const line = play(after(21), "12.Nxa4 Nxe4");
    assert.deepEqual(captureTargets(line.fen(), "e4", "b").sort(), ["c5", "f2", "g5"]);
  });

  it("14.Bxe7 attacks the queen on d8 and the rook on f8; after 14...Qb6 the rook is still attacked", () => {
    assert.deepEqual(captureTargets(after(26), "e7", "w").sort(), ["d8", "f8"]);
    assert.ok(new Chess(after(27)).isAttacked("f8", "w"));
    assert.ok(new Chess(after(28)).moves().includes("Bxf8") === false, "15.Bc4 was played instead");
    assert.ok(new Chess(after(27)).moves().includes("Bxf8"), "15.Bxf8 was legal");
  });

  it("15...Nxc3 hits the rook on d1; 16.Bc5 attacks the queen; 16...Rfe8+ 17.Kf1 ends White's castling", () => {
    assert.ok(new Chess(after(29)).isAttacked("d1", "b"));
    assert.ok(new Chess(after(30)).isAttacked("b6", "w"));
    assert.equal(moves[31]!.san, "Rfe8+");
    assert.equal(after(32).split(" ")[2], "-");
  });

  it("17...Be6 attacks the bishop on c4; the side line 18.Bxe6 Qb5+ 19.Kg1 Ne2+ 20.Kf1 Ng3+ 21.Kg1 Qf1+ 22.Rxf1 Ne2# is mate, with a double check on move 20", () => {
    assert.ok(new Chess(after(33)).isAttacked("c4", "b"));
    const doubleCheck = play(after(33), "18.Bxe6 Qb5+ 19.Kg1 Ne2+ 20.Kf1 Ng3+");
    assert.deepEqual(doubleCheck.attackers("f1", "b").sort(), ["b5", "g3"], "a double check from the queen and the knight");
    const mate = play(after(33), "18.Bxe6 Qb5+ 19.Kg1 Ne2+ 20.Kf1 Ng3+ 21.Kg1 Qf1+ 22.Rxf1 Ne2#");
    assert.ok(mate.isCheckmate());
    // Smothered: every square around g1 holds a white piece.
    for (const sq of ["f1", "h1", "f2", "g2", "h2"] as const) assert.equal(mate.get(sq)?.color, "w", sq);
  });

  it("the windmill: knight checks from e2 on g1, discovered checks from c4 on f1, d4 taken, 23...axb6 takes the bishop", () => {
    assert.deepEqual(moves.slice(34, 46).map((m) => m.san), ["Bxb6", "Bxc4+", "Kg1", "Ne2+", "Kf1", "Nxd4+", "Kg1", "Ne2+", "Kf1", "Nc3+", "Kg1", "axb6"]);
    for (const ply of [39, 43]) {
      // The knight moved away from e2 and the check comes from the bishop on c4 (the knight does not attack f1).
      const fen = after(ply);
      assert.equal(new Chess(fen).get("c4")?.type, "b");
      assert.notEqual(moves[ply]!.to, "e2");
      assert.ok(!captureTargets(fen.replace(" w ", " b "), moves[ply]!.to, "b").includes("f1"));
    }
    assert.equal(moves[45]!.captured, "b", "23...axb6 takes the bishop that took the queen on b6");
    assert.ok(new Chess(after(43)).isAttacked("d1", "b"), "the knight on c3 attacks the rook on d1");
  });

  it("after 25...Nxd1: two rooks, two bishops, a knight and five pawns against a queen, a rook, a knight and four pawns; the h1 rook has not moved", () => {
    assert.equal(moves[47]!.san, "Ra4");
    assert.ok(new Chess(after(47)).isAttacked("b4", "b"), "24...Ra4 attacks the queen");
    const m = material(after(49));
    assert.deepEqual(m.b, { r: 2, b: 2, n: 1, p: 5, k: 1 });
    assert.deepEqual(m.w, { q: 1, r: 1, n: 1, p: 4, k: 1 });
    assert.ok(!moves.slice(0, 50).some((mv) => mv.color === "w" && mv.from === "h1"), "the h1 rook never moved");
    // Fischer's captures since the sacrifice: two bishops, a pawn and a rook.
    assert.deepEqual(moves.slice(33, 50).filter((mv) => mv.color === "b" && mv.captured).map((mv) => mv.captured), ["b", "p", "b", "r"]);
  });

  it("26...Rxa2 and 27...Nxf2 take two pawns; 28.Re1 Rxe1 29.Qd8+ Bf8 30.Nxe1; White's only check after move 25 is 29.Qd8+", () => {
    assert.deepEqual(moves.slice(50, 60).map((m) => m.san), ["h3", "Rxa2", "Kh2", "Nxf2", "Re1", "Rxe1", "Qd8+", "Bf8", "Nxe1", "Bd5"]);
    assert.deepEqual(moves.slice(50).filter((m) => m.color === "w" && m.san.includes("+")).map((m) => m.san), ["Qd8+"]);
    assert.equal(moves[67]!.san, "Kg7");
  });

  it("the mating net: no checking piece from 35...Bc5+ on could be captured; the final position's squares are covered as described", () => {
    const checks = moves.slice(68).filter((m) => m.color === "b");
    for (const m of checks) {
      const reply = new Chess(m.after);
      assert.ok(!reply.moves({ verbose: true }).some((x) => x.to === m.to), `${m.san} could not be captured`);
    }
    const final = new Chess(after(81));
    assert.equal(final.get("c1")?.type, "k");
    assert.ok(final.attackers("c2", "b").includes("b3"), "the rook on c2 is protected by the bishop on b3");
    for (const sq of ["b1", "d1"] as const) assert.ok(final.attackers(sq, "b").includes("c3"), `the knight on c3 covers ${sq}`);
    for (const sq of ["b2", "d2"] as const) assert.ok(final.attackers(sq, "b").includes("c2"), `the rook covers ${sq}`);
    const m = material(after(81));
    assert.deepEqual({ r: m.b.r, b: m.b.b, n: m.b.n }, { r: 1, b: 2, n: 1 });
    assert.deepEqual({ q: m.w.q, n: m.w.n }, { q: 1, n: 1 });
    assert.equal(final.get("b8")?.type, "q");
  });
});
