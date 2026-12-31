// Small descriptive rules (plan 8.19, 4.8): the selection hint, header lines and material names.

import type { Chess, Square } from "chess.js";
import type { GameMode, Side } from "../machine/types";
import { parsePlacement } from "./chess";
import { timeLabel, tcLabel, type TimeControlSeconds } from "./timeClass";

/** "King selected · castling long is legal" (or "short" / "both ways") when the selected king can castle now. */
export function selectionHint(chess: Chess, square: Square): string | null {
  const piece = chess.get(square);
  if (!piece || piece.type !== "k" || piece.color !== chess.turn()) return null;
  const moves = chess.moves({ verbose: true, square });
  const short = moves.some((m) => m.isKingsideCastle());
  const long = moves.some((m) => m.isQueensideCastle());
  if (short && long) return "King selected · castling both ways is legal";
  if (long) return "King selected · castling long is legal";
  if (short) return "King selected · castling short is legal";
  return null;
}

export type HeaderSource =
  | { kind: "initial" }
  | { kind: "legend"; eco?: string | null; opening?: string | null; white: string; black: string; year?: number | null }
  | { kind: "opening"; eco?: string | null; name: string }
  | { kind: "position"; title: string }
  | { kind: "endgame"; moveNo: number };

/** Left header (plan 8.19). Computed once at creation and stored in `meta.header`. */
export function headerLeft(src: HeaderSource): string {
  switch (src.kind) {
    case "initial":
      return "";
    case "legend": {
      const parts = [src.eco, src.opening].filter((x): x is string => !!x);
      const who = `${src.white} vs ${src.black}${src.year ? ` ${src.year}` : ""}`;
      return [...parts, who].join(" · ");
    }
    case "opening":
      return [src.eco, src.name].filter((x): x is string => !!x).join(" · ");
    case "position":
      return src.title;
    case "endgame":
      return `Endgame · move ${src.moveNo}`;
  }
}

/**
 * Right header (plan 4.8 copy). Bot games are never rated ("· unrated"). P9 (phase-09 plan 7.3, 4.9): a live game
 * created by the P9 flows (queue or challenge; the caller passes `rated`) reads "Blitz 5+3 · rated" or "· casual".
 * A rematch of such a game reads "Rematch · Blitz 5+3 · rated". Without `rated` (games created before P9, or with
 * `play-hub-v3` off) the P2 copy is unchanged: "Blitz 5+3 · unrated", "Friend game · 5+3", "Rematch · Blitz 5+3".
 */
export function headerRight(opts: {
  mode: GameMode;
  tc: TimeControlSeconds | null;
  role: "player" | "spectator";
  rematch?: boolean;
  botElo?: number | null;
  rated?: boolean;
}): string {
  if (opts.mode === "BOT") return `vs Engine ${opts.botElo ?? ""} · unrated`.replace("  ", " ");
  const label = timeLabel(opts.tc);
  if (opts.role === "spectator") return `Watching · ${label}`;
  // A P9 rematch names its stakes too (2026-12-15 staging: "REMATCH · BLITZ 5+3" on a rated rematch).
  if (opts.rematch) return opts.rated !== undefined ? `Rematch · ${label} · ${ratedWord(opts.rated)}` : `Rematch · ${label}`;
  if (opts.rated !== undefined) return `${label} · ${ratedWord(opts.rated)}`;
  if (opts.mode === "FRIEND") return `Friend game · ${tcLabel(opts.tc) || "untimed"}`;
  return `${label} · unrated`;
}

/** "rated" / "casual" (phase-09 plan 7.3): the word the header, the challenge eyebrow and the queue rows use. */
export function ratedWord(rated: boolean): "rated" | "casual" {
  return rated ? "rated" : "casual";
}

const NAMES = { n: "knight", b: "bishop", r: "rook", q: "queen", p: "pawn" } as const;

/** Names the material for `over_insufficient` ("Only kings left", "King and knight vs king", …). */
export function describeMaterial(fen: string): string {
  const sides: Record<Side, string[]> = { w: [], b: [] };
  for (const p of parsePlacement(fen).values()) if (p.type !== "k") sides[p.color].push(NAMES[p.type]);
  const name = (list: string[]) => (list.length ? `king and ${list.sort().join(" and ")}` : "king");
  if (!sides.w.length && !sides.b.length) return "Only kings left";
  // Put the side with material first so the line reads "King and bishop vs king".
  const [a, b] = sides.w.length >= sides.b.length ? [sides.w, sides.b] : [sides.b, sides.w];
  const text = `${name(a)} vs ${name(b)}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Initials for a player chip ("martin_k" → "MK", "knightowl_88" → "KN"; digits are skipped). */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/[\s_.-]+/)
    .filter((w) => /\p{L}/u.test(w));
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  return (words[0] ?? "?").slice(0, 2).toUpperCase();
}
