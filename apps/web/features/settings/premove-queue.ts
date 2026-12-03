// "Premoves: Up to 3" (phase-10 plan §4.6, §7.2 `board.premove = "three"`). The game reducer holds ONE premove
// (P2: game-core fires it in the same task as the opponent's move). This module keeps up to two more in the game
// screen and hands the next one to the reducer each time the opponent is to move again, if it is still pseudo-legal
// there (else the queue is dropped, like a premove the reducer refuses). Pure: the screen wires it
// (features/game/screen/GameBoardArea.tsx).

export type QueuedMove = {
  from: string;
  to: string;
  uci: string;
  promotion?: "q" | "r" | "b" | "n";
};

/** How many premoves a setting allows in total (the reducer's one included). */
export function premoveLimit(setting: "off" | "one" | "three" | string): number {
  return setting === "off" ? 0 : setting === "three" ? 3 : 1;
}

/**
 * A new premove from the board: with one already set in the reducer and room left, it joins the queue; otherwise it
 * replaces the reducer's (P2's behaviour). Returns the new queue and whether to send it to the reducer.
 */
export function addPremove(
  queue: readonly QueuedMove[],
  m: QueuedMove,
  reducerHasOne: boolean,
  limit: number,
): { queue: QueuedMove[]; toReducer: boolean } {
  if (reducerHasOne && limit > 1) {
    if (queue.length + 1 >= limit) return { queue: [...queue], toReducer: false };
    return { queue: [...queue, m], toReducer: false };
  }
  return { queue: [], toReducer: true };
}

/** The next queued move when the reducer's slot is free on the opponent's turn: valid → send it; invalid → drop all. */
export function nextQueued(queue: readonly QueuedMove[], isValid: (m: QueuedMove) => boolean): { send: QueuedMove | null; queue: QueuedMove[] } {
  const [head, ...rest] = queue;
  if (!head) return { send: null, queue: [] };
  return isValid(head) ? { send: head, queue: rest } : { send: null, queue: [] };
}

/**
 * The placement after moving pieces from → to (no legality: premoves are pseudo-legal), so the board offers the
 * targets of a queued premove's piece from where it will stand. Returns a FEN with the same side to move.
 */
export function virtualFen(fen: string, moves: readonly { from: string; to: string }[]): string {
  const [placement = "", ...rest] = fen.split(" ");
  const grid: (string | null)[][] = placement.split("/").map((row) => {
    const out: (string | null)[] = [];
    for (const ch of row) {
      if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) out.push(null);
      else out.push(ch);
    }
    return out;
  });
  const at = (sq: string): [number, number] => [8 - Number(sq[1]), sq.charCodeAt(0) - 97];
  for (const m of moves) {
    const [fr, fc] = at(m.from);
    const [tr, tc] = at(m.to);
    const piece = grid[fr]?.[fc] ?? null;
    if (!piece || !grid[tr]) continue;
    grid[fr]![fc] = null;
    grid[tr]![tc] = piece;
  }
  const rows = grid.map((row) => {
    let s = "";
    let n = 0;
    for (const c of row) {
      if (c === null) n++;
      else {
        if (n) s += String(n);
        n = 0;
        s += c;
      }
    }
    return n ? s + String(n) : s;
  });
  return [rows.join("/"), ...rest].join(" ");
}
