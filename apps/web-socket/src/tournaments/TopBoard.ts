// The arena's top board (phase-12 plan §8.12): among the live games of the arena, the one with the best-ranked player
// (lowest mirror rank; an unknown rank sorts after every known one); ties → the higher combined score, then the earlier
// start. Re-evaluated when a game starts or ends and on every standings delta. Emitted on a change of top game and on
// each move of the top game, at most once per `minIntervalMs` (1 s) per arena, with a trailing emit so the final
// position is always sent. It follows only the current top game's moves (the runtime routes P2's onGameMove of the
// arena's games here; anything but the top game is ignored at once). Metric `ws.tournament.top_board_lag_ms`
// (emit time − the move's apply time).
import type { TopBoardView } from "@repo/contracts/http/tournaments";
import type { Clock, TimerHandle } from "./TournamentScheduler";

export interface LiveArenaGame {
  ref: string;
  whiteRef: string;
  blackRef: string;
  /** Epoch ms the game was paired (or adopted). */
  startedAt: number;
}

export interface TopBoardDeps {
  clock: Clock;
  minIntervalMs: number;
  /** Mirror rank (null = unknown). */
  rankOf(userRef: string): number | null;
  /** Mirror score (0 when unknown). */
  scoreOf(userRef: string): number;
  /** The current view of a live game (null when the session is gone). */
  build(gameRef: string): TopBoardView | null;
  /** `tournament:top_board` to the room. `movedAt` is the apply time of the move it carries (lag metric), or null. */
  emit(view: TopBoardView, movedAt: number | null): void;
}

export class TopBoard {
  private readonly games = new Map<string, LiveArenaGame>();
  private top: string | null = null;
  private lastEmitAt = Number.NEGATIVE_INFINITY;
  private timer: TimerHandle | null = null;
  /** Apply time of the oldest move not yet emitted (lag metric). */
  private pendingMoveAt: number | null = null;

  constructor(private readonly deps: TopBoardDeps) {}

  /** The current top game's ref (null when the arena has no live game). */
  get current(): string | null {
    return this.top;
  }

  /** The view for the watch ack. */
  view(): TopBoardView | null {
    return this.top ? this.deps.build(this.top) : null;
  }

  get liveCount(): number {
    return this.games.size;
  }

  has(ref: string): boolean {
    return this.games.has(ref);
  }

  gameStarted(game: LiveArenaGame): void {
    this.games.set(game.ref, game);
    this.reevaluate();
  }

  gameEnded(ref: string): void {
    if (!this.games.delete(ref)) return;
    if (this.top === ref) this.top = null;
    this.reevaluate();
  }

  standingsChanged(): void {
    this.reevaluate();
  }

  /** A ply of game `ref` was applied. */
  moved(ref: string): void {
    if (ref !== this.top) return;
    this.pendingMoveAt ??= this.deps.clock.now();
    this.request();
  }

  destroy(): void {
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
    this.games.clear();
    this.top = null;
  }

  /** The best game under the plan's rule. */
  choose(): string | null {
    let best: LiveArenaGame | null = null;
    let bestKey: [number, number, number] | null = null;
    for (const g of this.games.values()) {
      const rw = this.deps.rankOf(g.whiteRef);
      const rb = this.deps.rankOf(g.blackRef);
      const rank = Math.min(rw ?? Number.POSITIVE_INFINITY, rb ?? Number.POSITIVE_INFINITY);
      const combined = this.deps.scoreOf(g.whiteRef) + this.deps.scoreOf(g.blackRef);
      const key: [number, number, number] = [rank, -combined, g.startedAt];
      if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])))) {
        best = g;
        bestKey = key;
      }
    }
    return best?.ref ?? null;
  }

  private reevaluate(): void {
    const next = this.choose();
    if (next === this.top) return;
    this.top = next;
    this.pendingMoveAt = null;
    if (next) this.request();
  }

  private request(): void {
    if (this.timer !== null) return; // the trailing emit will carry the latest state
    const now = this.deps.clock.now();
    const wait = this.lastEmitAt + this.deps.minIntervalMs - now;
    if (wait <= 0) {
      this.flush();
      return;
    }
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  private flush(): void {
    if (!this.top) return;
    const view = this.deps.build(this.top);
    if (!view) return;
    this.lastEmitAt = this.deps.clock.now();
    const movedAt = this.pendingMoveAt;
    this.pendingMoveAt = null;
    this.deps.emit(view, movedAt);
  }
}
