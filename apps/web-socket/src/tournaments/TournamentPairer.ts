// Arena pairing (phase-12 plan §8.2, D12-1, D12-11): one in-memory pool per arena. An entry is built with NO HTTP call:
// the rating is the newest token's `r[pool]` (the rating cache; 1500 without one), membership is the token's `ent`,
// the colour counts and the last opponent come from the standings mirror, the block set from P10's queue store (the
// matchmaker's 60 s cache). A pairing costs one INT-10 call per batch of ≤ TOURNAMENT_PAIR_BATCH pairs.
//
// Tick (`pairTickMs`, and at once after a new search), skipped below 2 free entries:
//   window(waitSec) = min(800, 100 + 25 × floor(waitSec / 3))      rating points
//   entries by `since` (longest wait first); for each unpaired p, the candidates q within the window of the longer
//   wait, not blocked either way, not p's or q's last opponent (unless both waited ≥ 15 s and no other candidate
//   exists); the nearest rating wins, ties → the longest wait. Colour: the larger (whiteCount − blackCount) gets Black;
//   equal → random.
// After INT-10, per pair: ok → the runtime opens the session and tells both players; `in_game` / `not_participant` /
// `not_member` → the player the runtime names leaves (`search_ended: removed`), the other returns with the original
// `since`; `ended` → the pool clears. A transport failure keeps the batch locked and retries it with the SAME
// `clientPairId`s (INT-10 returns the game an earlier attempt committed) at 1, 2, 4 … 60 s, inside INT-10's 120 s
// idempotency window; after that, the entries return to the pool.
// Entries leave on cancel, on pairing, at `endsAt`, on cancellation, when another search takes over (D12-16), on a
// maintenance notice, or `poolGraceMs` after their last socket disconnected.
import { randomBytes } from "node:crypto";
import { tournamentSpan } from "./spans";
import {
  PAIRING_RETRY_WINDOW_MS,
  type LiveGameRecordWire,
  type PairingRefusal,
  type PairingResult,
  type PairingsBody,
} from "@repo/contracts/internal/tournaments";
import type { SearchEndedReason } from "@repo/contracts/socket/tournament";
import type { TournamentTiming } from "../config/timing";
import type { Logger, Metrics } from "../ports";
import type { Clock, TimerHandle } from "./TournamentScheduler";

/** Waits from which two last opponents may meet again in a stalled (tiny) arena. */
export const REMATCH_STALL_SEC = 15;
export const WINDOW_BASE = 100;
export const WINDOW_STEP = 25;
export const WINDOW_STEP_SEC = 3;
export const WINDOW_MAX = 800;

/** The rating window after `waitSec` seconds of waiting (plan §8.2). */
export function ratingWindow(waitSec: number): number {
  return Math.min(WINDOW_MAX, WINDOW_BASE + WINDOW_STEP * Math.floor(Math.max(0, waitSec) / WINDOW_STEP_SEC));
}

export interface PoolEntry {
  userRef: string;
  /** Epoch ms the search began (kept across tabs, reconnects and failed pairings). */
  since: number;
  /** When the current find_match was accepted (the find → paired SLO). */
  enteredAt: number;
  rating: number;
  whiteCount: number;
  blackCount: number;
  lastOpponentRef: string | null;
  blocked: ReadonlySet<string>;
  /** False once the member's last socket left (kept for `poolGraceMs`). */
  connected: boolean;
  disconnectedAt: number | null;
  /** In an INT-10 call (not pairable, cannot leave until it settles). */
  pairing: boolean;
  /** Cancelled during an INT-10 call: removed when it settles without a game. */
  leaveRequested: boolean;
}

export type NewEntry = Omit<PoolEntry, "since" | "enteredAt" | "connected" | "disconnectedAt" | "pairing" | "leaveRequested"> & {
  since?: number;
};

export interface PlannedPair {
  white: PoolEntry;
  black: PoolEntry;
  clientPairId: string;
}

export interface PairerDeps {
  slug: string;
  clock: Clock;
  timing: Pick<TournamentTiming, "pairTickMs" | "pairBatch" | "poolGraceMs" | "retryBaseMs" | "retryMaxMs">;
  /** Epoch ms pairing stops (null before the start). */
  endsAt(): number | null;
  /** Non-null while searches must end (a P11 `online` maintenance notice). */
  paused(): SearchEndedReason | null;
  /** INT-10 for one batch (one result per pair, in order). Throws on a transport failure. */
  pairings(pairs: PairingsBody["pairs"]): Promise<PairingResult[]>;
  /** Which of the two a refusal removes (the runtime checks live games, `ent` and the mirror); default both. */
  culprits(code: Exclude<PairingRefusal, "ended">, white: PoolEntry, black: PoolEntry): string[];
  onPaired(pair: PlannedPair, game: LiveGameRecordWire): void;
  /** `tournament:search_ended` to the member's user room. */
  onEnded(entry: PoolEntry, reason: SearchEndedReason): void;
  random(): number;
  newPairId?(): string;
  metrics: Metrics;
  log: Logger;
}


export class TournamentPairer {
  private readonly pool = new Map<string, PoolEntry>();
  private timer: TimerHandle | null = null;
  private immediate: TimerHandle | null = null;
  private ticking = false;
  /** The pass in progress (its INT-10 batches included), for idle(). */
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: PairerDeps) {}

  get size(): number {
    return this.pool.size;
  }

  entry(userRef: string): PoolEntry | null {
    return this.pool.get(userRef) ?? null;
  }

  entries(): PoolEntry[] {
    return [...this.pool.values()];
  }

  /**
   * A search (`tournament:find_match`): a new entry, or the existing one with its original `since` (a second tab, a
   * reconnect, a refresh within the grace). Returns the entry's `since`.
   */
  enter(e: NewEntry): number {
    const now = this.deps.clock.now();
    const existing = this.pool.get(e.userRef);
    if (existing) {
      existing.connected = true;
      existing.disconnectedAt = null;
      existing.leaveRequested = false;
      if (!existing.pairing) {
        existing.rating = e.rating;
        existing.whiteCount = e.whiteCount;
        existing.blackCount = e.blackCount;
        existing.lastOpponentRef = e.lastOpponentRef;
        existing.blocked = e.blocked;
      }
      this.schedule(true);
      return existing.since;
    }
    const since = e.since !== undefined && e.since <= now ? e.since : now;
    this.pool.set(e.userRef, {
      ...e,
      since,
      enteredAt: now,
      connected: true,
      disconnectedAt: null,
      pairing: false,
      leaveRequested: false,
    });
    this.deps.metrics.sample("ws.tournament.pool_size", this.pool.size, { slug: this.deps.slug });
    this.schedule(true);
    return since;
  }

  /** Cancel, a newer search elsewhere, a removal: the entry leaves (a pairing one leaves when its call settles). */
  leave(userRef: string): PoolEntry | null {
    const e = this.pool.get(userRef);
    if (!e) return null;
    if (e.pairing) {
      e.leaveRequested = true;
      return e;
    }
    this.pool.delete(userRef);
    this.idleCheck();
    return e;
  }

  /** The member's last socket left: the entry stays `poolGraceMs`. */
  disconnected(userRef: string): void {
    const e = this.pool.get(userRef);
    if (!e) return;
    e.connected = false;
    e.disconnectedAt = this.deps.clock.now();
    this.schedule(false);
  }

  /** The member is back within the grace. */
  reconnected(userRef: string): void {
    const e = this.pool.get(userRef);
    if (!e) return;
    e.connected = true;
    e.disconnectedAt = null;
  }

  /** Ends every search (arena closed, cancelled, maintenance): `search_ended` to each. */
  clear(reason: SearchEndedReason): PoolEntry[] {
    const all = [...this.pool.values()];
    this.pool.clear();
    for (const e of all) this.deps.onEnded(e, reason);
    this.idleCheck();
    return all;
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.pool.clear();
  }

  /** One pairing pass (exported for the tests; the timers call it). */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    const run = this.runTick();
    this.running = run.then(
      () => undefined,
      () => undefined,
    );
    try {
      await run;
    } finally {
      this.ticking = false;
      this.running = null;
      if (!this.stopped) this.schedule(false);
    }
  }

  /**
   * Resolves once no pairing pass is in progress (at once when none is). A pass may hold an INT-10 batch the web has
   * already turned into games; its `onPaired` calls have run when this resolves (verify-1 correctness 1: the arena's
   * finalize (a) at `endsAt` waits for it, so a game created before `endsAt` is tracked and scored).
   */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  /** The pairs this pool would form now (pure over the pool; the tick sends them). */
  plan(now: number): PlannedPair[] {
    const free = [...this.pool.values()]
      .filter((e) => !e.pairing && !e.leaveRequested && e.connected)
      .sort((a, b) => a.since - b.since || (a.userRef < b.userRef ? -1 : 1));
    if (free.length < 2) return [];
    const wait = (e: PoolEntry) => Math.floor((now - e.since) / 1000);
    const used = new Set<string>();
    const pairs: PlannedPair[] = [];
    for (const p of free) {
      if (used.has(p.userRef)) continue;
      let best: PoolEntry | null = null;
      let rematch: PoolEntry | null = null;
      const better = (cur: PoolEntry | null, q: PoolEntry) => {
        if (!cur) return true;
        const dq = Math.abs(p.rating - q.rating);
        const dc = Math.abs(p.rating - cur.rating);
        return dq < dc || (dq === dc && q.since < cur.since);
      };
      for (const q of free) {
        if (q === p || used.has(q.userRef)) continue;
        if (Math.abs(p.rating - q.rating) > ratingWindow(Math.max(wait(p), wait(q)))) continue;
        if (p.blocked.has(q.userRef) || q.blocked.has(p.userRef)) continue;
        const isRematch = p.lastOpponentRef === q.userRef || q.lastOpponentRef === p.userRef;
        if (isRematch) {
          if (wait(p) >= REMATCH_STALL_SEC && wait(q) >= REMATCH_STALL_SEC && better(rematch, q)) rematch = q;
        } else if (better(best, q)) {
          best = q;
        }
      }
      const q = best ?? rematch;
      if (!q) continue;
      used.add(p.userRef);
      used.add(q.userRef);
      const dp = p.whiteCount - p.blackCount;
      const dq = q.whiteCount - q.blackCount;
      const pBlack = dp > dq ? true : dp < dq ? false : this.deps.random() < 0.5;
      const [white, black] = pBlack ? [q, p] : [p, q];
      pairs.push({ white, black, clientPairId: this.newPairId() });
    }
    return pairs;
  }

  // ── internals ────────────────────────────────────────────────────────────────────────────────────────────────────
  private newPairId(): string {
    return this.deps.newPairId?.() ?? randomBytes(12).toString("base64url");
  }

  private async runTick(): Promise<void> {
    const now = this.deps.clock.now();
    const endsAt = this.deps.endsAt();
    if (endsAt !== null && now >= endsAt) {
      this.clear("ended");
      return;
    }
    const pause = this.deps.paused();
    if (pause) {
      this.clear(pause);
      return;
    }
    // The grace of members whose last socket left.
    for (const e of [...this.pool.values()]) {
      if (!e.connected && !e.pairing && e.disconnectedAt !== null && now - e.disconnectedAt >= this.deps.timing.poolGraceMs) {
        this.pool.delete(e.userRef);
      }
    }
    const t0 = performance.now();
    const pairs = this.plan(now);
    this.deps.metrics.sample("ws.tournament.pair_tick_ms", performance.now() - t0, { slug: this.deps.slug });
    if (pairs.length === 0) return;
    for (const p of pairs) {
      p.white.pairing = true;
      p.black.pairing = true;
    }
    const batch = Math.max(1, this.deps.timing.pairBatch);
    for (let i = 0; i < pairs.length; i += batch) {
      await this.send(pairs.slice(i, i + batch), now);
      if (this.stopped) return;
    }
  }

  /** One INT-10 call for `pairs` (retried with the same ids on a transport failure). */
  private async send(pairs: PlannedPair[], firstAt: number, attempt = 0): Promise<void> {
    let results: PairingResult[];
    try {
      results = await tournamentSpan("tournament.pair_batch", { slug: this.deps.slug, pairs: pairs.length, attempt }, () =>
        this.deps.pairings(pairs.map((p) => ({ whiteRef: p.white.userRef, blackRef: p.black.userRef, clientPairId: p.clientPairId }))),
      );
    } catch (error) {
      const transient = (error as { transient?: boolean }).transient !== false;
      const elapsed = this.deps.clock.now() - firstAt;
      const delay = Math.min(this.deps.timing.retryMaxMs, this.deps.timing.retryBaseMs * 2 ** attempt);
      const endsAt = this.deps.endsAt();
      const inWindow = elapsed + delay < PAIRING_RETRY_WINDOW_MS && (endsAt === null || this.deps.clock.now() + delay < endsAt);
      this.deps.metrics.count("ws.tournament.pairings", { result: "transport" }, pairs.length);
      if (transient && inWindow && !this.stopped) {
        this.deps.log.warn("INT-10 failed; retrying with the same clientPairIds", { slug: this.deps.slug, attempt: attempt + 1 });
        await new Promise<void>((resolve) => this.deps.clock.setTimeout(resolve, delay));
        if (this.stopped) return;
        return this.send(pairs, firstAt, attempt + 1);
      }
      this.deps.log.error("INT-10 failed; the players return to the pool", { slug: this.deps.slug }, error);
      for (const p of pairs) for (const e of [p.white, p.black]) this.release(e);
      return;
    }
    const byId = new Map(results.map((r) => [r.clientPairId, r]));
    for (const p of pairs) {
      const r = byId.get(p.clientPairId);
      if (!r) {
        this.deps.log.error("INT-10 answered without a result for a pair", { slug: this.deps.slug });
        this.release(p.white);
        this.release(p.black);
        continue;
      }
      if (r.ok) {
        this.deps.metrics.count("ws.tournament.pairings", { result: "ok" });
        this.pool.delete(p.white.userRef);
        this.pool.delete(p.black.userRef);
        p.white.pairing = false;
        p.black.pairing = false;
        try {
          this.deps.onPaired(p, r.game);
        } catch (error) {
          this.deps.log.error("onPaired failed", { slug: this.deps.slug }, error);
        }
        continue;
      }
      this.deps.metrics.count("ws.tournament.pairings", { result: r.code });
      if (r.code === "ended") {
        p.white.pairing = false;
        p.black.pairing = false;
        this.clear("ended");
        return;
      }
      const removed = new Set(this.deps.culprits(r.code, p.white, p.black));
      if (removed.size === 0) {
        removed.add(p.white.userRef);
        removed.add(p.black.userRef);
      }
      for (const e of [p.white, p.black]) {
        if (removed.has(e.userRef)) {
          e.pairing = false;
          if (this.pool.get(e.userRef) === e) this.pool.delete(e.userRef);
          this.deps.onEnded(e, "removed");
        } else {
          this.release(e);
        }
      }
    }
    this.idleCheck();
  }

  /** Back to the pool with the original `since` (or out, when cancelled meanwhile). */
  private release(e: PoolEntry): void {
    e.pairing = false;
    if (e.leaveRequested && this.pool.get(e.userRef) === e) this.pool.delete(e.userRef);
  }

  private schedule(now: boolean): void {
    if (this.stopped) return;
    if (now) {
      if (this.immediate === null) {
        this.immediate = this.deps.clock.setTimeout(() => {
          this.immediate = null;
          void this.tick();
        }, 0);
      }
      return;
    }
    if (this.pool.size === 0) return this.clearTimers();
    if (this.timer === null) {
      this.timer = this.deps.clock.setTimeout(() => {
        this.timer = null;
        void this.tick();
      }, this.deps.timing.pairTickMs);
    }
  }

  private idleCheck(): void {
    if (this.pool.size === 0) this.clearTimers();
  }

  private clearTimers(): void {
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
    if (this.immediate !== null) this.deps.clock.clearTimeout(this.immediate);
    this.timer = null;
    this.immediate = null;
  }
}

