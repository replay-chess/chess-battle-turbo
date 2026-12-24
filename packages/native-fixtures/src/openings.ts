// The opening names and the book set, from the same files the server's `openings` table is filled from
// (apps/web/public/openings/*.tsv, CC0).
import { readFileSync } from "node:fs";
import { Chess } from "chess.js";

export type Opening = { eco: string; name: string; pgn: string; sans: string[]; ucis: string[]; fens: string[] };

const epd = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

const all: Opening[] = [];
const byEpd = new Map<string, Opening>();
const book = new Set<string>();

for (const letter of "abcde") {
  const rows = readFileSync(new URL(`../../../apps/web/public/openings/${letter}.tsv`, import.meta.url), "utf8").trim().split("\n").slice(1);
  for (const row of rows) {
    const [eco, name, pgn] = row.split("\t") as [string, string, string];
    const chess = new Chess();
    chess.loadPgn(pgn);
    const moves = chess.history({ verbose: true });
    const opening: Opening = { eco, name, pgn, sans: moves.map((m) => m.san), ucis: moves.map((m) => m.from + m.to + (m.promotion ?? "")), fens: [new Chess().fen(), ...moves.map((m) => m.after)] };
    all.push(opening);
    byEpd.set(epd(chess.fen()), opening);
    for (const fen of opening.fens) book.add(epd(fen));
  }
}

export const OPENINGS: readonly Opening[] = all;

export const isBook = (e: string): boolean => book.has(epd(e));

/** The deepest named opening among the positions of a game. */
export function openingOf(fens: readonly string[]): { eco: string; name: string } | null {
  for (let i = Math.min(fens.length - 1, 36); i >= 1; i--) {
    const hit = byEpd.get(epd(fens[i] as string));
    if (hit) return { eco: hit.eco, name: hit.name };
  }
  return null;
}
