// Which coach moves may be drawn on a static board (fix-r8 A7, fix-r9 item 2): shared by the server, which decides
// an answer's arrows as it streams, and the client, which checks a stored answer's arrows against the board it shows
// (answers stored before the server rule, or shown on another position, never draw a move of another position).
import { Chess } from "chess.js";

const MOVE_TOKEN = /(?<![A-Za-z0-9….])(?:(\d+)(\.\.\.|…|\.)\s?)?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?)[+#]?[!?]*(?![a-zA-Z0-9=])/g;

/**
 * Whether the sentence's `san` may be drawn on the board of the asked position (`next`: its own next move's number and
 * colour). Moves written one after another ("19.Qd2 Rxf5 20.Bxf5", "Nxd4 Qxd4") form a line: only its first move is
 * played from the board's position. A numbered move counts only when the number is the board's next move. A move the
 * sentence does not spell out is judged as before (drawn when legal).
 */
export function drawableFromBoard(text: string, san: string, next: { n: number; black: boolean }): boolean {
  const want = san.replace(/[+#!?]+$/, "");
  const tokens = [...text.matchAll(MOVE_TOKEN)].map((m) => ({
    start: m.index!,
    end: m.index! + m[0].length,
    san: m[3]!,
    label: m[1] ? { n: Number(m[1]), black: m[2] !== "." } : null,
  }));
  let found = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.san !== want) continue;
    found = true;
    const prev = tokens[i - 1];
    const inLine = !!prev && /^\s*$/.test(text.slice(prev.end, t.start));
    if (inLine) continue;
    if (t.label && (t.label.n !== next.n || t.label.black !== next.black)) continue;
    return true;
  }
  return !found;
}


/** The board's own next move: its number and colour, from a FEN. */
export function nextMoveOf(fen: string): { n: number; black: boolean } {
  const [, turn = "w", , , , full = "1"] = fen.trim().split(/\s+/);
  return { n: Number(full) || 1, black: turn === "b" };
}

type Arrow = { from: string; to: string; tone: string };
type AnnotationLike<A extends Arrow> = { arrows: A[]; squares: string[]; line: { fen: string } | null };

/**
 * A stored annotation as the board at `fen` may show it: only arrows that are a legal move there AND that a sentence of
 * the answer names as a move playable from this position (drawableFromBoard); the engine line only when it starts
 * here. Null when nothing is left.
 */
export function drawableAnnotation<A extends Arrow, T extends AnnotationLike<A>>(
  annotation: T,
  fen: string,
  sentences: readonly { text: string; checks: readonly { san: string }[] }[],
): T | null {
  let legal: Map<string, string>;
  try {
    legal = new Map(new Chess(fen).moves({ verbose: true }).map((m) => [`${m.from}${m.to}`, m.san] as const));
  } catch {
    return null;
  }
  const next = nextMoveOf(fen);
  const arrows = annotation.arrows.filter((a) => {
    const san = legal.get(`${a.from}${a.to}`);
    if (!san) return false;
    const bare = san.replace(/[+#]+$/, "");
    return sentences.some((s) => s.checks.some((c) => c.san.replace(/[+#]+$/, "") === bare) && drawableFromBoard(s.text, bare, next));
  });
  const line = annotation.line && annotation.line.fen.split(" ").slice(0, 4).join(" ") === fen.split(" ").slice(0, 4).join(" ") ? annotation.line : null;
  if (arrows.length === 0 && annotation.squares.length === 0 && !line) return null;
  return { ...annotation, arrows, line };
}
