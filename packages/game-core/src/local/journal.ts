// Bot-game journal (plan 5.3.2): localStorage["rc:bot:<ref>"] after every move, ~1 KB. `rev` is monotonic and
// increments on undo too, so a checkpoint carrying an undo is never shadowed by an older, longer line.

import { BOT_JOURNAL_PREFIX } from "../constants";
import type { EndMethod } from "../machine/types";

export interface CompleteBody {
  rev: number;
  moves: string[];
  clocksMs: number[];
  result: "w" | "b" | "draw" | "aborted";
  method: EndMethod;
  assists: { hints: number; undos: number };
  endedAtClient: number;
  /** fix-r5 F8: both clocks as the game ended (contracts CompleteBody.finalClocksMs); timed games only. */
  finalClocksMs?: { w: number; b: number };
}

export interface BotJournal {
  v: 1;
  rev: number;
  moves: string[];
  clocksMs: number[];
  startedAt: number;
  assists: { hints: number; undos: number };
  updatedAt: number;
  /**
   * The side whose clock runs and its remaining ms at `updatedAt`, valid for the position after `ply` plies (fix-b,
   * staging m17). Written on every change and again when the page hides (reload, tab switch): the time already spent
   * on the current turn is kept, so a reload no longer gives it back (4:51 became 4:55). Optional: older journals
   * resume at the clock of the last move, as before.
   */
  running?: { side: "w" | "b"; ply: number; ms: number };
  /** Set when `complete` failed after its retries; flushed by the pending-completes queue. */
  pendingComplete?: CompleteBody;
  /**
   * fix-r10: the server answered the `complete` (the end is stored there). The journal is kept, not removed, until a
   * page renders the server's ended game: the browser keeps a page alive until the next document arrives, so a reload
   * started before that answer gets a server render from BEFORE the end, and the journal is then the only copy of it.
   */
  completeAcked?: true;
}

export function journalKey(ref: string): string {
  return `${BOT_JOURNAL_PREFIX}${ref}`;
}

export function serializeJournal(j: BotJournal): string {
  return JSON.stringify(j);
}

const isIntArray = (x: unknown): x is number[] => Array.isArray(x) && x.every((n) => Number.isInteger(n));
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** Parses and validates a stored journal; anything malformed reads as null (the server snapshot is used). */
export function parseJournal(raw: string | null | undefined): BotJournal | null {
  if (!raw) return null;
  let x: unknown;
  try {
    x = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!x || typeof x !== "object") return null;
  const j = x as Record<string, unknown>;
  if (j.v !== 1 || !Number.isInteger(j.rev) || (j.rev as number) < 0) return null;
  if (!Array.isArray(j.moves) || !j.moves.every((m) => typeof m === "string" && UCI.test(m))) return null;
  if (!isIntArray(j.clocksMs)) return null;
  if (typeof j.startedAt !== "number" || typeof j.updatedAt !== "number") return null;
  const a = j.assists as Record<string, unknown> | undefined;
  if (!a || !Number.isInteger(a.hints) || !Number.isInteger(a.undos)) return null;
  const out: BotJournal = {
    v: 1,
    rev: j.rev as number,
    moves: j.moves as string[],
    clocksMs: j.clocksMs,
    startedAt: j.startedAt,
    assists: { hints: a.hints as number, undos: a.undos as number },
    updatedAt: j.updatedAt,
  };
  const run = j.running as Record<string, unknown> | undefined;
  if (run && (run.side === "w" || run.side === "b") && Number.isInteger(run.ply) && (run.ply as number) >= 0 && Number.isInteger(run.ms) && (run.ms as number) >= 0)
    out.running = { side: run.side, ply: run.ply as number, ms: run.ms as number };
  if (j.pendingComplete && typeof j.pendingComplete === "object")
    out.pendingComplete = j.pendingComplete as CompleteBody;
  if (j.completeAcked === true) out.completeAcked = true;
  return out;
}

/**
 * Resume order (plan 5.3.2): the journal if its rev is newer than the server snapshot's, else the snapshot. At the SAME
 * rev the journal wins when it carries the running clock: the page's hide sends its line to the server (beacon), so
 * after a reload the snapshot is exactly as new as the journal but only knows the clock as of the last move; taking it
 * gave back the time spent on the current turn plus the increment (2026-12-04 staging, m17 round 2: 14:52 → 15:11).
 * The same holds for a journal that holds the game's END (`pendingComplete`): an end (resign, abort, a draw, a flag) does
 * not bump rev, so a game resigned before any new move reached the server is at the snapshot's rev; taking the
 * snapshot showed the finished game as in progress after a reload, and the end was never sent (fix-r8 A2).
 */
export function chooseResume(journal: BotJournal | null, snapshotRev: number): "journal" | "snapshot" {
  if (!journal) return "snapshot";
  if (journal.rev > snapshotRev) return "journal";
  return journal.rev === snapshotRev && (journal.running || journal.pendingComplete) ? "journal" : "snapshot";
}
