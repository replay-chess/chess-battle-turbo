// Board hero image for a blog post (seo-r1): a 1600×900 WebP of one position of a game, drawn from the game score with
// chess.js (never a hand-typed FEN) in the article board colours (app/globals.css `--article-board-*`), the last move
// highlighted, the pieces from public/chess-icons. No text in the image (the page carries the title and the alt text).
//
//   pnpm exec tsx scripts/blog/board-hero.mts --pgn content/positions/sources/byrne-fischer-1956.pgn --ply 33 \
//     --out public/images/blog/game-of-the-century-byrne-vs-fischer-1956.webp
//
// `--ply N` draws the position BEFORE the game's N-th half-move (0-based: ply 33 is 17...Be6, so the board shows the
// position after 17.Kf1 with 17.Kf1 highlighted). `--orientation black` puts Black at the bottom.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { Chess } from "chess.js";
import sharp from "sharp";

const WEB = path.resolve(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: {
    pgn: { type: "string" },
    ply: { type: "string" },
    out: { type: "string" },
    orientation: { type: "string", default: "white" },
  },
});
if (!values.pgn || values.ply === undefined || !values.out) {
  console.error("usage: board-hero.mts --pgn <file> --ply <n> --out <file.webp> [--orientation white|black]");
  process.exit(2);
}

const game = new Chess();
game.loadPgn(readFileSync(path.resolve(WEB, values.pgn), "utf8"));
const moves = game.history({ verbose: true });
const ply = Number(values.ply);
if (!Number.isInteger(ply) || ply < 1 || ply > moves.length) throw new Error(`--ply must be 1..${moves.length}`);
const fen = moves[ply]?.before ?? game.fen();
const last = moves[ply - 1]!;
const board = new Chess(fen).board();
const black = values.orientation === "black";

const W = 1600;
const H = 900;
const SIZE = 760;
const SQ = SIZE / 8;
const X0 = (W - SIZE) / 2;
const Y0 = (H - SIZE) / 2;
const LIGHT = "#e9e2d4";
const DARK = "#8f7865";
const LAST = "rgba(225, 184, 74, 0.42)";

const pieceData = new Map<string, string>();
function piece(color: string, type: string): string {
  const key = `${color}${type}`;
  if (!pieceData.has(key)) {
    const png = readFileSync(path.join(WEB, "public/chess-icons", `${key}.png`));
    pieceData.set(key, `data:image/png;base64,${png.toString("base64")}`);
  }
  return pieceData.get(key)!;
}

const parts: string[] = [];
parts.push(`<rect width="${W}" height="${H}" fill="#f4f0e8"/>`);
parts.push(`<rect x="${X0 - 10}" y="${Y0 - 10}" width="${SIZE + 20}" height="${SIZE + 20}" fill="#d8cfbf"/>`);
for (let r = 0; r < 8; r++) {
  for (let f = 0; f < 8; f++) {
    const row = black ? 7 - r : r;
    const col = black ? 7 - f : f;
    const square = `${"abcdefgh"[f]}${8 - r}`;
    const x = X0 + col * SQ;
    const y = Y0 + row * SQ;
    parts.push(`<rect x="${x}" y="${y}" width="${SQ}" height="${SQ}" fill="${(r + f) % 2 === 0 ? LIGHT : DARK}"/>`);
    if (square === last.from || square === last.to) parts.push(`<rect x="${x}" y="${y}" width="${SQ}" height="${SQ}" fill="${LAST}"/>`);
    const p = board[r]![f];
    if (p) parts.push(`<image href="${piece(p.color, p.type)}" x="${x + SQ * 0.04}" y="${y + SQ * 0.04}" width="${SQ * 0.92}" height="${SQ * 0.92}"/>`);
  }
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
const webp = await sharp(Buffer.from(svg)).webp({ quality: 82 }).toBuffer();
writeFileSync(path.resolve(WEB, values.out), webp);
console.log(`wrote ${values.out}: ${fen} (after ${last.san}), ${webp.length} bytes`);
