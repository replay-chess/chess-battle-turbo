// Live sessions in memory (phase-02 plan 7.6 "Eviction", 9.2 "Reads", socket F-09, F-19).
// - The first `game:join` of a game without a session loads it with ONE statement (`loadLiveGame`); concurrent joins
//   share that load. A reconnect to an existing session makes no query.
// - A row with progress (study, first move, playing, or plies) and no session is restored by replay, frozen until
//   both players are back or RESUME_MAX_WAIT_MS (plan 7.6 step 3–5). A finished row becomes an `ended` session, so
//   late joins and the rematch window work the same as for a game that ended in this process.
// - Eviction (memory only, every 60 s, never a DB query): ended sessions POST_GAME_RETENTION_MS after the end (not
//   while a rematch offer is open), ended sessions with no player socket at once, waiting sessions with no player
//   socket for WAITING_RETENTION_MS. An ended session whose finish has not committed yet is never evicted. The DB
//   row stays; legacy expiry still applies.
// The boot restore (src/persist/restore.ts: journal + restore list) adds sessions with `adopt()`; while it runs,
// `open()` waits behind the restore gate, so an early reconnect never builds a session from the DB row alone while
// the journal holds newer plies.
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import { STALE_ABORT_MS, type LiveGameRecord } from "@repo/db/live";
import {
  createGame,
  endMethodFromDb,
  restoreGame,
  sideToMove,
  splitMoves,
  winnerFromOutcome,
  type CreateGameInput,
  type DbEndMethod,
  type Phase,
  type RestoreProgress,
  type Seat,
  type ServerGame,
  type Side,
  type SocketErrorCode,
  tcLabel,
} from "@repo/game-core";
import { LIVE_LIST_MAX } from "@repo/contracts/socket/limits";
import type { LiveGameCard, LiveTimeClass } from "@repo/contracts/socket/game";
import { isProvisional } from "@repo/game-core/rating";
import { LiveSession, type SessionDeps, type SessionIds } from "./LiveSession";
import { ratedSideOf, sessionRatingOf, stakesOf, type SessionRating } from "./ratedGame";
import { defaultRating, ratingOfRow, type PoolRating, type RatedPool, type RatingCache } from "./ratingCache";

const PHASE_FROM_DB: Record<string, Phase> = {
  WAITING: "waiting",
  STUDY: "study",
  FIRST_MOVE: "first_move",
  PLAYING: "playing",
  ENDED: "ended",
};

const EMPTY_SEAT: Seat = { ref: null, name: "", avatarUrl: null, rating: null };

function seatOf(p: LiveGameRecord["white"], snapshotName: string | null, snapshotRating: number | null): Seat {
  if (!p) return { ...EMPTY_SEAT, name: snapshotName ?? "", rating: snapshotRating };
  return { ref: p.ref, name: p.name, avatarUrl: p.avatarUrl, rating: p.rating };
}


/**
 * fix-r14 item 2: a friend game the friend joined through the web (the row is IN_PROGRESS, both seats set, fewer than 2
 * plies) is cancelled STALE_ABORT_MS after the row's last activity (`lastMoveAt`, the join; a pre-P2 row has none before its first
 * move, so its start) if it is still waiting for
 * them: the stale sweep's rule, applied in memory while the session is held (the sweep skips held games). Null otherwise.
 */
export function staleAtOf(r: LiveGameRecord): number | null {
  if ((r.mode ?? "FRIEND") !== "FRIEND" || r.status !== "IN_PROGRESS" || r.plyCount >= 2) return null;
  if (!r.white || !r.black) return null;
  return (r.lastMoveAt ?? r.startedAt ?? r.createdAt).getTime() + STALE_ABORT_MS;
}

/** fix-r15: a FRIEND game's side that joined through the creator's link (null when the creator is unknown). */
export function friendSideOf(r: LiveGameRecord): Side | null {
  if ((r.mode ?? "FRIEND") !== "FRIEND" || r.creatorId == null) return null;
  if (r.white?.userId === r.creatorId) return "b";
  if (r.black?.userId === r.creatorId) return "w";
  return null;
}

/** fix-r13 item 3: a seated creator's join re-reads an empty seat at most this often per game. */
export const SEAT_REFRESH_MS = 5_000;
export function seatsOf(r: LiveGameRecord): { seats: ServerGame["seats"]; userIds: SessionIds["userIds"] } {
  return {
    seats: { w: seatOf(r.white, r.whiteName, r.whiteRating), b: seatOf(r.black, r.blackName, r.blackRating) },
    userIds: { w: r.white?.userId ?? null, b: r.black?.userId ?? null },
  };
}

export type BuildResult =
  | { ok: true; state: ServerGame; ids: SessionIds; restored: boolean }
  | { ok: false; code: SocketErrorCode; reason: string };

/** The rated pool of a stored time class (CLASSICAL-stored 30+0 games rate in RAPID, phase-09 plan 8.1). */
function poolOfRecord(r: LiveGameRecord): RatedPool | null {
  if (r.ratings?.pool) return r.ratings.pool;
  switch (r.timeClass) {
    case "BULLET":
    case "BLITZ":
    case "RAPID":
      return r.timeClass;
    case "CLASSICAL":
      return "RAPID";
    default:
      return null;
  }
}

/**
 * Where a session's pre-game rating comes from when the row's lateral has none (the socket's rating cache). `noRow`:
 * the lateral ran (the record carries `ratings`) and found no row, so a cached row value is stale (RatingCache.noRow).
 */
export type RatingFallback = ((userRef: string, pool: RatedPool, noRow: boolean) => PoolRating) & {
  /** The process's legend pool: a legend start's rating edge (default LEGEND_POOL). */
  legendPool?: readonly LegendPoolEntry[];
  /** What the process knows of a member's pool (token claim, row, finish), or null: no defaults (casual bars). */
  known?: (userRef: string, pool: RatedPool) => PoolRating | null;
};

/** A casual P9 game's bars: the stored rating number and, when the process knows the member's pool, "provisional". */
export type CasualSeatRatings = Partial<Record<"w" | "b", { provisional: boolean }>>;

/**
 * P9 casual games (a pair at its daily cap, a casual challenge): the bars keep the rating stored at creation (what the
 * match card showed) and get the pool's provisional mark when the rating cache knows the member, as rated games do
 * (plan §4.9 "1184?"; verify-2 UI #5: "1500?" on the match card, "1500" on the board). Null for anything else.
 */
export function casualSeatRatingsOf(r: LiveGameRecord, fallback?: RatingFallback): CasualSeatRatings | null {
  if (r.rated || r.meta?.source === undefined || !fallback?.known) return null;
  const pool = poolOfRecord(r);
  if (!pool) return null;
  const out: CasualSeatRatings = {};
  for (const side of ["w", "b"] as const) {
    const p = side === "w" ? r.white : r.black;
    const v = p ? fallback.known(p.ref, pool) : null;
    if (v) out[side] = { provisional: isProvisional(v.games) };
  }
  return out;
}

/**
 * P9 (phase-09 plan 8.5, 8.6, 8.8): the rating context of a live rated game, from the session load's lateral (exact
 * rows), else the fallback (rating cache / token claim / defaults). Null for casual games, games of an unrated pool,
 * and seats without a member. The pre-game values are inflated for idle time up to the game's start (the queue game's
 * `notBefore`, else its `startedAt`).
 */
export function sessionRatingOfRecord(r: LiveGameRecord, fallback?: RatingFallback): SessionRating | null {
  if (!r.rated || !r.white || !r.black) return null;
  const pool = poolOfRecord(r);
  if (!pool) return null;
  const startAt = r.meta?.notBefore ?? r.startedAt?.getTime() ?? r.createdAt.getTime();
  const valueOf = (row: NonNullable<LiveGameRecord["ratings"]>["w"] | undefined, ref: string): PoolRating =>
    row ? ratingOfRow(row) : (fallback?.(ref, pool, r.ratings != null) ?? defaultRating());
  return sessionRatingOf({
    pool,
    ...(fallback?.legendPool ? { legendPool: fallback.legendPool } : {}),
    startFen: r.startingFen,
    startAt,
    w: ratedSideOf(r.white.userId, r.white.ref, valueOf(r.ratings?.w, r.white.ref), startAt),
    b: ratedSideOf(r.black.userId, r.black.ref, valueOf(r.ratings?.b, r.black.ref), startAt),
  });
}

/** The game-core create input of a DB row (plain data; no I/O). Exported for WP-D part 2's boot restore. */
export function createInputOf(
  r: LiveGameRecord,
  rematchOfRef: string | null = null,
  rating: SessionRating | null = null,
  casual: CasualSeatRatings | null = null,
): CreateGameInput | null {
  const mode = r.mode ?? "FRIEND"; // rows the backfill never reached read as friend games (game-core snapshotOf)
  if (mode !== "FRIEND" && mode !== "ONLINE" && mode !== "TOURNAMENT") return null; // bot games never use the socket
  const timed = r.timeClass !== "UNTIMED" && r.initialTimeSeconds > 0;
  const meta = r.meta;
  const prefixSan = meta?.prefixSan ?? [];
  const startPly = r.startPly;
  const { seats } = seatsOf(r);
  const source = meta?.source;
  // P9 games (phase-09 plan 7.3, 8.2.6, 8.8): the pool rating and "provisional" in PlayerView, the rated/casual
  // header, the queue game's start time and join deadline, and the stakes. Games without `meta.source` (every game
  // created before P9, every game with play-hub-v3 off) get none of it and behave exactly as in P2.
  const p9: Partial<CreateGameInput> = {};
  if (source !== undefined) {
    p9.source = source;
    if (meta?.notBefore !== undefined) {
      p9.notBefore = meta.notBefore;
      if (r.phaseEndsAt && (r.phase === "WAITING" || r.phase === null)) p9.joinDeadline = r.phaseEndsAt.getTime();
    }
    if (rating) {
      for (const side of ["w", "b"] as const) {
        const pre = rating[side].pre;
        seats[side] = { ...seats[side], rating: Math.round(pre.rating), provisional: isProvisional(pre.games) };
      }
      p9.stakes = stakesOf(rating);
    } else {
      for (const side of ["w", "b"] as const) {
        const c = casual?.[side];
        if (c && seats[side].rating !== null) seats[side] = { ...seats[side], provisional: c.provisional };
      }
      p9.stakes = null;
    }
  }
  return {
    ref: r.ref,
    mode,
    rated: r.rated,
    tc: timed ? { initialMs: r.initialTimeSeconds * 1000, incrementMs: r.incrementSeconds * 1000 } : null,
    startFen: r.startingFen,
    studySeconds: r.studySeconds,
    startKind:
      r.chessPositionId != null || (source !== undefined && meta?.position)
        ? "position"
        : r.openingId != null
          ? "opening"
          : "initial",
    headerLeft: meta?.header ?? "",
    position: meta?.position ? { ...meta.position, sideToMove: sideToMove(r.startingFen) } : null,
    prefix: {
      sans: prefixSan.join(" "),
      startMoveNo: meta?.prefixStartMoveNo ?? 1,
      startsBlack: prefixSan.length > 0 && (startPly - prefixSan.length) % 2 === 1,
    },
    seats,
    rematchOf: rematchOfRef ?? r.rematchOfRef ?? null,
    createdAt: r.createdAt.getTime(),
    ...p9,
    ...(staleAtOf(r) !== null ? { staleAt: staleAtOf(r)! } : {}),
    ...(friendSideOf(r) ? { friendSide: friendSideOf(r)! } : {}),
  };
}

const ms = (d: Date | null): number | null => (d ? d.getTime() : null);

/**
 * Builds the in-memory game of a DB row:
 * - WAITING_FOR_OPPONENT, or IN_PROGRESS with no progress → a fresh `waiting` game;
 * - IN_PROGRESS with progress → restored by replay, frozen until both players attach (or the resume wait);
 * - COMPLETED / ABORTED → an `ended` game with the stored result;
 * - CANCELLED / EXPIRED, bot games → refused.
 */
export function buildServerGame(
  r: LiveGameRecord,
  now: number,
  resumeMaxWaitMs: number,
  rematchOfRef: string | null = null,
  ratingFallback?: RatingFallback,
): BuildResult {
  const live = r.status === "IN_PROGRESS" || r.status === "WAITING_FOR_OPPONENT";
  const rating = live ? sessionRatingOfRecord(r, ratingFallback) : null;
  const input = createInputOf(r, rematchOfRef, rating, live ? casualSeatRatingsOf(r, ratingFallback) : null);
  if (!input) return { ok: false, code: "forbidden", reason: "not_live_mode" };
  const { userIds } = seatsOf(r);
  const ids: SessionIds = {
    dbId: r.id,
    userIds,
    // P12: `slug` marks an engine arena (the runtime's); a legacy arena has none.
    tournament: r.tournament
      ? { ref: r.tournament.ref, name: r.tournament.name, ...(r.tournament.slug ? { slug: r.tournament.slug } : {}) }
      : null,
    rating,
  };
  const moves = splitMoves(r.moves);
  const initialMs = input.tc?.initialMs ?? 0;
  const clocks = {
    w: r.whiteTimeMs ?? initialMs,
    b: r.blackTimeMs ?? initialMs,
  };

  if (r.status === "CANCELLED" || r.status === "EXPIRED") return { ok: false, code: "not_found", reason: "closed" };

  if (r.status === "COMPLETED" || r.status === "ABORTED") {
    const method = endMethodFromDb(r.endMethod as DbEndMethod | null) ?? (r.status === "ABORTED" ? "aborted" : null);
    if (!method) return { ok: false, code: "not_found", reason: "no_end_method" };
    const endedAt = ms(r.completedAt) ?? ms(r.lastMoveAt) ?? now;
    const progress: RestoreProgress = {
      moves,
      clocksMs: r.moveClocksMs,
      phase: "ended",
      phaseEndsAt: null,
      clocks: { ...clocks, run: null },
      savedAt: endedAt,
      startedAt: ms(r.startedAt),
    };
    const restored = restoreGame(input, progress, now, resumeMaxWaitMs);
    const base = restored.ok ? restored.state : createGame(input, now);
    const abortedBy = method === "aborted" ? (r.meta?.abortedBy ?? null) : null;
    const state: ServerGame = {
      ...base,
      phase: "ended",
      frozen: null,
      clocks: { ...clocks, run: null, at: endedAt },
      abortedBy,
      result: {
        winner: winnerFromOutcome(r.outcome),
        method,
        ply: base.startPly + base.moves.length,
        endedAt,
        ...(abortedBy ? { abortedBy } : {}),
      },
      stats: {
        drawOffers: r.meta?.drawOffers ?? { w: 0, b: 0 },
        premoves: r.meta?.premoves ?? { w: 0, b: 0 },
      },
    };
    return { ok: true, state, ids, restored: false };
  }

  const phase = r.phase ? (PHASE_FROM_DB[r.phase] ?? "waiting") : "waiting";
  const hasProgress = moves.length > 0 || phase === "study" || phase === "first_move" || phase === "playing";
  if (r.status === "WAITING_FOR_OPPONENT" || !hasProgress) {
    return { ok: true, state: createGame(input, now), ids, restored: false };
  }

  // A live game whose session is gone (process restart without a journal): replay from the start FEN, frozen.
  const savedAt = ms(r.lastMoveAt) ?? ms(r.startedAt) ?? now;
  const first = sideToMove(r.startingFen);
  const toMove: Side = moves.length % 2 === 0 ? first : first === "w" ? "b" : "w";
  const run: Side | null = phase === "playing" && input.tc ? (r.clockRunning ?? toMove) : null;
  const progress: RestoreProgress = {
    moves,
    clocksMs: r.moveClocksMs,
    phase: phase === "ended" ? "playing" : phase,
    phaseEndsAt: ms(r.phaseEndsAt),
    clocks: { ...clocks, run },
    drawOffer: null,
    savedAt,
    startedAt: ms(r.startedAt),
  };
  const restored = restoreGame(input, progress, now, resumeMaxWaitMs);
  if (!restored.ok) return { ok: false, code: "internal", reason: `corrupt_at_${restored.index}` };
  return { ok: true, state: restored.state, ids, restored: true };
}

export interface RegistryDeps extends SessionDeps {
  /** Notified when a session leaves memory (socket index cleanup). */
  onEvict?(ref: string): void;
  /** P9 (FIX-3): notified when a NEW session enters memory (any path: load, restore, rematch, queue). */
  onAdopted?(session: LiveSession): void;
  /** P9: the rating cache (a rated row's missing side; members' ids learnt from loads). */
  ratings?: RatingCache;
  /** P9: the legend pool of this process (default LEGEND_POOL; tests inject one built from real rows). */
  legendPool?: readonly LegendPoolEntry[];
}

export type OpenResult = { ok: true; session: LiveSession } | { ok: false; code: SocketErrorCode };

export class SessionRegistry {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly loading = new Map<string, Promise<OpenResult>>();
  /** child ref → parent ref for rematches made by this process (GameState.rematchOf; the row has only the id). */
  private readonly rematchParents = new Map<string, string>();
  private sweepHandle: ReturnType<typeof setInterval> | null = null;
  /** No new sessions during a drain (plan 7.4.4 `game:join` → `draining`). */
  draining = false;
  /** Pending boot restore: `open()` waits for it (see the header). */
  private gate: Promise<unknown> | null = null;
  /**
   * Games whose DB load failed during the boot restore while a journal file held their plies (FIX-A): the first
   * successful load hands the row to this handler (the restore's own build: the longer move list wins) instead of
   * building the session from the row alone, which would rewrite the journal from the shorter state.
   */
  private readonly deferred = new Map<string, (record: LiveGameRecord) => Promise<OpenResult | null>>();

  private readonly sessionDeps: SessionDeps;
  /** P12 (phase-12 plan §3.4): per-game listeners (the arena's top board and live count subscribe by ref). */
  private readonly moveListeners = new Map<string, Set<(session: LiveSession) => void>>();
  private readonly endListeners = new Map<string, Set<(session: LiveSession) => void>>();

  /** fix-r13: when each game's row was last read (load or seat refresh). */
  private readonly seatReadAt = new Map<string, number>();

  constructor(private readonly deps: RegistryDeps) {
    this.sessionDeps = {
      ...deps,
      onRematchCreated: (session, newRef) => {
        this.noteRematch(newRef, session.ref);
        deps.onRematchCreated?.(session, newRef);
      },
      onMoved: (session) => {
        deps.onMoved?.(session);
        this.notify(this.moveListeners.get(session.ref), session);
      },
      onEnded: (session) => {
        deps.onEnded?.(session);
        const listeners = this.endListeners.get(session.ref);
        this.endListeners.delete(session.ref);
        this.moveListeners.delete(session.ref);
        this.notify(listeners, session);
      },
    };
  }

  private notify(listeners: Set<(session: LiveSession) => void> | undefined, session: LiveSession): void {
    if (!listeners) return;
    for (const fn of [...listeners]) {
      try {
        fn(session);
      } catch (error) {
        this.deps.log.error("game listener failed", { game: session.ref }, error);
      }
    }
  }

  private listen(map: Map<string, Set<(session: LiveSession) => void>>, ref: string, fn: (session: LiveSession) => void): () => void {
    let set = map.get(ref);
    if (!set) {
      set = new Set();
      map.set(ref, set);
    }
    set.add(fn);
    return () => {
      const current = map.get(ref);
      if (!current) return;
      current.delete(fn);
      if (current.size === 0) map.delete(ref);
    };
  }

  /** P12: `fn` after every applied ply of game `ref` (until it ends or leaves memory). Returns the unsubscribe. */
  onGameMove(ref: string, fn: (session: LiveSession) => void): () => void {
    return this.listen(this.moveListeners, ref, fn);
  }

  /** P12: `fn` once, when game `ref` reaches `ended` in memory. Returns the unsubscribe. */
  onGameEnded(ref: string, fn: (session: LiveSession) => void): () => void {
    return this.listen(this.endListeners, ref, fn);
  }

  get(ref: string): LiveSession | undefined {
    return this.sessions.get(ref);
  }

  all(): IterableIterator<LiveSession> {
    return this.sessions.values();
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Holds every `open()` until `until` settles (the boot restore). */
  setGate(until: Promise<unknown>): void {
    const gate = until.then(
      () => undefined,
      () => undefined,
    );
    this.gate = gate;
    void gate.then(() => {
      if (this.gate === gate) this.gate = null;
    });
  }

  /** The session of `ref`, loading it from the DB once (concurrent callers share the load). */
  open(ref: string): Promise<OpenResult> {
    if (this.gate) return this.gate.then(() => this.open(ref));
    const existing = this.sessions.get(ref);
    if (existing) return Promise.resolve({ ok: true, session: existing });
    if (this.draining) return Promise.resolve({ ok: false, code: "draining" });
    const pending = this.loading.get(ref);
    if (pending) return pending;
    const load = this.load(ref).finally(() => this.loading.delete(ref));
    this.loading.set(ref, load);
    return load;
  }

  /** See `deferred`. The handler runs once, on the first load of `ref` that reaches the DB. */
  deferRestore(ref: string, handler: (record: LiveGameRecord) => Promise<OpenResult | null>): void {
    this.deferred.set(ref, handler);
  }

  /** Refs whose restore waits for the DB (journal cleanup keeps their files). */
  deferredRefs(): string[] {
    return [...this.deferred.keys()];
  }

  private async load(ref: string): Promise<OpenResult> {
    const record = await this.deps.persistence.load(ref);
    this.seatReadAt.set(ref, this.deps.now());
    const again = this.sessions.get(ref);
    if (again) return { ok: true, session: again };
    if (!record) {
      this.deferred.delete(ref);
      return { ok: false, code: "not_found" };
    }
    const deferred = this.deferred.get(ref);
    if (deferred) {
      this.deferred.delete(ref);
      const restored = await deferred(record);
      if (restored) return restored;
      const adopted = this.sessions.get(ref);
      if (adopted) return { ok: true, session: adopted };
    }
    this.learn(record);
    const built = buildServerGame(
      record,
      this.deps.now(),
      this.deps.timing.machine.resumeMaxWaitMs,
      this.rematchParents.get(ref) ?? null,
      this.ratingFallback(),
    );
    if (!built.ok) {
      if (built.code === "internal") {
        this.deps.metrics.count("ws.restore", { result: "corrupt" });
        this.deps.log.error("restore from the DB row failed", { game: ref, reason: built.reason });
      }
      return { ok: false, code: built.code };
    }
    if (built.restored) this.deps.metrics.count("ws.restore", { result: "db" });
    const session = this.adopt(built.state, built.ids);
    return { ok: true, session };
  }

  /** P9: the rating cache as a session's fallback for a side without a row (undefined without a cache). */
  ratingFallback(): RatingFallback | undefined {
    const cache = this.deps.ratings;
    if (!cache) return undefined;
    const fallback: RatingFallback = (userRef, pool, noRow) => {
      if (noRow) cache.noRow(userRef, pool, this.deps.now());
      return cache.get(userRef, pool);
    };
    fallback.known = (userRef, pool) => cache.peek(userRef, pool);
    if (this.deps.legendPool) fallback.legendPool = this.deps.legendPool;
    return fallback;
  }

  /** P9: a loaded row teaches the cache the members' ids and, for rated games, their exact pool rows. */
  learn(record: LiveGameRecord): void {
    const cache = this.deps.ratings;
    if (!cache) return;
    const at = this.deps.now();
    for (const side of ["w", "b"] as const) {
      const p = side === "w" ? record.white : record.black;
      if (!p) continue;
      cache.learnUser(p.ref, p.userId, p.avatarUrl);
      const row = record.ratings?.[side];
      if (row && record.ratings) cache.set(p.ref, record.ratings.pool, ratingOfRow(row), at);
      else if (record.ratings) cache.noRow(p.ref, record.ratings.pool, at);
    }
  }

  /** Puts a built game in memory (also used by the boot restore). */
  adopt(state: ServerGame, ids: SessionIds): LiveSession {
    const existing = this.sessions.get(state.ref);
    if (existing) return existing;
    const session = new LiveSession(state, ids, this.sessionDeps);
    if (this.draining) session.dispatch({ type: "freeze", reason: "drain" });
    this.sessions.set(state.ref, session);
    this.deps.onAdopted?.(session);
    return session;
  }

  /**
   * A user who is not seated asks to join a `waiting` game with an empty seat: the friend may have joined through
   * the web (`POST /api/chess/join`) after this session was loaded. Re-reads the row (one query) and adopts its
   * seats. Returns the user's side, or null.
   */
  async refreshSeats(session: LiveSession, userRef: string): Promise<Side | null> {
    const side = session.sideOf(userRef);
    if (side) return side;
    const s = session.state;
    if (s.phase !== "waiting" || (s.seats.w.ref && s.seats.b.ref)) return null;
    const record = await this.deps.persistence.load(session.ref);
    if (!record || session.isDestroyed) return null;
    const { seats, userIds } = seatsOf(record);
    if (session.state.phase === "waiting") session.updateSeats(seats, userIds, staleAtOf(record));
    return session.sideOf(userRef);
  }

  /**
   * fix-r13 item 3 (staging 6707e9a3: the friend joined through the web while the creator's page was open, never
   * connected, and the creator kept seeing "Not joined yet" and a Cancel Challenge the server refused): a seated player
   * joining a `waiting` game with an empty seat re-reads the row (one query) and adopts the seats, so their screen
   * names the friend who joined.
   */
  async refreshEmptySeat(session: LiveSession, force = false): Promise<boolean> {
    const s = session.state;
    if (s.phase !== "waiting" || (s.seats.w.ref && s.seats.b.ref)) return false;
    // At most one re-read per SEAT_REFRESH_MS per game (a rejoin storm, or a join right after the load, reads nothing).
    // fix-r14: the web's own word that the game changed (`games:changed` after a legacy join) always reads.
    const now = this.deps.now();
    if (!force && now - (this.seatReadAt.get(session.ref) ?? 0) < SEAT_REFRESH_MS) return false;
    this.seatReadAt.set(session.ref, now);
    const record = await this.deps.persistence.load(session.ref);
    if (!record || session.isDestroyed) return false;
    const { seats, userIds } = seatsOf(record);
    if (session.state.phase !== "waiting") return false;
    session.updateSeats(seats, userIds, staleAtOf(record));
    return Boolean(session.state.seats.w.ref && session.state.seats.b.ref);
  }

  /** Remembers the parent of a rematch created by this process. */
  noteRematch(childRef: string, parentRef: string): void {
    this.rematchParents.set(childRef, parentRef);
  }

  evict(ref: string): void {
    // fix-r14 item 2: a game that leaves memory before it ended is the stale sweep's again (it skipped it while held):
    // the joined friend game at its cancel time, anything else soon (one query then).
    const leaving = this.sessions.get(ref);
    if (leaving && leaving.state.phase !== "ended") this.deps.persistence.staleWatch?.(leaving.state.staleAt ?? this.deps.now());
    this.seatReadAt.delete(ref);
    const session = this.sessions.get(ref);
    if (!session) return;
    this.sessions.delete(ref);
    this.rematchParents.delete(ref);
    this.moveListeners.delete(ref);
    this.endListeners.delete(ref);
    session.destroy();
    this.deps.persistence.forget?.(ref);
    this.deps.onEvict?.(ref);
  }

  /** One eviction pass (memory only). */
  sweep(now = this.deps.now()): number {
    const { postGameRetentionMs, waitingRetentionMs } = this.deps.timing;
    let evicted = 0;
    for (const session of [...this.sessions.values()]) {
      const s = session.state;
      const anyPlayer = session.hasPlayerSockets();
      let drop = false;
      if (s.phase === "ended") {
        const rematchOpen = s.rematch !== null;
        // Never while the finish is still being written: the row is still IN_PROGRESS, so a later join would
        // rebuild a live game from it and the new session's journal would overwrite the `end` line (FIX-A).
        drop =
          !rematchOpen &&
          !session.endPending &&
          (!anyPlayer || now - (session.endedAt ?? now) >= postGameRetentionMs);
      } else if (s.phase === "waiting") {
        drop = !anyPlayer && now - session.lastActivityAt >= waitingRetentionMs;
      }
      if (drop) {
        this.evict(session.ref);
        evicted++;
      }
    }
    return evicted;
  }

  start(): void {
    if (this.sweepHandle) return;
    this.sweepHandle = setInterval(() => this.sweep(), this.deps.timing.evictEveryMs);
    this.sweepHandle.unref?.();
  }

  stop(): void {
    if (this.sweepHandle) clearInterval(this.sweepHandle);
    this.sweepHandle = null;
  }

  /** `live:list` (plan 7.4.4): watchable games in `playing`, by average rating then spectators, ≤ 20, from memory. */
  liveCards(timeClass?: LiveTimeClass): LiveGameCard[] {
    const cards: (LiveGameCard & { avg: number })[] = [];
    for (const session of this.sessions.values()) {
      const s = session.state;
      if (s.phase !== "playing" || s.frozen) continue;
      const pool = s.timeClass === "classical" ? "rapid" : s.timeClass;
      if (timeClass && pool !== timeClass) continue;
      const tc = s.tc ? { initialSeconds: s.tc.initialMs / 1000, incrementSeconds: s.tc.incrementMs / 1000 } : null;
      const wr = s.seats.w.rating;
      const br = s.seats.b.rating;
      const rated = [wr, br].filter((x): x is number => x !== null);
      cards.push({
        ref: s.ref,
        mode: s.mode,
        timeClass: s.timeClass,
        tcLabel: tcLabel(tc).slice(0, 12),
        white: { name: s.seats.w.name.slice(0, 40), rating: wr },
        black: { name: s.seats.b.name.slice(0, 40), rating: br },
        ply: s.startPly + s.moves.length,
        spectators: session.spectators.count,
        startedAt: s.startedAt ?? s.createdAt,
        avg: rated.length ? rated.reduce((a, b) => a + b, 0) / rated.length : 0,
      });
    }
    cards.sort((a, b) => b.avg - a.avg || b.spectators - a.spectators);
    return cards.slice(0, LIVE_LIST_MAX).map((card) => {
      const { avg, ...wire } = card;
      void avg;
      return wire;
    });
  }

  /** Every session (drain, shutdown). */
  destroyAll(): void {
    this.stop();
    for (const session of this.sessions.values()) session.destroy();
    this.sessions.clear();
  }
}
