// The queue's abort limit (phase-09 plan 8.2.1 ABORT_LIMIT, inv-play-a §4.5): 3 aborts or no-shows of queue games
// within 10 minutes → `queue:join` is refused for 5 minutes (`rate_limited` + `retryAfterMs`). Memory only.
import type { QueueConfig } from "@repo/game-core/matchmaking/config";

export class AbortLimiter {
  private readonly events = new Map<string, number[]>();
  private readonly until = new Map<string, number>();

  constructor(private readonly limit: QueueConfig["ABORT_LIMIT"]) {}

  /** One abort or no-show by `userRef` at `at`. */
  record(userRef: string, at: number): void {
    const list = (this.events.get(userRef) ?? []).filter((t) => at - t < this.limit.windowMs);
    list.push(at);
    this.events.set(userRef, list);
    if (list.length >= this.limit.count) {
      this.until.set(userRef, at + this.limit.cooldownMs);
      this.events.delete(userRef);
    }
  }

  /** Null when the member may queue; else the ms until the cooldown ends. */
  retryAfterMs(userRef: string, now: number): number | null {
    const until = this.until.get(userRef);
    if (until === undefined) return null;
    if (now >= until) {
      this.until.delete(userRef);
      return null;
    }
    return until - now;
  }

  /** Drops expired state (memory only). */
  prune(now: number): void {
    for (const [ref, until] of this.until) if (now >= until) this.until.delete(ref);
    for (const [ref, list] of this.events) {
      const live = list.filter((t) => now - t < this.limit.windowMs);
      if (live.length === 0) this.events.delete(ref);
      else this.events.set(ref, live);
    }
  }
}
