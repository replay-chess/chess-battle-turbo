// Colour balance for the pairing (phase-09 plan 8.4): per member, the colours of their last 10 rated games, in memory
// (fed when a rated queue game is created; lost on restart, which is acceptable). `balance` = whites − blacks.
import { colorBalance } from "@repo/game-core/matchmaking/colors";
import type { ColorHistory as ColorHistoryPort } from "@repo/game-core/matchmaking/types";

export const COLOR_HISTORY_GAMES = 10;

export class ColorHistory implements ColorHistoryPort {
  private readonly recent = new Map<string, ("w" | "b")[]>();

  record(userRef: string, side: "w" | "b"): void {
    const list = this.recent.get(userRef) ?? [];
    list.push(side);
    if (list.length > COLOR_HISTORY_GAMES) list.splice(0, list.length - COLOR_HISTORY_GAMES);
    this.recent.set(userRef, list);
  }

  balance(userRef: string): number {
    return colorBalance(this.recent.get(userRef) ?? [], COLOR_HISTORY_GAMES);
  }
}
