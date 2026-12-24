// The socket's standings mirror of one running arena (phase-12 plan §8.5, D12-13): EVERY participant (≤ 256 rows ×
// ≈ 80 B) in memory, ordered by DOM `compareStanding` (score DESC, gamesPlayed ASC, joinOrder ASC), so ranks, the
// standings deltas, the top-board choice, GameState.tournament.place, game:result's ranks and the pairer's colour
// counts and last opponents need no query.
//
// - Load: one direct read (`@repo/db/tournaments` loadParticipants, role replay_realtime) at the T−5 timer, the start,
//   or the boot of an ACTIVE arena: at most once per arena per process, plus the reloads below.
// - Joins and leaves after the load arrive through the socket's own `/internal/emit` pipeline
//   (`tournament:player_joined` carries `joinOrder`); while the load is in flight they are buffered and applied after
//   it, de-duplicated by ref (the loaded row wins).
// - Finishes: the finish statement returns the arena's new `standingsVersion` and the two participant rows. They are
//   applied in version order: N+1 after N; a block that skips a version waits `gapWaitMs` (300 ms) for the missing one
//   (two finishes can commit out of order on two pool connections), then the mirror reloads from the DB instead of
//   guessing (`ws.tournament.mirror_reload{reason=gap}`, `ws.tournament.delta_reordered` when the wait helped). Each
//   apply emits `tournament:standings_delta { version, of, rows }` with the two rows' new ranks and `prevRank`.
// - A lost finish response (`finished: false` for a tournament game) reloads and emits a delta for that game's players.
import type { StandingRow } from "@repo/contracts/http/tournaments";
import { tournamentSpan } from "./spans";
import type { ParticipantRecord, ParticipantsLoad } from "@repo/db/tournaments";
import type { ScoredParticipantRow, TournamentScore } from "@repo/db/live";
import { DELETED_PLAYER_NAME, compareStanding } from "@repo/domain/tournaments";
import type { Logger, Metrics } from "../ports";
import type { Clock, TimerHandle } from "./TournamentScheduler";

/** One mirrored participant. */
export interface MirrorRow {
  /** userRef, or `pid:<participant id>` for a deleted account. */
  key: string;
  userRef: string | null;
  userId: bigint | null;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  rating: number | null;
  joinOrder: number | null;
  score: number;
  games: number;
  w: number;
  d: number;
  l: number;
  streak: number;
  fire: boolean;
  whiteCount: number;
  blackCount: number;
  lastOpponentRef: string | null;
}

/** A join learnt from `tournament:player_joined` (PersonLite + joinOrder). */
export interface JoinedPlayer {
  ref: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  rating: number | null;
  joinOrder: number;
}

export interface StandingsDelta {
  version: number;
  of: number;
  rows: StandingRow[];
}

export interface MirrorDeps {
  clock: Clock;
  /** The arena's participants and version (one statement). */
  load(): Promise<ParticipantsLoad>;
  /** One participant by ref (a searcher the mirror does not know: a lost join emit). */
  loadOne(userRef: string): Promise<ParticipantsLoad>;
  /** `tournament:standings_delta` to the room. */
  onDelta(delta: StandingsDelta): void;
  gapWaitMs: number;
  metrics: Metrics;
  log: Logger;
}

export function initialsOf(name: string): string {
  const parts = name
    .replace(/[^\p{L}\p{N}\s_-]/gu, " ")
    .split(/[\s_-]+/)
    .filter(Boolean);
  const letters = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? "?").slice(0, 2);
  return letters.toUpperCase().slice(0, 3) || "?";
}

/** The public name of a participant row: the member's name, else their handle, else the snapshot of a deleted one. */
export function displayNameOf(r: Pick<ParticipantRecord, "userId" | "name" | "username" | "displayName">): string {
  if (r.userId === null) return (r.displayName ?? DELETED_PLAYER_NAME).slice(0, 40);
  return (r.name || r.username || r.displayName || "Player").slice(0, 40);
}

export function rowOf(r: ParticipantRecord): MirrorRow {
  return {
    key: r.userRef ?? `pid:${r.participantId}`,
    userRef: r.userRef,
    userId: r.userId,
    username: r.username,
    displayName: displayNameOf(r),
    avatarUrl: r.avatarUrl,
    rating: r.ratingAtJoin,
    joinOrder: r.joinOrder,
    score: r.score,
    games: r.games,
    w: r.w,
    d: r.d,
    l: r.l,
    streak: r.streak,
    fire: r.fire,
    whiteCount: r.whiteCount,
    blackCount: r.blackCount,
    lastOpponentRef: r.lastOpponentRef,
  };
}

const rankKey = (r: MirrorRow) => ({ score: r.score, gamesPlayed: r.games, joinOrder: r.joinOrder });

type Pending =
  | { kind: "join"; player: JoinedPlayer }
  | { kind: "leave"; ref: string }
  | { kind: "score"; score: TournamentScore; resolve: (ranks: Map<string, number> | null) => void };

export class StandingsMirror {
  private rows: MirrorRow[] = [];
  private readonly byKey = new Map<string, MirrorRow>();
  private ranks = new Map<string, number>();
  private loaded = false;
  private loading: Promise<void> | null = null;
  /** True only while the load statement is in flight (events meanwhile are buffered). */
  private reading = false;
  /** Events that arrived while a load was in flight (applied after it). */
  private buffered: Pending[] = [];
  /** The last finish version applied (or loaded). */
  private lastApplied = 0;
  /** Finish blocks waiting for a missing earlier version. */
  private readonly held = new Map<
    number,
    { score: TournamentScore; resolve: (ranks: Map<string, number> | null) => void; waited: boolean }
  >();
  private gapTimer: TimerHandle | null = null;
  private destroyed = false;
  /** fix-r16 item 1: the arena's visibility as the last read saw it (null: not read yet). */
  private inviteOnly: boolean | null = null;

  constructor(private readonly deps: MirrorDeps) {}

  /** fix-r16 item 1: true for an invite-only arena, false for a public one, null before the first read. */
  get inviteOnlyArena(): boolean | null {
    return this.inviteOnly;
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  get version(): number {
    return this.lastApplied;
  }

  get size(): number {
    return this.rows.length;
  }

  /** Every row in rank order (rank = index + 1). */
  list(): readonly MirrorRow[] {
    return this.rows;
  }

  row(userRef: string): MirrorRow | null {
    return this.byKey.get(userRef) ?? null;
  }

  has(userRef: string): boolean {
    return this.byKey.has(userRef);
  }

  rankOf(userRef: string | null): number | null {
    return userRef ? (this.ranks.get(userRef) ?? null) : null;
  }

  /** The member's users.id when the mirror knows it (loaded rows; joins learn it from their first game). */
  learnUserId(userRef: string, userId: bigint): void {
    const r = this.byKey.get(userRef);
    if (r && r.userId === null) r.userId = userId;
  }

  /** Loads once; concurrent callers share the read. */
  ensureLoaded(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    return this.reload("load");
  }

  /** One statement: every participant and the version. Events arriving meanwhile are buffered. */
  reload(reason: "load" | "gap" | "lost_finish" | "resync"): Promise<void> {
    if (this.loading) return this.loading;
    const started = this.deps.clock.now();
    const run = (async () => {
      let out: ParticipantsLoad;
      this.reading = true;
      try {
        out = await tournamentSpan("tournament.mirror.load", { reason }, () => this.deps.load());
      } catch (error) {
        this.reading = false;
        this.deps.log.warn("standings mirror load failed", { reason, err: error instanceof Error ? error.name : "unknown" });
        throw error;
      }
      this.reading = false;
      if (this.destroyed) return;
      if (reason !== "load") this.deps.metrics.count("ws.tournament.mirror_reload", { reason });
      this.deps.metrics.sample("ws.tournament.mirror_load_ms", this.deps.clock.now() - started);
      this.replaceAll(out);
      this.loaded = true;
      const buffered = this.buffered;
      this.buffered = [];
      for (const p of buffered) {
        if (p.kind === "join") this.applyJoin(p.player);
        else if (p.kind === "leave") this.applyLeave(p.ref);
        else this.enqueueScore(p.score, p.resolve);
      }
      // Held blocks the reload already covers resolve with the current ranks.
      for (const [v, h] of [...this.held]) {
        if (v <= this.lastApplied) {
          this.held.delete(v);
          h.resolve(this.ranks);
        }
      }
      this.drainHeld();
    })().finally(() => {
      this.loading = null;
    });
    this.loading = run;
    return run;
  }

  /**
   * fix-r16 item 1: whether `userRef` may watch the arena's room. A public arena: everyone. An invite-only one: its
   * participants and admins only (features/tournaments/access.ts on the web is the same rule). At most one read, when
   * the visibility is not known yet or the viewer is not a known participant of an invite-only arena.
   */
  async canWatch(userRef: string, admin: boolean): Promise<boolean> {
    if (this.inviteOnly === false || admin) return true;
    if (this.inviteOnly === true && this.byKey.has(userRef)) return true;
    const out = await this.deps.loadOne(userRef);
    this.inviteOnly = out.inviteOnly === true;
    if (!this.inviteOnly) return true;
    const rec = out.rows.find((r) => r.userRef === userRef);
    if (rec && this.loaded && !this.byKey.has(userRef)) this.insert(rowOf(rec));
    return rec !== undefined;
  }

  /** A participant the mirror does not know (lost emit): one read; true when they are a participant. */
  async learnParticipant(userRef: string): Promise<boolean> {
    if (this.byKey.has(userRef)) return true;
    const out = await this.deps.loadOne(userRef);
    const rec = out.rows.find((r) => r.userRef === userRef);
    if (!rec) return false;
    if (!this.byKey.has(userRef)) this.insert(rowOf(rec));
    return true;
  }

  /** `tournament:player_joined` (web TOU-4a → WS-3). */
  applyJoin(player: JoinedPlayer): void {
    if (this.reading || !this.loaded) {
      if (this.reading) this.buffered.push({ kind: "join", player });
      return;
    }
    if (this.byKey.has(player.ref)) return;
    this.insert({
      key: player.ref,
      userRef: player.ref,
      userId: null,
      username: player.username,
      displayName: player.displayName.slice(0, 40),
      avatarUrl: player.avatarUrl,
      rating: player.rating,
      joinOrder: player.joinOrder,
      score: 0,
      games: 0,
      w: 0,
      d: 0,
      l: 0,
      streak: 0,
      fire: false,
      whiteCount: 0,
      blackCount: 0,
      lastOpponentRef: null,
    });
  }

  /** `tournament:player_left` (TOU-4b, lobby only). */
  applyLeave(ref: string): void {
    if (this.reading) {
      this.buffered.push({ kind: "leave", ref });
      return;
    }
    const r = this.byKey.get(ref);
    if (!r) return;
    this.byKey.delete(ref);
    this.rows = this.rows.filter((x) => x !== r);
    this.reindex();
  }

  /**
   * A finish block: applied in version order (see the header). Resolves with the ranks after it (by key), or null
   * when the block could not be applied (the mirror is not loaded and its load failed).
   */
  applyScore(score: TournamentScore): Promise<Map<string, number> | null> {
    return new Promise((resolve) => {
      if (this.reading) {
        this.buffered.push({ kind: "score", score, resolve });
        return;
      }
      if (!this.loaded) {
        // First finish of an arena this process never loaded: load (which already contains this game), then answer.
        this.reload("load").then(
          () => resolve(this.ranks),
          () => resolve(null),
        );
        return;
      }
      this.enqueueScore(score, resolve);
    });
  }

  /**
   * The finish of a tournament game reported `finished: false` (its first attempt committed, the response was lost):
   * reload, and send a delta for that game's players at the version read.
   */
  async lostFinish(userRefs: readonly string[]): Promise<void> {
    const prev = new Map(userRefs.map((ref) => [ref, this.ranks.get(ref) ?? null]));
    await this.reload("lost_finish");
    this.emitFor(userRefs, prev, this.lastApplied);
  }

  /** The standing row of one mirrored participant at its current rank. */
  standingRow(r: MirrorRow, prevRank: number | null = null): StandingRow {
    return {
      rank: this.ranks.get(r.key) ?? this.rows.length,
      prevRank,
      player: {
        ref: r.userRef,
        username: r.username && /^[A-Za-z0-9_]{3,20}$/.test(r.username) ? r.username : null,
        displayName: r.displayName,
        initials: initialsOf(r.displayName),
        avatarUrl: r.avatarUrl && /^https?:\/\//.test(r.avatarUrl) && r.avatarUrl.length <= 500 ? r.avatarUrl : null,
        rating: r.rating,
      },
      games: r.games,
      score: r.score,
      w: r.w,
      d: r.d,
      l: r.l,
      streak: r.streak,
      fire: r.fire,
    };
  }

  destroy(): void {
    this.destroyed = true;
    if (this.gapTimer !== null) this.deps.clock.clearTimeout(this.gapTimer);
    this.gapTimer = null;
    for (const h of this.held.values()) h.resolve(null);
    this.held.clear();
    for (const p of this.buffered) if (p.kind === "score") p.resolve(null);
    this.buffered = [];
  }

  // ── internals ────────────────────────────────────────────────────────────────────────────────────────────────────
  private replaceAll(out: ParticipantsLoad): void {
    this.inviteOnly = out.inviteOnly === true;
    this.rows = out.rows.map(rowOf);
    this.byKey.clear();
    for (const r of this.rows) this.byKey.set(r.key, r);
    this.lastApplied = out.version ?? 0;
    this.reindex();
  }

  private insert(r: MirrorRow): void {
    this.byKey.set(r.key, r);
    this.rows.push(r);
    this.reindex();
  }

  private reindex(): void {
    this.rows.sort((a, b) => compareStanding(rankKey(a), rankKey(b)));
    this.ranks = new Map(this.rows.map((r, i) => [r.key, i + 1]));
  }

  private enqueueScore(score: TournamentScore, resolve: (ranks: Map<string, number> | null) => void): void {
    if (score.version <= this.lastApplied) {
      // Already in the loaded snapshot (a reload overtook it).
      resolve(this.ranks);
      return;
    }
    this.held.set(score.version, { score, resolve, waited: score.version > this.lastApplied + 1 });
    this.drainHeld();
  }

  private drainHeld(): void {
    for (;;) {
      const next = this.held.get(this.lastApplied + 1);
      if (!next) break;
      this.held.delete(this.lastApplied + 1);
      // It arrived before an earlier version and the wait put it back in order.
      if (next.waited) this.deps.metrics.count("ws.tournament.delta_reordered");
      this.apply(next.score);
      next.resolve(this.ranks);
    }
    if (this.held.size === 0) {
      if (this.gapTimer !== null) this.deps.clock.clearTimeout(this.gapTimer);
      this.gapTimer = null;
      return;
    }
    if (this.gapTimer === null) {
      this.gapTimer = this.deps.clock.setTimeout(() => {
        this.gapTimer = null;
        if (this.destroyed || this.held.size === 0) return;
        const refs = new Set<string>();
        for (const h of this.held.values()) for (const r of h.score.rows) {
          const row = this.keyOfUserId(r.userId);
          if (row) refs.add(row);
        }
        const prev = new Map([...refs].map((ref) => [ref, this.ranks.get(ref) ?? null]));
        this.reload("gap").then(
          () => this.emitFor([...refs], prev, this.lastApplied),
          () => undefined,
        );
      }, this.deps.gapWaitMs);
    }
  }

  private keyOfUserId(userId: bigint): string | null {
    for (const r of this.rows) if (r.userId === userId) return r.key;
    return null;
  }

  /** Replaces the scored rows, re-sorts, emits the delta. */
  private apply(score: TournamentScore): void {
    const changed: { key: string; prev: number | null }[] = [];
    let unknown = false;
    for (const s of score.rows) {
      const key = this.keyOfUserId(s.userId);
      const r = key ? this.byKey.get(key) : undefined;
      if (!r || !key) {
        unknown = true;
        continue;
      }
      changed.push({ key, prev: this.ranks.get(key) ?? null });
      this.patch(r, s);
    }
    this.lastApplied = score.version;
    this.reindex();
    if (unknown) {
      // A row the mirror cannot place (a participant it never learnt the id of): reload rather than guess.
      const prev = new Map(changed.map((c) => [c.key, c.prev]));
      void this.reload("gap").then(
        () => this.emitFor([...prev.keys()], prev, this.lastApplied),
        () => undefined,
      );
      return;
    }
    if (changed.length === 0) return;
    this.deps.onDelta({
      version: score.version,
      of: this.rows.length,
      rows: byRank(changed.map((c) => this.standingRow(this.byKey.get(c.key)!, c.prev))),
    });
  }

  private patch(r: MirrorRow, s: ScoredParticipantRow): void {
    r.score = s.score;
    r.games = s.games;
    r.w = s.w;
    r.d = s.d;
    r.l = s.l;
    r.streak = s.streak;
    r.fire = s.fire;
    r.whiteCount = s.whiteCount;
    r.blackCount = s.blackCount;
    if (s.joinOrder !== null) r.joinOrder = s.joinOrder;
    if (s.lastOpponentId !== null) {
      const opp = this.keyOfUserId(s.lastOpponentId);
      if (opp) r.lastOpponentRef = this.byKey.get(opp)?.userRef ?? null;
    }
  }

  private emitFor(keys: readonly string[], prev: Map<string, number | null>, version: number): void {
    const rows = keys
      .map((k) => this.byKey.get(k))
      .filter((r): r is MirrorRow => r !== undefined)
      .slice(0, 2)
      .map((r) => this.standingRow(r, prev.get(r.key) ?? null));
    if (rows.length === 0 || version < 1) return;
    this.deps.onDelta({ version, of: this.rows.length, rows: byRank(rows) });
  }
}

/** A delta's rows in their new rank order (best first), so the wire order is deterministic. */
function byRank(rows: StandingRow[]): StandingRow[] {
  return [...rows].sort((a, b) => a.rank - b.rank);
}
