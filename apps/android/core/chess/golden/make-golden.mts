// Runs the web's own rules and writes what they answer, for the Kotlin tests to repeat (src/test/resources/golden).
//
//   cd apps/android/core/chess && ../../../../apps/web/node_modules/.bin/tsx golden/make-golden.mts
//
// Run it again when one of the web files imported here changes. Do not edit the output.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chooseBotMove, mulberry32, type PvLine } from "../../../../../packages/game-core/src/bot/strength";
import { buildPgn } from "../../../../../packages/game-core/src/pgn";
import { Chess, applyUci, premoveDests, SQUARES, type Square } from "../../../../../packages/game-core/src/rules/chess";
import { detectEnd } from "../../../../../packages/game-core/src/rules/end";
import { explainWith } from "../../../../../packages/game-core/src/rules/explainIllegal";
import { selectionHint } from "../../../../../packages/game-core/src/rules/describe";
import { flagOutcome } from "../../../../../packages/game-core/src/rules/insufficient";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/test/resources/golden");
const write = (name: string, value: unknown) => writeFileSync(path.join(out, name), `${JSON.stringify(value, null, 1)}\n`);
const sha = (lines: string[]) => createHash("sha256").update(lines.join("\n")).digest("hex");

// ── Random games ──

const STARTS = [
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
  "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
  "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
  "8/1P1k4/8/2pP4/8/8/p2K2p1/5N2 w - c6 0 30",
  "4k3/8/8/8/8/8/8/R3K2R b KQ - 90 70",
  "r1b1kb1r/1p1n1p1p/p1n1p1p1/1N1pP1q1/3P4/8/PPPQNPPP/R3KB1R b KQkq - 5 12",
  "3qk3/8/8/2N1N3/8/2N1N3/8/4K3 w - - 0 1",
];

function permissive(san: string, uci: string): string[] {
  return [san, san.replace("x", ""), `${uci.slice(0, 2)}-${uci.slice(2)}`, uci, san.replace(/[+#]/, "!?"), san.toLowerCase(), `${san[0]}${uci}`, `${san[0]}${uci[0]}${uci.slice(2, 4)}`];
}

/** All legal moves in order. `moves({verbose: true})` gives the same and takes a hundred times as long. */
function legalMoves(chess: Chess): { from: Square; to: Square; san: string; uci: string }[] {
  const raw = (chess as unknown as { _moves(): { from: number; to: number; promotion?: string }[] })._moves();
  const name = (cell: number) => SQUARES[(cell + (cell & 7)) >> 1]!;
  const sans = chess.moves();
  return raw.map((m, i) => ({ from: name(m.from), to: name(m.to), san: sans[i]!, uci: `${name(m.from)}${name(m.to)}${m.promotion ?? ""}` }));
}

function playedBySan(fen: string, san: string): string {
  const chess = new Chess(fen);
  try {
    const m = chess.move(san);
    return `${m.from}${m.to}${m.promotion ?? ""}`;
  } catch {
    return "-";
  }
}

const RUNGS = [
  { altPct: 0.55, maxLossCp: 900, randomPct: 0.45 },
  { altPct: 0.6, maxLossCp: 200, randomPct: 0.11 },
  { altPct: 0.3, maxLossCp: 30, randomPct: 0 },
];

function randomGame(seed: number) {
  const rng = mulberry32(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const fen = STARTS[seed % STARTS.length]!;
  const chess = new Chess(fen);
  const moves: string[] = [];
  const answers: string[] = [];
  let end = detectEnd(chess);
  for (let ply = 0; ply < 160 && !end; ply++) {
    const legal = legalMoves(chess);
    answers.push(legal.map((m) => `${m.uci}=${m.san}`).join(" "));
    if (ply % 8 === 0) {
      const tries = Array.from({ length: 12 }, () => [pick(SQUARES), pick(SQUARES)] as [Square, Square]);
      for (const m of legal.slice(0, 3)) tries.push([m.from, m.to]);
      const king = chess.findPiece({ type: "k", color: chess.turn() })[0]!;
      for (const file of ["c", "g"]) tries.push([king, `${file}${king[1]}` as Square]);
      answers.push(tries.map(([a, b]) => `${a}${b}:${explainWith(chess, a, b)?.toast ?? "legal"}`).join("|"));
      for (const side of ["w", "b"] as const) {
        answers.push([...premoveDests(chess.fen(), side)].map(([from, to]) => `${from}:${[...to].sort().join("")}`).join(" "));
        const flag = flagOutcome(chess.fen(), side);
        answers.push(`${flag.method} ${flag.winner}`);
      }
      answers.push(selectionHint(chess, king) ?? "none");
      const m = pick(legal);
      answers.push(permissive(m.san, m.uci).map((text) => `${text}>${playedBySan(chess.fen(), text)}`).join(" "));
      const lines: PvLine[] = [0, 15, 90, 400].map((loss) => ({ uci: pick(legal).uci, cp: 35 - loss }));
      answers.push(RUNGS.map((weaken) => chooseBotMove({ ref: `golden-${seed}`, ply, fen: chess.fen(), lines, row: { elo: 0, limitStrength: false, uciElo: null, skill: null, nodes: 1, multiPv: 4, weaken } })).join(" "));
      answers.push(lines.map((l) => l.uci).join(" "));
    }
    const { uci } = pick(legal);
    applyUci(chess, uci);
    moves.push(uci);
    end = detectEnd(chess);
    answers.push(`${chess.fen()} ${chess.fen({ forceEnpassantSquare: true }).split(" ")[3]} ${chess.inCheck()} ${end ? `${end.method} ${end.winner}` : "none"}`);
  }
  const pgn = buildPgn({
    ref: `golden-${seed}`,
    mode: seed % 2 ? "BOT" : "TOURNAMENT",
    date: Date.UTC(2026, 0, 1) + seed * 86_400_000,
    white: "W",
    black: 'B "x"',
    startFen: fen,
    moves,
    clocksMs: seed % 3 ? moves.map((_, i) => 5_000_000 - i * 7_919) : [],
    result: end,
    tc: seed % 5 ? { initialMs: 5_000_000, incrementMs: 2_000 } : null,
  });
  return { seed, fen, moves: moves.join(" "), end: end?.method ?? null, answers: sha(answers), pgn: sha([pgn]) };
}

write("random-games.json", Array.from({ length: 96 }, (_, seed) => randomGame(seed)));
