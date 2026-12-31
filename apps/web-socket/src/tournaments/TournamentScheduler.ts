// The arena timers (phase-12 plan §7.8, §8.7, D12-10): one `setTimeout` per pending instant per arena, armed at boot
// from INT-9, on every WS-7 push and on the hourly re-sync (which replaces stale timers). Nothing polls the database or
// the web between those (a 60 s poll would keep Neon awake around the clock, CA AP-08).
//
//   LOBBY   starting_soon  startsAt − 5 min   the participants' toast (fires once per start time, at once when the
//                                             socket boots inside the window)
//           start          startsAt           INT-11a (started / delayed / cancelled / noop; the runtime acts on it)
//   ACTIVE  ending_soon    endsAt − 120 s     the room's banner (once per end time)
//           close          endsAt             pairing stops; finalize (a) when no game of the arena is live
//           finalize       endsAt + maxGameSec  the forced finalize (c); finalize (b) is the runtime's (last game done)
//
// Each fire reports `ws.tournament.timer_drift_ms{kind}` (fire time − planned time; SLO ≤ 1 s late p99, §9.6).
// Timers are unref'd: they never keep a draining process alive. The clock is injected (tests use a fake one).
import type { TournamentTiming } from "../config/timing";
import { tournamentSpan } from "./spans";
import type { Logger, Metrics } from "../ports";

export type TimerHandle = unknown;

/** Time and timers, injectable (TournamentScheduler, TournamentPairer, StandingsMirror and TopBoard share it). */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A clock whose `now` is the server's (app `now()`), with real timers. */
export function clockOf(now: () => number): Clock {
  return { now, setTimeout: REAL_CLOCK.setTimeout, clearTimeout: REAL_CLOCK.clearTimeout };
}

/** setTimeout's ceiling (≈ 24.8 days); a longer wait re-arms on wake. */
const MAX_DELAY_MS = 2_147_483_647;

export type TimerKind = "starting_soon" | "start" | "ending_soon" | "close" | "finalize";

export interface ArenaTimes {
  status: "lobby" | "active";
  /** Epoch ms. */
  startsAt: number;
  /** Epoch ms; null until the arena starts. */
  endsAt: number | null;
  /** DOM `maxGameSec(clock)`: the forced finalize waits this long after `endsAt`. */
  maxGameSec: number;
}

/** A handler may return its work's promise: the fire's span stays open until it settles (other values are ignored). */
export interface SchedulerHandlers {
  startingSoon(slug: string): unknown;
  start(slug: string): unknown;
  endingSoon(slug: string): unknown;
  close(slug: string): unknown;
  forcedFinalize(slug: string): unknown;
}

export interface SchedulerDeps {
  clock: Clock;
  timing: Pick<TournamentTiming, "startingSoonBeforeMs" | "endingSoonBeforeMs" | "resyncMs">;
  handlers: SchedulerHandlers;
  metrics: Metrics;
  log: Logger;
}

interface Armed {
  times: ArenaTimes;
  timers: Map<TimerKind, TimerHandle>;
}

export class TournamentScheduler {
  private readonly arenas = new Map<string, Armed>();
  /** Fired once-per-instant notices (`kind:slug:instant`), so a re-arm never repeats a toast or a banner. */
  private readonly fired = new Set<string>();
  private resync: TimerHandle | null = null;
  private stopped = false;

  constructor(private readonly deps: SchedulerDeps) {}

  /** (Re-)arms every pending timer of `slug` from `times`, replacing the previous ones. */
  arm(slug: string, times: ArenaTimes): void {
    if (this.stopped) return;
    this.disarm(slug);
    const armed: Armed = { times, timers: new Map() };
    this.arenas.set(slug, armed);
    const now = this.deps.clock.now();
    const { startingSoonBeforeMs, endingSoonBeforeMs } = this.deps.timing;
    if (times.status === "lobby") {
      const soonAt = times.startsAt - startingSoonBeforeMs;
      if (now < times.startsAt && !this.fired.has(onceKey("starting_soon", slug, times.startsAt))) {
        this.at(slug, armed, "starting_soon", Math.max(soonAt, now), times.startsAt);
      }
      this.at(slug, armed, "start", times.startsAt, times.startsAt);
      return;
    }
    if (times.endsAt === null) return;
    if (now < times.endsAt && !this.fired.has(onceKey("ending_soon", slug, times.endsAt))) {
      this.at(slug, armed, "ending_soon", Math.max(times.endsAt - endingSoonBeforeMs, now), times.endsAt);
    }
    this.at(slug, armed, "close", times.endsAt, times.endsAt);
    this.at(slug, armed, "finalize", times.endsAt + times.maxGameSec * 1000, times.endsAt);
  }

  disarm(slug: string): void {
    const armed = this.arenas.get(slug);
    if (!armed) return;
    for (const handle of armed.timers.values()) this.deps.clock.clearTimeout(handle);
    this.arenas.delete(slug);
  }

  /** Arenas with at least one pending timer (the WS-7 answer `{ armed }`). */
  armedCount(): number {
    let n = 0;
    for (const a of this.arenas.values()) if (a.timers.size > 0) n++;
    return n;
  }

  /** The pending timer kinds of an arena (tests, metrics). */
  pending(slug: string): TimerKind[] {
    return [...(this.arenas.get(slug)?.timers.keys() ?? [])];
  }

  /** The hourly re-sync (`fn` runs every `resyncMs` until stop). */
  startResync(fn: () => void): void {
    if (this.stopped) return;
    if (this.resync !== null) this.deps.clock.clearTimeout(this.resync);
    const loop = () => {
      this.resync = this.deps.clock.setTimeout(() => {
        if (this.stopped) return;
        try {
          fn();
        } catch (error) {
          this.deps.log.error("schedule re-sync failed", {}, error);
        }
        loop();
      }, this.deps.timing.resyncMs);
    };
    loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.resync !== null) this.deps.clock.clearTimeout(this.resync);
    this.resync = null;
    for (const slug of [...this.arenas.keys()]) this.disarm(slug);
  }

  private at(slug: string, armed: Armed, kind: TimerKind, plannedAt: number, instant: number): void {
    const delay = Math.max(0, plannedAt - this.deps.clock.now());
    const handle = this.deps.clock.setTimeout(() => {
      if (armed.timers.get(kind) !== handle) return;
      armed.timers.delete(kind);
      const now = this.deps.clock.now();
      if (now < plannedAt) {
        // A wait beyond setTimeout's ceiling: re-arm for the rest.
        this.at(slug, armed, kind, plannedAt, instant);
        return;
      }
      this.deps.metrics.sample("ws.tournament.timer_drift_ms", now - plannedAt, { kind });
      if (kind === "starting_soon" || kind === "ending_soon") {
        const key = onceKey(kind, slug, instant);
        if (this.fired.has(key)) return;
        this.fired.add(key);
      }
      this.fire(slug, kind);
    }, Math.min(delay, MAX_DELAY_MS));
    armed.timers.set(kind, handle);
  }

  private fire(slug: string, kind: TimerKind): void {
    const h = this.deps.handlers;
    try {
      // One span per fire, kept open while the handler's own work (INT-11a/b) runs (phase-12 plan §10.2).
      void tournamentSpan("tournament.scheduler.fire", { kind, slug }, () => {
        switch (kind) {
          case "starting_soon":
            return h.startingSoon(slug);
          case "start":
            return h.start(slug);
          case "ending_soon":
            return h.endingSoon(slug);
          case "close":
            return h.close(slug);
          case "finalize":
            return h.forcedFinalize(slug);
        }
      });
    } catch (error) {
      this.deps.log.error("tournament timer failed", { kind, slug }, error);
    }
  }
}

function onceKey(kind: TimerKind, slug: string, instant: number): string {
  return `${kind}:${slug}:${instant}`;
}
