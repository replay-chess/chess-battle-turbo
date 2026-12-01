// What the auth aside shows (phase-11 plan S11–S14 "Layout", §8.3 "Aside board"). Pure: the server pages build the
// model from the resolved return target; AuthAside renders it as the desktop aside and as the iPad-portrait card.
import type { ReturnTarget } from "@repo/contracts/http/return-target";
import { DEFAULT_RETURN_BOARD } from "@/lib/navigation/return-to";

export type AuthAsideModel = {
  /** The board, or null (verify on iPad shows no card). */
  board: { fen: string; label: string; orientation: "w" | "b" };
  /** Desktop caption. */
  eyebrow?: string;
  title: string;
  detail?: string;
  /** Sign-up's three points (desktop: under the title, tall screens only). */
  checks?: readonly string[];
  /** iPad portrait card above the form; null → no card. */
  card: { eyebrow?: string; title: string; caption?: string } | null;
};

export const SIGN_UP_CHECKS = [
  "Every Chess.com game analysed",
  "Your recurring mistakes, found and ranked",
  "Daily puzzles built from your mistakes",
] as const;

const D = DEFAULT_RETURN_BOARD;
const defaultBoard = { fen: D.fen, label: D.a11y, orientation: "w" as const };
const defaultCard = { eyebrow: D.eyebrow, title: D.label, caption: D.caption };

/** The target's board when it has one (legend positions, openings), else the default Kasparov–Topalov board. */
function boardOf(target: ReturnTarget | null): AuthAsideModel["board"] | null {
  if (!target?.fen) return null;
  const side = target.orientation === "black" ? "b" : "w";
  const a11y = target.detail ? `${target.label}, ${target.detail}.` : `${target.label}.`;
  return { fen: target.fen, label: a11y, orientation: side };
}

/** iPad card for a target with a board: "Wijk aan Zee 1999 · White to move after 23…Qd6" → eyebrow + caption. */
function cardOf(target: ReturnTarget): AuthAsideModel["card"] {
  const [where, ...rest] = (target.detail ?? "").split(" · ");
  return {
    eyebrow: rest.length ? where?.replace(/ (\d{4})$/, " · $1") : target.kind === "opening" ? "Opening" : undefined,
    title: target.label,
    caption: rest.length ? `${rest.join(" · ")}.` : undefined,
  };
}

/** Sign in (S11): "You'll return to" + the destination when it has a board, else the default board and caption. */
export function signInAside(target: ReturnTarget | null): AuthAsideModel {
  const board = boardOf(target);
  if (board && target) {
    return { board, eyebrow: "You'll return to", title: target.label, detail: target.detail, card: cardOf(target) };
  }
  return { board: defaultBoard, title: D.label, detail: "Wijk aan Zee 1999", card: defaultCard };
}

/** Sign up (S12) and verify (S13): the coaching pitch; verify shows no card on iPad (plan S13). */
export function signUpAside(target: ReturnTarget | null, opts: { card: boolean } = { card: true }): AuthAsideModel {
  const board = boardOf(target);
  return {
    board: board ?? defaultBoard,
    eyebrow: "Chess coaching",
    title: "Analyse your Chess.com games and fix the mistakes you keep making.",
    checks: SIGN_UP_CHECKS,
    card: opts.card ? (board && target ? cardOf(target) : defaultCard) : null,
  };
}

/** Reset password (S14): "Your games are safe" + the default board. */
export function resetAside(): AuthAsideModel {
  return { board: defaultBoard, eyebrow: "Your games are safe", title: D.label, detail: D.detail, card: defaultCard };
}
