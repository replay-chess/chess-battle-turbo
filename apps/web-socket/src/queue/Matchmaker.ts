// The quick-match queue in the socket's memory (phase-09 plan 3.4, 5.5, 5.7, 7.3, 8.2): nothing polls Vercel or Neon
// while members search. Entries live in buckets (bucket.ts), one per group and start; one entry per member across all
// buckets (a join from another socket replaces it and sends `queue:moved` to the old one).
//
// Database traffic: none while searching once the member is known to this process (the rating cache holds the id and
// the pool ratings; the token's `r` claim fills pools without a row); the first `queue:join` of a member since boot runs
// the identity read (1 PK read, which doubles as the Neon prewarm); a pair costs exactly ONE statement
// (`createMatchedGame`), after which the in-memory session is built from that same data, so the first `game:join` reads
// nothing either.
//
// The tick (game-core `pairing.tick`, pure) runs every TICK_MS only while a bucket is non-empty, plus once for the
// bucket on every join. Timeouts, widening and merging are computed in the tick: no timer per entry (plan 9.6).
//
// fix-r25 (owner 2026-12-31): the range widens step by step to any rating (game-core config), a pair needs the gap
// within EITHER member's range, and every entry is a random colour whatever the client sent. One `info` line per
// accepted join, pair and timed-out search (never per tick); their fields are refs, enums and numbers only.
import type { QueueJoinCommand, QueueJoinOk, QueueMatchedEvent, QueueOpponent } from "@repo/contracts/socket/queue";
import type { AckError } from "@repo/contracts/socket/commands";
import { newGameRef } from "@repo/db/games";
import { parseGameMeta } from "@repo/db/json";
import {
  isMatchedGameRefused,
  resolveMatchedGame,
  type CreateMatchedGameInput,
  type CreateMatchedGameResult,
  type LiveGameRecord,
} from "@repo/db/live";
import { resolveBucket } from "@repo/game-core/matchmaking/bucket-key";
import { assignColors } from "@repo/game-core/matchmaking/colors";
import type { QueueConfig } from "@repo/game-core/matchmaking/config";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { plusMinusFor, queueTimes, rangeFor, tick } from "@repo/game-core/matchmaking/pairing";
import type { LegendPoolEntry, TickEffect } from "@repo/game-core/matchmaking/types";
import { isProvisional, ratedEligible } from "@repo/game-core/rating";
import { presetPool, presetSeconds, type TcPreset } from "@repo/game-core/rules/timeClass";
import type { AbortedBy, Side } from "@repo/game-core";
import type { Server, Socket } from "socket.io";
import type { LiveSession } from "../game/LiveSession";
import type { RatedPool, RatingCache } from "../game/ratingCache";
import { buildServerGame, type SessionRegistry } from "../game/SessionRegistry";
import type { Logger, Metrics, Telemetry } from "../ports";
import type { SocketData } from "../server/handshake";
import type { UserRooms } from "../server/rooms";
import { AbortLimiter } from "./abortLimiter";
import { Bucket, initialsOf, type Entry } from "./bucket";
import { ColorHistory } from "./colorHistory";
import { QUEUE_METRICS, QUEUE_SIZE_EVERY_MS, captureQueueEvent, captureQueueLeft, sampleWait, type LeftOutcome, type WaitOutcome } from "./metrics";
import { prewarmDue } from "./prewarm";
import { isBudgetExceeded, type QueueStore } from "./store";

export const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** The message of the `game:error` both entries get after CREATE_RETRIES failed creations (plan 8.2.5 step 5). */
export const CREATE_FAILED_MESSAGE = "Couldn't start the game. Try again.";
/** `game:error {code: "already_in_game"}` to a search whose member started a live game elsewhere (a friend game). */
export const IN_GAME_MESSAGE = "You have a game in progress.";

/** P10 (phase-10 plan §7.4): how long a member's block set is trusted without a re-read. */
export const BLOCK_CACHE_MS = 60_000;

export interface MatchmakerDeps {
  io: Server;
  registry: SessionRegistry;
  ratings: RatingCache;
  /** Null: no database (in-memory test servers): `queue:join` answers `internal`. */
  store: QueueStore | null;
  userRooms: UserRooms;
  cfg: Readonly<QueueConfig>;
  /** The `TIMING_PROFILE` (the machine's resume wait for the session build). */
  resumeMaxWaitMs: number;
  appEnv: string;
  now(): number;
  log: Logger;
  metrics: Metrics;
  telemetry: Telemetry;
  /** The last statement of any database client of this process (outbox + queue store), for the prewarm rule. */
  lastStatementAt(): number | null;
  /** The legend pool (default: the generated LEGEND_POOL). */
  pool?: readonly LegendPoolEntry[];
}

/**
 * A creation whose statement outlived its budget (outcome unknown): the pair, the colours it was built with, and the row
 * once the late statement returned. The same pair retries with the SAME ref (the statement is idempotent on it: the
 * retry waits for the first insert and reads it back); once the pair no longer holds, the game is aborted.
 */
interface InDoubt {
  pair: string;
  whiteRef: string;
  late: CreateMatchedGameResult | null;
}

type JoinAck = QueueJoinOk | AckError;

function fail(code: AckError["code"], extra: Omit<AckError, "ok" | "code"> = {}): AckError {
  return { ok: false, code, ...extra };
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export class Matchmaker {
  private readonly buckets = new Map<string, Bucket>();
  /** userRef → the bucket key of the member's one entry. */
  private readonly byUser = new Map<string, string>();
  /** Pair → epoch ms their last game ended (RECENT_OPPONENT_MS). */
  private readonly recentPairs = new Map<string, number>();
  /** gameRef → when `queue:matched` went out, and who has joined since (`ws.match_to_join_ms`). */
  private readonly matched = new Map<string, { at: number; pending: Set<string> }>();
  /** gameRef → a creation whose outcome is unknown (see InDoubt). */
  private readonly inDoubt = new Map<string, InDoubt>();
  /** Refs adopted by a same-ref retry after their first statement overran its budget (the late result is not an orphan). */
  private readonly adoptedAfterDoubt = new Set<string>();
  /** userRef → epoch ms of the member's accepted joins in the last JOIN_RATE window (plan 7.3: per user, not per socket). */
  private readonly joins = new Map<string, number[]>();
  /** Members whose `queue:join` is awaiting its identity read: a parallel join answers `rate_limited` (verify-2 R2-1). */
  private readonly joining = new Set<string>();
  /**
   * P10 (phase-10 plan §7.4): userRef → the refs the member blocked or was blocked by (both directions), read on
   * `queue:join` and kept BLOCK_CACHE_MS; re-read at once when the member's own room sees `blocks:changed`, and again
   * when it is older than that while the member still searches. Two members are never paired when either set names the
   * other.
   */
  private readonly blocks = new Map<string, { refs: Set<string>; at: number; loading: boolean }>();
  readonly colors = new ColorHistory();
  readonly aborts: AbortLimiter;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSizeSampleAt = 0;
  private paused = false;
  private readonly pool: readonly LegendPoolEntry[];

  constructor(private readonly deps: MatchmakerDeps) {
    this.aborts = new AbortLimiter(deps.cfg.ABORT_LIMIT);
    this.pool = deps.pool ?? LEGEND_POOL;
  }

  // ── commands ────────────────────────────────────────────────────────────────────────────────────────────────────
  async join(socket: Socket, cmd: QueueJoinCommand): Promise<JoinAck> {
    const { deps } = this;
    const started = deps.now();
    const data = socket.data as SocketData;
    const userRef = data.userRef;
    if (this.paused || deps.registry.draining) return fail("draining");
    if (data.ent * 1000 <= started) return fail("not_member");
    // The rated queue is behind `play-hub-v3`: the web mints the `r` claim only while the flag is on for the viewer, so
    // a flags-off (P2-shape) token never searches. regression: verify-2 R2-2.
    if (!data.ratings) return fail("not_allowed");
    const cooldown = this.aborts.retryAfterMs(userRef, started);
    if (cooldown !== null) return fail("rate_limited", { retryAfterMs: cooldown });
    const live = this.liveGameOf(userRef);
    if (live) return fail("already_in_game", { gameRef: live });
    if (!deps.store) return fail("internal");
    const joinWait = this.joinRetryAfter(userRef, started);
    if (joinWait !== null) return fail("rate_limited", { retryAfterMs: joinWait });
    if (this.joining.has(userRef)) return fail("rate_limited", { retryAfterMs: deps.cfg.JOIN_RATE.windowMs });

    const preset: TcPreset = cmd.tc;
    const pool = presetPool(preset);
    const bucket = resolveBucket({
      preset,
      start: cmd.position,
      now: started,
      pool: this.pool,
      e2eRun: deps.appEnv === "test" ? (data.e2eRun ?? null) : null,
    });
    if (bucket.start === "legend" && bucket.position === null) return fail("invalid");

    // The member's id, avatar and pool rows: once per member per process (again for a pool without a row once the read
    // is IDENTITY_RECHECK_MS old). The read is also the prewarm.
    if (!deps.ratings.known(userRef) || this.identityStale(userRef, pool, started)) {
      // Joins that arrive while this read is in flight are refused (the window is recorded only once it is done).
      this.joining.add(userRef);
      let identity;
      try {
        identity = await deps.store.identity(userRef);
      } finally {
        this.joining.delete(userRef);
      }
      if (!identity) return fail("not_member");
      deps.ratings.fromIdentity(userRef, identity, deps.now());
      // P10: the identity read carries the block set (no second statement on a cold join).
      if (identity.blocks) this.blocks.set(userRef, { refs: identity.blocks, at: deps.now(), loading: false });
      if (!socket.connected) return fail("internal");
    } else if (prewarmDue(deps.lastStatementAt(), started)) {
      deps.store.prewarm();
    }
    // P10: the member's block set before the entry can be paired (cached BLOCK_CACHE_MS; a warm join whose set is
    // stale reads it alone).
    if (!this.blocksFresh(userRef, deps.now())) {
      await this.loadBlocks(userRef);
      if (!socket.connected) return fail("internal");
    }

    const now = deps.now();
    const rating = deps.ratings.get(userRef, pool);
    const previous = this.entryOf(userRef);
    let joinedAt = now;
    let widenedSent = false;
    let widenStep: number | undefined;
    if (previous && previous.bucketKey === bucket.key) {
      joinedAt = previous.joinedAt;
      widenedSent = previous.widenedSent;
      widenStep = previous.widenStep;
    } else if (cmd.since !== undefined && cmd.since <= now && now - cmd.since <= deps.cfg.SINCE_MAX_AGE_MS) {
      joinedAt = cmd.since;
    }
    if (previous) {
      if (previous.socketId !== socket.id) {
        const old = deps.io.sockets.sockets.get(previous.socketId);
        if (old?.connected) old.emit("queue:moved", {});
      }
      if (previous.pairing) {
        // A creation for this member is in flight: keep the entry (its `queue:matched` reaches every tab).
        previous.socketId = socket.id;
        previous.connected = true;
        previous.disconnectedAt = null;
        return this.ack(previous, bucket.key);
      }
      this.removeEntry(userRef);
      // fix-r28: a search replaced by one in ANOTHER bucket ended (the same bucket is the same search, carried over).
      if (previous.bucketKey !== bucket.key) this.left(previous, "cancelled", now - previous.joinedAt);
    }

    const entry: Entry = {
      userRef,
      socketId: socket.id,
      name: data.name || "Player",
      initials: initialsOf(data.name || "Player"),
      avatarUrl: deps.ratings.avatarUrl(userRef),
      rating: rating.rating,
      rd: rating.rd,
      games: rating.games,
      provisional: isProvisional(rating.games),
      preset,
      group: bucket.group,
      // fix-r25: Online is always a random colour; a colour from an older client is accepted and ignored.
      color: "random",
      joinedAt,
      widenedSent,
      ...(widenStep !== undefined ? { widenStep } : {}),
      connected: true,
      disconnectedAt: null,
      pairing: false,
      failures: 0,
      pool,
      bucketKey: bucket.key,
      ent: data.ent,
    };
    let b = this.buckets.get(bucket.key);
    if (!b) {
      b = new Bucket(bucket.key, bucket.group, bucket.start, bucket.position);
      this.buckets.set(bucket.key, b);
    }
    b.add(entry);
    this.byUser.set(userRef, bucket.key);
    this.noteJoin(userRef, deps.now());
    this.ensureTimer();
    // One attempt for the bucket right after the ack has gone out (plan 8.2.4 "also run once on every join").
    const key = bucket.key;
    setImmediate(() => this.tickBucket(key));
    deps.metrics.sample(QUEUE_METRICS.joinMs, deps.now() - started);
    deps.log.info("queue: join accepted", {
      op: "queue_join",
      user: userRef,
      pool: bucket.group,
      preset,
      start: bucket.start,
      rating: Math.round(entry.rating),
      provisional: entry.provisional,
      // A search carried over (a reconnect, another tab, `since`): how long it has already run.
      resumed: joinedAt !== now,
      waited_ms: Math.max(0, now - joinedAt),
      waiting: b.size,
    });
    // fix-r28: one `queue_joined_server` per search, never for one carried over (a reconnect, another tab, `since`).
    if (joinedAt === now && !(previous && previous.bucketKey === bucket.key)) {
      captureQueueEvent(deps.telemetry, deps.appEnv, "queue_joined_server", userRef, {
        pool: bucket.group,
        tc: preset,
        position_mode: bucket.start === "legend" ? "legend" : "start",
        rating_bucket: Math.min(4_000, Math.max(0, Math.floor(entry.rating / 100) * 100)),
        provisional: entry.provisional,
      });
    }
    return this.ack(entry, bucket.key);
  }

  leave(socket: Socket): { ok: true } {
    const userRef = (socket.data as SocketData).userRef;
    const entry = this.entryOf(userRef);
    if (entry && entry.socketId === socket.id && !entry.pairing) {
      this.removeEntry(userRef);
      const waited = this.deps.now() - entry.joinedAt;
      sampleWait(this.deps.metrics, waited, entry.group, "cancelled");
      this.left(entry, "cancelled", waited);
    }
    return { ok: true };
  }

  /** The socket closed: its entry stays DISCONNECT_GRACE_MS (a reload keeps the place), then the tick drops it. */
  disconnected(socket: Socket): void {
    const userRef = (socket.data as SocketData | undefined)?.userRef;
    if (!userRef) return;
    const entry = this.entryOf(userRef);
    if (entry && entry.socketId === socket.id) {
      entry.connected = false;
      entry.disconnectedAt = this.deps.now();
      this.ensureTimer();
    }
  }

  /** The drain (plan 7.6, WP-C): no new joins; the tick stops (clients rejoin the next process with `since`). */
  pause(): void {
    this.paused = true;
    this.stopTimer();
  }

  stop(): void {
    this.stopTimer();
  }

  /** The restart notice (`server:restarting`) to every searching member's socket; no new joins from now on. */
  restarting(payload: { restartAt: number; resumes: true }): void {
    this.paused = true;
    for (const bucket of this.buckets.values()) for (const e of bucket.list()) this.emitTo(e, "server:restarting", payload);
  }

  // ── game hooks (wired by app.ts) ─────────────────────────────────────────────────────────────────────────────────
  /**
   * A session entered this process (loaded by a first `game:join`, a spectator, the boot restore, a rematch, or this
   * matchmaker): both players' searches end. Any game start removes its players from every queue (FIX-3).
   */
  noteGameStarted(gameRef: string): void {
    this.dropSearchesOf(gameRef);
  }

  /**
   * The web created a live game for `userRef` (`challenge:accepted` to the creator through `/internal/emit`): the
   * creator's search ends at once, before anyone opens the game. The accepter is covered by the session load of their
   * `game:join` and, until then, by createMatchedGame's own busy check.
   */
  /** P10: `blocks:changed` passed through the member's own room: re-read their block set now. */
  async blocksChanged(userRef: string): Promise<Set<string> | null> {
    // A fresh read even when another load is in flight (that one may predate the block): the caller (app.ts) also
    // revokes presence between the member and every ref it returns (verify-1 F2).
    const store = this.deps.store;
    if (!store?.blocks) return null;
    try {
      const refs = await store.blocks(userRef);
      this.blocks.set(userRef, { refs, at: this.deps.now(), loading: false });
      return refs;
    } catch (error) {
      this.deps.log.warn("queue block read failed", { user: userRef, reason: error instanceof Error ? error.name : "unknown" });
      return null;
    }
  }

  /**
   * P10 (verify-2 N1): the targets `watcherRef` may watch, read from Postgres at watch time (public, no block either
   * way), so a ticket alone is never enough after a block or a profile turning private, even when the blocker had no
   * socket when it happened or the server restarted since. Null without a store that can answer (in-memory tests);
   * an empty set when the read fails (presence fails closed).
   */
  async presenceAllowed(watcherRef: string, targets: readonly string[]): Promise<Set<string> | null> {
    const store = this.deps.store;
    if (!store?.presenceAllowed) return null;
    if (targets.length === 0) return new Set();
    try {
      return await store.presenceAllowed(watcherRef, targets);
    } catch (error) {
      this.deps.log.warn("presence gate read failed", { user: watcherRef, reason: error instanceof Error ? error.name : "unknown" });
      return new Set();
    }
  }

  /** P10: true when either member blocked the other (as far as the cached sets know). */
  isBlocked(a: string, b: string): boolean {
    return (this.blocks.get(a)?.refs.has(b) ?? false) || (this.blocks.get(b)?.refs.has(a) ?? false);
  }

  private blocksFresh(userRef: string, now: number): boolean {
    const entry = this.blocks.get(userRef);
    return entry !== undefined && now - entry.at < BLOCK_CACHE_MS;
  }

  /** Reads one member's block set; a failed read keeps the previous set (or none) and is logged. */
  private async loadBlocks(userRef: string): Promise<void> {
    const store = this.deps.store;
    if (!store?.blocks) return;
    const current = this.blocks.get(userRef);
    if (current?.loading) return;
    this.blocks.set(userRef, { refs: current?.refs ?? new Set(), at: current?.at ?? 0, loading: true });
    try {
      const refs = await store.blocks(userRef);
      this.blocks.set(userRef, { refs, at: this.deps.now(), loading: false });
    } catch (error) {
      this.blocks.set(userRef, { refs: current?.refs ?? new Set(), at: current?.at ?? 0, loading: false });
      this.deps.log.warn("queue block read failed", { user: userRef, reason: error instanceof Error ? error.name : "unknown" });
    }
  }

  /**
   * P12 (phase-12 plan D12-16, §8.13): an arena search of the member took over: their queue search ends with
   * `queue:moved` to the queue tab ("the newest search wins"). A search whose game is being created is kept (its
   * `queue:matched` reaches every tab). True when an entry was removed.
   */
  moveOut(userRef: string): boolean {
    const e = this.entryOf(userRef);
    if (!e || e.pairing) return false;
    this.removeEntry(userRef);
    this.emitTo(e, "queue:moved", {});
    const waited = this.deps.now() - e.joinedAt;
    sampleWait(this.deps.metrics, waited, e.group, "cancelled");
    this.left(e, "cancelled", waited);
    return true;
  }

  /**
   * P12 (plan §8.2, interface check §1.1): the member's block set (both directions) for the arena pairer: this
   * matchmaker's P10 cache (BLOCK_CACHE_MS), read once when stale. A copy; empty without a store.
   */
  async blockedSet(userRef: string): Promise<ReadonlySet<string>> {
    if (!this.blocksFresh(userRef, this.deps.now())) await this.loadBlocks(userRef);
    return new Set(this.blocks.get(userRef)?.refs ?? []);
  }

  noteUserGameStarted(userRef: string, gameRef: string): void {
    const e = this.entryOf(userRef);
    if (e && !e.pairing) this.dropForLiveGame(e, gameRef);
  }

  /** A player's socket joined a game: `ws.match_to_join_ms` for queue games. */
  noteGameJoin(gameRef: string, userRef: string): void {
    this.dropSearchesOf(gameRef);
    const m = this.matched.get(gameRef);
    if (!m || !m.pending.has(userRef)) return;
    m.pending.delete(userRef);
    this.deps.metrics.sample(QUEUE_METRICS.matchToJoinMs, this.deps.now() - m.at);
    if (m.pending.size === 0) this.matched.delete(gameRef);
  }

  /** A live game finished: its two players skip each other for RECENT_OPPONENT_MS (plan 8.2.1). */
  noteGameEnded(session: LiveSession): void {
    const { w, b } = session.state.seats;
    this.matched.delete(session.ref);
    if (!w.ref || !b.ref) return;
    this.recentPairs.set(pairKey(w.ref, b.ref), this.deps.now());
  }

  /** An aborted ONLINE game: the absent side(s) of a no-show, or the player who aborted, count toward ABORT_LIMIT. */
  noteGameAborted(session: LiveSession, abortedBy: AbortedBy, absent: readonly Side[]): void {
    this.matched.delete(session.ref);
    const s = session.state;
    if (s.mode !== "ONLINE") return;
    const now = this.deps.now();
    const culprits: Side[] = abortedBy === "no_show" ? [...absent] : abortedBy === "w" || abortedBy === "b" ? [abortedBy] : [];
    for (const side of culprits) {
      const ref = s.seats[side].ref;
      if (ref) this.aborts.record(ref, now);
    }
    if (abortedBy === "no_show") {
      const pool = presetPoolOf(s.timeClass);
      const id = s.seats.w.ref ?? s.seats.b.ref;
      if (pool && id) captureQueueEvent(this.deps.telemetry, this.deps.appEnv, "queue_no_show", id, { pool });
    }
  }

  // ── introspection (tests, metrics) ──────────────────────────────────────────────────────────────────────────────
  entryOf(userRef: string): Entry | null {
    const key = this.byUser.get(userRef);
    return key ? (this.buckets.get(key)?.entries.get(userRef) ?? null) : null;
  }

  get size(): number {
    return this.byUser.size;
  }

  get ticking(): boolean {
    return this.timer !== null;
  }

  // ── internals ────────────────────────────────────────────────────────────────────────────────────────────────────
  private ack(entry: Entry, key: string): QueueJoinOk {
    const { cfg } = this.deps;
    const now = this.deps.now();
    const times = queueTimes(entry.joinedAt, cfg);
    const position = this.buckets.get(key)?.position ?? null;
    return {
      ok: true,
      poolKey: key,
      pool: entry.group,
      preset: entry.preset,
      joinedAt: entry.joinedAt,
      serverNow: now,
      rating: { value: Math.round(entry.rating), provisional: entry.provisional },
      range: rangeFor(entry.rating, now - entry.joinedAt, cfg),
      widenAt: times.widenAt,
      mergeAt: times.mergeAt,
      timeoutAt: times.timeoutAt,
      studySeconds: position ? 30 : 0,
      preview: position
        ? {
            slug: position.slug,
            name: position.name,
            event: position.event,
            year: position.year,
            sideToMove: position.sideToMove,
            afterLabel: position.afterLabel,
            fen: position.fen,
          }
        : null,
    };
  }

  /**
   * A live (not ended) human game the member plays in: it blocks a new search, rated or casual (a player is never in
   * two live games; the hub disables Find Opponent during any live human game, plan §4 "Game in progress" banner).
   * Bot games never block. FIX-3 (was: rated or ONLINE only, so a casual friend game let its players be paired).
   */
  private liveGameOf(userRef: string): string | null {
    for (const session of this.deps.registry.all()) {
      const s = session.state;
      if (!blocksSearch(s)) continue;
      if (s.seats.w.ref === userRef || s.seats.b.ref === userRef) return s.ref;
    }
    return null;
  }

  /**
   * A live human game is played in this process: both players' searches end, so a member searching in one tab whose
   * friend game starts in another is never paired into a second live game (plan §11). regression: verify-2
   * correctness #1; FIX-3 (any human game, and on every session start, not only a `game:join`).
   */
  private dropSearchesOf(gameRef: string): void {
    if (this.byUser.size === 0) return;
    const s = this.deps.registry.get(gameRef)?.state;
    if (!s || !blocksSearch(s)) return;
    for (const ref of [s.seats.w.ref, s.seats.b.ref]) {
      const e = ref ? this.entryOf(ref) : null;
      if (e && !e.pairing) this.dropForLiveGame(e, gameRef);
    }
  }

  /** The search ends with `game:error {code: "already_in_game", ref}`: the client shows "You Have a Game in Progress". */
  private dropForLiveGame(e: Entry, liveRef: string): void {
    if (this.entryOf(e.userRef) === e) this.removeEntry(e.userRef);
    this.emitTo(e, "game:error", { ref: liveRef, code: "already_in_game", message: IN_GAME_MESSAGE });
    const waited = this.deps.now() - e.joinedAt;
    sampleWait(this.deps.metrics, waited, e.group, "cancelled");
    this.left(e, "cancelled", waited);
  }

  /** fix-r28: `queue_left_server` for a member whose search ended (every exit goes through here, once per entry). */
  private left(e: Entry, outcome: LeftOutcome, waitMs: number): void {
    captureQueueLeft(this.deps.telemetry, this.deps.appEnv, e, outcome, waitMs);
  }

  private removeEntry(userRef: string): Entry | null {
    const key = this.byUser.get(userRef);
    if (!key) return null;
    this.byUser.delete(userRef);
    const bucket = this.buckets.get(key);
    const entry = bucket?.remove(userRef) ?? null;
    if (bucket && bucket.size === 0) this.buckets.delete(key);
    if (this.byUser.size === 0) this.stopTimer();
    // The member left the queue: a creation in doubt for one of its pairs will never be retried.
    this.releaseInDoubt(userRef, null);
    return entry;
  }

  private ensureTimer(): void {
    if (this.timer || this.paused) return;
    this.timer = setInterval(() => this.tickAll(), this.deps.cfg.TICK_MS);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tickAll(): void {
    const now = this.deps.now();
    this.aborts.prune(now);
    for (const [ref, at] of this.recentPairs) if (now - at >= this.deps.cfg.RECENT_OPPONENT_MS) this.recentPairs.delete(ref);
    this.pruneJoins(now);
    for (const [ref, entry] of this.blocks) {
      if (!this.byUser.has(ref)) {
        if (now - entry.at >= BLOCK_CACHE_MS && !entry.loading) this.blocks.delete(ref);
      } else if (now - entry.at >= BLOCK_CACHE_MS) {
        void this.loadBlocks(ref);
      }
    }
    const sample = now - this.lastSizeSampleAt >= QUEUE_SIZE_EVERY_MS;
    for (const key of [...this.buckets.keys()]) {
      const bucket = this.buckets.get(key);
      if (sample && bucket) this.deps.metrics.sample(QUEUE_METRICS.size, bucket.size, { bucket: bucket.group });
      this.tickBucket(key);
    }
    if (sample) this.lastSizeSampleAt = now;
    if (this.byUser.size === 0) this.stopTimer();
  }

  private tickBucket(key: string): void {
    const bucket = this.buckets.get(key);
    if (!bucket || this.paused) return;
    const { cfg, now: clock } = this.deps;
    const now = clock();
    for (const e of bucket.list()) {
      if (!e.connected && !e.pairing && e.disconnectedAt !== null && now - e.disconnectedAt >= cfg.DISCONNECT_GRACE_MS) {
        this.removeEntry(e.userRef);
        sampleWait(this.deps.metrics, now - e.joinedAt, e.group, "disconnected");
        this.left(e, "disconnected", now - e.joinedAt);
      }
    }
    const live = this.buckets.get(key);
    if (!live) return;
    let effects: TickEffect<Entry>[];
    try {
      effects = tick(live.list(), now, cfg, {
        recentlyPlayed: (a, b) => {
          const at = this.recentPairs.get(pairKey(a.userRef, b.userRef));
          return at === undefined ? null : now - at;
        },
        isBlocked: (a, b) => this.isBlocked(a.userRef, b.userRef),
      });
    } catch (error) {
      this.deps.log.error("queue tick failed", { reason: key }, error);
      return;
    }
    for (const effect of effects) this.apply(effect, now);
  }

  private emitTo(entry: Entry, event: string, payload: unknown): void {
    const socket = this.deps.io.sockets.sockets.get(entry.socketId);
    if (socket?.connected) socket.emit(event, payload);
  }

  private apply(effect: TickEffect<Entry>, now: number): void {
    const { cfg } = this.deps;
    switch (effect.kind) {
      case "timeout": {
        if (effect.e.pairing) return;
        this.removeEntry(effect.e.userRef);
        this.emitTo(effect.e, "queue:timeout", { searchedMs: effect.searchedMs, poolKey: effect.e.bucketKey });
        sampleWait(this.deps.metrics, effect.searchedMs, effect.e.group, "timeout");
        this.left(effect.e, "timeout", effect.searchedMs);
        this.deps.log.info("queue: search timed out", {
          op: "queue_timeout",
          user: effect.e.userRef,
          pool: effect.e.group,
          preset: effect.e.preset,
          rating: Math.round(effect.e.rating),
          waited_ms: effect.searchedMs,
          connected: effect.e.connected,
          // Who else was still waiting in the bucket (0: nobody to pair with at any rating).
          waiting: this.buckets.get(effect.e.bucketKey)?.size ?? 0,
        });
        return;
      }
      case "widened": {
        effect.e.widenedSent = true;
        effect.e.widenStep = effect.step;
        this.emitTo(effect.e, "queue:status", {
          widened: true,
          range: rangeFor(effect.e.rating, now - effect.e.joinedAt, cfg),
          merged: effect.merged,
          group: effect.e.group,
        });
        return;
      }
      case "held": {
        // fix-r5 F14: the only compatible opponent is the one just played; say so plainly (once per search).
        effect.e.heldSent = true;
        this.emitTo(effect.e, "queue:held", { reason: "recent_opponent", until: effect.until });
        return;
      }
      case "pair":
        void this.createPair(effect.a, effect.b, effect.preset, effect.merged);
        return;
    }
  }

  /** Plan 8.2.5: mark, colours, one statement, then the session and both `queue:matched`; failures go back. */
  private async createPair(a: Entry, b: Entry, preset: TcPreset, merged: boolean): Promise<void> {
    const { deps } = this;
    const store = deps.store;
    if (!store) return;
    // A member whose live game started after the join (a friend game loaded by its opponent) is never paired.
    const liveA = this.liveGameOf(a.userRef);
    const liveB = this.liveGameOf(b.userRef);
    if (liveA || liveB) {
      if (liveA) this.dropForLiveGame(a, liveA);
      if (liveB) this.dropForLiveGame(b, liveB);
      return;
    }
    a.pairing = true;
    b.pairing = true;
    const bucket = this.buckets.get(a.bucketKey);
    const position = bucket?.position ?? null;
    const now = deps.now();
    const pair = pairKey(a.userRef, b.userRef);
    // A creation in doubt for another pair of either member is given up (and aborted if it committed).
    this.releaseInDoubt(a.userRef, pair);
    this.releaseInDoubt(b.userRef, pair);
    const doubt = this.inDoubtOf(pair);
    const ref = doubt?.ref ?? newGameRef(now);
    const { white, black } = doubt
      ? doubt.whiteRef === a.userRef
        ? { white: a, black: b }
        : { white: b, black: a }
      : assignColors(a, b, this.colors, ref);
    const startsAt = now + deps.cfg.MATCH_COUNTDOWN_MS;
    const joinDeadline = startsAt + deps.cfg.ONLINE_JOIN_WINDOW_MS;
    const { initialSeconds, incrementSeconds } = presetSeconds(preset);
    const wId = deps.ratings.userId(white.userRef);
    const bId = deps.ratings.userId(black.userRef);
    if (wId === null || bId === null || wId === bId) {
      this.giveUp([a, b], ref, "identity");
      return;
    }
    const pool = presetPool(preset);
    const rated =
      ratedEligible({
        mode: "ONLINE",
        start: position ? { kind: "legend", balanceCp: position.balanceCp } : { kind: "standard" },
        timeClass: pool,
      }) &&
      white.ent * 1000 > now &&
      black.ent * 1000 > now;
    const input: CreateMatchedGameInput = {
      ref,
      white: { userId: wId, name: white.name, rating: Math.round(white.rating) },
      black: { userId: bId, name: black.name, rating: Math.round(black.rating) },
      initialSeconds,
      incrementSeconds,
      startingFen: position?.fen ?? INITIAL_FEN,
      chessPositionId: null,
      ratedEligible: rated,
      meta: position
        ? {
            v: 1,
            header: position.header,
            prefixSan: [...position.prefixSan],
            prefixStartMoveNo: position.prefixStartMoveNo,
            position: {
              name: position.name,
              event: position.event,
              year: position.year,
              afterLabel: position.afterLabel,
              legendSide: position.legendSide,
            },
          }
        : null,
      startsAt: new Date(startsAt),
      joinDeadline: new Date(joinDeadline),
    };

    let created;
    const t0 = deps.now();
    try {
      created = await store.createMatchedGame(input, deps.cfg.CREATE_BUDGET_MS, (late) => this.lateCreation(ref, late));
    } catch (error) {
      a.pairing = false;
      b.pairing = false;
      if (isMatchedGameRefused(error)) {
        // Nothing was written (FIX-3). "busy": a member already plays a live game this process has not loaded (a
        // friend game accepted on the web, a game of another process): that search ends, the other keeps searching.
        // "locked": a friend game for one of them is being created right now: both stay, the next tick decides.
        deps.metrics.count(QUEUE_METRICS.createRefused, { reason: error.reason });
        this.releaseRef(ref); // a same-ref retry found no stored row: an earlier in-doubt statement is given up
        for (const busy of error.busy) {
          const e = busy.userId === wId ? white : busy.userId === bId ? black : null;
          if (e) this.dropForLiveGame(e, busy.gameRef);
        }
        deps.log.info("queue: match creation refused", { reason: error.reason, op: "queue_create" });
        return;
      }
      a.failures += 1;
      b.failures += 1;
      // Outcome unknown: the next attempt of THIS pair reuses the ref (and the colours); see InDoubt.
      if (isBudgetExceeded(error) && !this.inDoubt.has(ref)) {
        this.inDoubt.set(ref, { pair, whiteRef: white.userRef, late: null });
      }
      deps.metrics.count(QUEUE_METRICS.createFailures, { group: a.group });
      deps.log.error("queue: match creation failed", { reason: a.bucketKey, op: "queue_create" }, error);
      if (Math.max(a.failures, b.failures) >= deps.cfg.CREATE_RETRIES) this.giveUp([a, b], ref, "create");
      return;
    }
    if (this.inDoubt.delete(ref)) this.adoptedAfterDoubt.add(ref);
    const createdAt = deps.now();
    deps.metrics.sample(QUEUE_METRICS.matchCreateMs, createdAt - t0);

    // The entries leave the queue; colours are remembered for rated games.
    for (const e of [a, b]) {
      if (this.entryOf(e.userRef) === e) this.removeEntry(e.userRef);
      sampleWait(deps.metrics, createdAt - e.joinedAt, e.group, "matched", merged);
      // fix-r28: one `matched` per member (`queue_matched` and `game_created` below stay one per pair / per game).
      this.left(e, "matched", createdAt - e.joinedAt);
    }
    if (created.rated) {
      this.colors.record(white.userRef, "w");
      this.colors.record(black.userRef, "b");
    }

    // The session, built from exactly what the statement wrote (the same path as a load), so `game:join` reads nothing.
    this.adoptSession(input, created.id, created.ref, created.rated, white, black, createdAt);

    this.matched.set(created.ref, { at: createdAt, pending: new Set([white.userRef, black.userRef]) });
    const opponentOf = (e: Entry): QueueOpponent => ({
      ref: e.userRef,
      displayName: e.name,
      initials: e.initials,
      avatarUrl: e.avatarUrl,
      rating: Math.round(e.rating),
      provisional: e.provisional,
    });
    for (const [me, opp, you] of [
      [white, black, "w"],
      [black, white, "b"],
    ] as const) {
      const event: QueueMatchedEvent = {
        gameRef: created.ref,
        you,
        opponent: opponentOf(opp),
        preset,
        merged,
        rated: created.rated,
        // Eligible but written casual: the statement's pair cap (createMatchedGame `cap`).
        ...(input.ratedEligible && !created.rated ? { pairCap: true as const } : {}),
        startsAt,
        serverNow: deps.now(),
      };
      deps.userRooms.emitToUser(me.userRef, "queue:matched", event as unknown as Record<string, unknown>);
    }
    const gap = Math.round(Math.abs(a.rating - b.rating));
    const waitA = Math.max(0, now - a.joinedAt);
    const waitB = Math.max(0, now - b.joinedAt);
    // The range that allowed the pair (the wider of the two at pairing time); -1 = any rating.
    const pairRange = Math.max(plusMinusFor(waitA, deps.cfg), plusMinusFor(waitB, deps.cfg));
    deps.log.info("queue: pair made", {
      op: "queue_pair",
      game: created.ref,
      pool: a.group,
      preset,
      merged,
      rated: created.rated,
      gap,
      beyond_tight: gap > deps.cfg.RANGE_TIGHT,
      range: Number.isFinite(pairRange) ? pairRange : -1,
      rating_white: Math.round(white.rating),
      rating_black: Math.round(black.rating),
      waited_ms_a: waitA,
      waited_ms_b: waitB,
      create_ms: createdAt - t0,
    });
    captureQueueEvent(deps.telemetry, deps.appEnv, "queue_matched", a.userRef, {
      pool: a.group,
      tc: preset,
      position_mode: position ? "legend" : "start",
      wait_ms_a: Math.max(0, createdAt - a.joinedAt),
      wait_ms_b: Math.max(0, createdAt - b.joinedAt),
      rating_gap: Math.round(Math.abs(a.rating - b.rating)),
      widened: a.widenedSent || b.widenedSent,
      rated: created.rated,
    });
    captureQueueEvent(deps.telemetry, deps.appEnv, "game_created", white.userRef, {
      mode: "online",
      rated: created.rated,
      pool: a.group,
      source: "queue",
    });
  }

  /** CREATE_RETRIES failures (or a member without an id): both leave the queue with a `game:error`. */
  private giveUp(entries: Entry[], ref: string, reason: string): void {
    this.releaseRef(ref);
    const now = this.deps.now();
    for (const e of entries) {
      if (this.entryOf(e.userRef) === e) this.removeEntry(e.userRef);
      this.emitTo(e, "game:error", { ref, code: "internal", message: CREATE_FAILED_MESSAGE });
      sampleWait(this.deps.metrics, now - e.joinedAt, e.group, "error" satisfies WaitOutcome);
      this.left(e, "error", now - e.joinedAt);
    }
    this.deps.log.error("queue: gave up on a pair", { reason });
  }

  /** The in-doubt creation of a pair, if any. */
  private inDoubtOf(pair: string): { ref: string; whiteRef: string } | null {
    for (const [ref, d] of this.inDoubt) if (d.pair === pair) return { ref, whiteRef: d.whiteRef };
    return null;
  }

  /** Gives up every in-doubt creation of `userRef` except the one of `keep` (the pair being retried now). */
  private releaseInDoubt(userRef: string, keep: string | null): void {
    if (this.inDoubt.size === 0) return;
    for (const [ref, d] of [...this.inDoubt]) {
      if (d.pair === keep) continue;
      const [x, y] = d.pair.split("|");
      if (x === userRef || y === userRef) this.releaseRef(ref);
    }
  }

  /** The ref will not be retried: abort its game if the late statement already returned it (else on arrival). */
  private releaseRef(ref: string): void {
    const d = this.inDoubt.get(ref);
    if (!d) return;
    this.inDoubt.delete(ref);
    if (d.late) this.abortOrphan(ref, d.late);
  }

  /** A creation statement returned after its budget. */
  private lateCreation(ref: string, late: CreateMatchedGameResult): void {
    if (this.adoptedAfterDoubt.delete(ref)) return; // a same-ref retry adopted it
    const d = this.inDoubt.get(ref);
    if (d) {
      d.late = late; // still retried by its pair: the retry reads this row back
      return;
    }
    this.abortOrphan(ref, late);
  }

  /** A matched game neither member was told about: aborted ("stale"), so it never blocks either member. */
  private abortOrphan(ref: string, late: CreateMatchedGameResult): void {
    const { deps } = this;
    if (!deps.store || deps.registry.get(ref)) return;
    deps.metrics.count(QUEUE_METRICS.orphanAborted, {});
    deps.store.abortUnannounced(late.id).then(
      (aborted) => deps.log.warn("queue: aborted a game created after its budget", { game: ref, reason: String(aborted) }),
      (error: unknown) => deps.log.error("queue: could not abort a game created after its budget", { game: ref }, error),
    );
  }

  /** ms until this member may join again (JOIN_RATE per user), or null. */
  private joinRetryAfter(userRef: string, now: number): number | null {
    const { count, windowMs } = this.deps.cfg.JOIN_RATE;
    const recent = (this.joins.get(userRef) ?? []).filter((t) => now - t < windowMs);
    if (recent.length < count) return null;
    return Math.max(1, windowMs - (now - recent[0]!));
  }

  private noteJoin(userRef: string, now: number): void {
    const { count, windowMs } = this.deps.cfg.JOIN_RATE;
    const recent = (this.joins.get(userRef) ?? []).filter((t) => now - t < windowMs);
    recent.push(now);
    this.joins.set(userRef, recent.slice(-count));
    if (this.joins.size > 1_000) this.pruneJoins(now);
  }

  private pruneJoins(now: number): void {
    const { windowMs } = this.deps.cfg.JOIN_RATE;
    for (const [ref, times] of this.joins) if (times.every((t) => now - t >= windowMs)) this.joins.delete(ref);
  }

  /**
   * No row in `pool` and the identity read is cfg.IDENTITY_RECHECK_MS old: read again, so a seed row written since (a
   * Chess.com/Lichess link, the onboarding Level) is what the game pairs and rates from. Members with a row are never
   * re-read. regression: seed-after-identity (verify-1 correctness #2).
   */
  private identityStale(userRef: string, pool: RatedPool, now: number): boolean {
    if (this.deps.ratings.peek(userRef, pool)?.row) return false;
    const at = this.deps.ratings.identityAt(userRef);
    return at === null || now - at >= this.deps.cfg.IDENTITY_RECHECK_MS;
  }

  private adoptSession(
    input: CreateMatchedGameInput,
    id: bigint,
    ref: string,
    rated: boolean,
    white: Entry,
    black: Entry,
    now: number,
  ): void {
    const { deps } = this;
    if (deps.registry.get(ref)) return;
    try {
      const r = resolveMatchedGame({ ...input, ref });
      const at = new Date(now);
      const player = (e: Entry, userId: bigint, rating: number) => ({
        userId,
        ref: e.userRef,
        name: e.name,
        rating,
        title: null,
        avatarUrl: e.avatarUrl,
      });
      const record: LiveGameRecord = {
        id,
        ref,
        status: "IN_PROGRESS",
        mode: "ONLINE",
        rated,
        timeClass: r.timeClass,
        startingFen: input.startingFen,
        startPly: r.startPly,
        studySeconds: r.studySeconds,
        initialTimeSeconds: input.initialSeconds,
        incrementSeconds: input.incrementSeconds,
        moves: "",
        moveClocksMs: [],
        plyCount: 0,
        fen: input.startingFen,
        whiteTimeMs: r.initialMs,
        blackTimeMs: r.initialMs,
        clockRunning: null,
        phase: "WAITING",
        phaseEndsAt: input.joinDeadline,
        lastMoveAt: at,
        startedAt: at,
        completedAt: null,
        createdAt: at,
        expiresAt: new Date(now + r.expiresMs),
        endMethod: null,
        outcome: null,
        botElo: null,
        creatorId: r.white.userId,
        opponentId: r.black.userId,
        rematchOfId: null,
        rematchOfRef: null,
        chessPositionId: null,
        openingId: null,
        tournament: null,
        meta: parseGameMeta(r.meta),
        white: player(white, r.white.userId, r.white.rating),
        black: player(black, r.black.userId, r.black.rating),
        whiteName: r.white.name,
        blackName: r.black.name,
        whiteRating: r.white.rating,
        blackRating: r.black.rating,
        ratings: null,
      };
      const built = buildServerGame(record, now, deps.resumeMaxWaitMs, null, deps.registry.ratingFallback());
      if (!built.ok) {
        deps.log.error("queue: session build failed; the first game:join loads the row", { game: ref, reason: built.reason });
        return;
      }
      const session = deps.registry.adopt(built.state, built.ids);
      // Arm the join-window timer now (plan 8.2.6): a game nobody joins still ends `no_show` at its deadline.
      session.dispatch({ type: "timer" });
    } catch (error) {
      deps.log.error("queue: session build failed; the first game:join loads the row", { game: ref }, error);
    }
  }
}

/** A live human game (not a bot game, not ended): its players may not search or be paired. */
function blocksSearch(s: { phase: string; mode: string }): boolean {
  return s.phase !== "ended" && s.mode !== "BOT";
}

function presetPoolOf(timeClass: string): "bullet" | "blitz" | "rapid" | null {
  if (timeClass === "bullet" || timeClass === "blitz" || timeClass === "rapid") return timeClass;
  return timeClass === "classical" ? "rapid" : null;
}
