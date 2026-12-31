// fix-r6 (run 8 "Rated play": Rematch pressed 3.5 minutes after the end showed "Rematch offered" and reached nobody;
// after a reload "This game has already ended" with no way to play again). A rematch is possible only inside the
// post-game window (REMATCH_WINDOW_MS after the end, while both players are still in the game room: the socket keeps
// the ended session that long). Past it, or once the opponent left, the card offers a NEW friend challenge with the
// same settings and the colours swapped: CHL-1 `POST /api/challenges`, then the share page with the link to send.
// Pure: the card and the already-ended zone read it; rechallenge.test.ts covers it.
import type { ChallengeCreateInput } from "@repo/contracts/http/challenges";
import { INITIAL_FEN, REMATCH_WINDOW_MS } from "@repo/game-core/constants";
import type { GameState } from "@repo/game-core/machine/types";
import { presetOf } from "@repo/game-core/rules/timeClass";

/** True while a rematch may still be offered: inside the window after the end (server clock). */
export function rematchWindowOpen(state: Pick<GameState, "phase" | "result">, serverNow: number): boolean {
  if (state.phase !== "ended") return false;
  const at = state.result?.endedAt;
  if (at === undefined) return false;
  return serverNow - at < REMATCH_WINDOW_MS;
}

/** When the window closes (server clock), or null when it is already closed or never opened. */
export function rematchWindowEndsAt(state: Pick<GameState, "phase" | "result">): number | null {
  const at = state.phase === "ended" ? state.result?.endedAt : undefined;
  return at === undefined ? null : at + REMATCH_WINDOW_MS;
}

export type Rechallenge =
  /** CHL-1 with this body, then the share page. */
  | { kind: "create"; body: ChallengeCreateInput }
  /** A start the challenge API cannot repeat (an unlisted clock, a shared position): the hub's Friend tab, pre-filled. */
  | { kind: "hub"; href: string };

/**
 * The new challenge after a FRIEND / ONLINE game: the same clock, start and rated choice, the viewer on the other
 * colour. Null for spectators, bot / tournament games and aborted games.
 */
export function rechallengeOf(
  state: Pick<GameState, "mode" | "you" | "tc" | "rated" | "startFen" | "position" | "result"> & { ref?: string },
  positionSlug: string | null,
  /**
   * fix-r15: `cancelled` = the New Link of a friend game the stale rule cancelled (the friend never connected): the same
   * game again, the viewer keeping their colour, not a rematch of a game that was never played.
   */
  opts: { cancelled?: boolean } = {},
): Rechallenge | null {
  if (state.mode !== "FRIEND" && state.mode !== "ONLINE") return null;
  if (state.you.role !== "player" || !state.you.color) return null;
  if (state.result?.method === "aborted" && !opts.cancelled) return null;
  const mine = state.you.color === "w" ? "white" : "black";
  const color = opts.cancelled ? mine : state.you.color === "w" ? "black" : "white";
  const tc = state.tc ? presetOf({ initialSeconds: Math.round(state.tc.initialMs / 1000), incrementSeconds: Math.round(state.tc.incrementMs / 1000) }) : null;
  const standard = state.startFen === INITIAL_FEN && !state.position;
  // fix-r7: `rematchOf` lets the server tell this game's opponent about the new link (`challenge:invited`).
  const rematchOf = state.ref && !opts.cancelled ? { rematchOf: state.ref } : {};
  if (tc && standard) return { kind: "create", body: { startFrom: "start", tc, color, rated: state.rated, ...rematchOf } };
  if (tc && positionSlug) return { kind: "create", body: { startFrom: "legend", positionSlug, tc, color, rated: state.rated, ...rematchOf } };
  const q = new URLSearchParams({ tab: "friend" });
  if (tc) q.set("tc", tc);
  q.set("color", color);
  q.set("rated", state.rated ? "1" : "0");
  return { kind: "hub", href: `/play?${q.toString()}` };
}
