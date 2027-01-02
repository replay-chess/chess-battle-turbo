// The arena tournament runtime of the socket server (phase-12 plan §7.5-7.8, §8.2-8.7, §8.12-8.13; D12-4…D12-6,
// D12-10, D12-11, D12-16; interface check D-E). One process holds every arena the web scheduled (INT-9: LOBBY within
// 7 days and ACTIVE), and for each: its timers (TournamentScheduler), its standings mirror (StandingsMirror), its search
// pool (TournamentPairer), its top board (TopBoard) and its live games.
//
// Writes: scoring is the finish statement's own clause (the socket gets the result in the same round trip);
// pairing, start, delay, cancel and finalize go through the web (`internalClient.ts`, kid `ws`). Reads: the
// participants once per arena (+ reloads). Searching costs no HTTP call and no query.
//
//   find_match   refused unless: the arena runs (status active, now < endsAt), no P11 notice covers `online`
//                (`maintenance`), the member is a participant (`not_participant`, after one read for a member the
//                mirror does not know), their newest token's `ent` is in the future (`not_member` + reason), and they
//                play no live game (`already_in_game` + gameRef). The newest search wins (D12-16): P9's queue search
//                and any other arena's search end (`queue:moved`, `tournament:search_ended { moved }`).
//   paired       INT-10 ok → the session is built from the returned record (no read), both players get
//                `tournament:paired` on their own user rooms (never the room: AS F-24), the room `game_started`.
//   finish       the outbox hands the statement's tournament block here: the mirror applies it in version order and
//                emits `standings_delta`; `game:result.tournament` carries both sides' points, fire and rank.
//   finalize     (a) at endsAt with no live game, (b) when the last game settles after endsAt, (c) forced at
//                endsAt + maxGameSec (games still running are not scored: the clause's guard).
import { type LiveGameRecordWire, type PairingRefusal, type ScheduleItem } from "@repo/contracts/internal/tournaments";
import type { TopBoardView } from "@repo/contracts/http/tournaments";
import type { AckError } from "@repo/contracts/socket/commands";
import type { GameResultTournament, GameTournamentInfo } from "@repo/contracts/socket/game";
import { ROOM } from "@repo/contracts/socket/rooms";
import type {
  SearchEndedReason,
  TournamentCancelReason,
  TournamentFindMatchOk,
  TournamentPlayerJoinedEvent,
  TournamentPlayerLeftEvent,
  TournamentWatchOk,
  TournamentUpdatedEvent,
} from "@repo/contracts/socket/tournament";
import { tournamentScoreOf, type FinishGameResult } from "@repo/db/live";
import { liveGameRecordFromWire, type ParticipantsLoad } from "@repo/db/tournaments";
import { slotAt } from "@repo/domain/tournaments";
import type { Viewer } from "@repo/game-core";
import type { Server, Socket } from "socket.io";
import type { EntitlementStore } from "../commands/context";
import type { Timing } from "../config/timing";
import type { LiveSession } from "../game/LiveSession";
import { buildServerGame, type SessionRegistry } from "../game/SessionRegistry";
import type { RatedPool, RatingCache } from "../game/ratingCache";
import type { Logger, Metrics } from "../ports";
import type { Matchmaker } from "../queue/Matchmaker";
import type { SocketData } from "../server/handshake";
import type { UserRooms } from "../server/rooms";
import { maintenanceGuard, noticeCovers, currentNotice } from "../system/notice";
import type { TournamentWeb } from "./internalClient";
import { StandingsMirror, initialsOf, type MirrorRow } from "./StandingsMirror";
import { TopBoard } from "./TopBoard";
import { TournamentPairer, type PlannedPair, type PoolEntry } from "./TournamentPairer";
import { TournamentScheduler, type Clock, type TimerHandle } from "./TournamentScheduler";

/** The socket's direct tournament reads (`@repo/db/tournaments`, role replay_realtime). */
export interface TournamentStore {
  loadParticipants(tournamentId: bigint): Promise<ParticipantsLoad>;
  loadParticipant(tournamentId: bigint, userRef: string): Promise<ParticipantsLoad>;
}

export interface RuntimeDeps {
  io: Server;
  registry: SessionRegistry;
  userRooms: UserRooms;
  ents: EntitlementStore;
  ratings: RatingCache;
  /** P9's queue (exclusivity, the P10 block sets); null without one. */
  queue: Matchmaker | null;
  web: TournamentWeb;
  /** null: no database (in-memory test servers): every participant check fails closed. */
  store: TournamentStore | null;
  timing: Timing;
  clock: Clock;
  random?: () => number;
  metrics: Metrics;
  log: Logger;
}

/** Per-user window of `find_match` (plan §7.6: 1 per 2 s per user), on top of P2's per-socket limiter. */
export const FIND_MATCH_USER_WINDOW_MS = 2_000;
/** Rolling samples kept for the `/internal/metrics` percentiles. */
const SAMPLE_WINDOW = 200;

interface LiveGame {
  ref: string;
  whiteRef: string;
  blackRef: string;
  startedAt: number;
  /** Still running in memory (not `ended`). */
  running: boolean;
  unsubscribe: (() => void)[];
}

interface Arena {
  item: ScheduleItem;
  id: bigint;
  slug: string;
  ref: string;
  status: "lobby" | "active";
  startsAt: number;
  endsAt: number | null;
  pool: RatedPool;
  mirror: StandingsMirror;
  pairer: TournamentPairer;
  topBoard: TopBoard;
  live: Map<string, LiveGame>;
  closed: boolean;
  finalizing: Promise<void> | null;
  starting: Promise<void> | null;
  /** INT-11a answered `noop` for a LOBBY arena: the next start attempt waits until then (never a hot loop). */
  startRetryAt: number | null;
  dropped: boolean;
  /** When a schedule item last reached this arena (WS-7 or a sync); a full sync never drops an arena touched after its
   * INT-9 read started (QA: resync-drops-new-arena). */
  touchedAt: number;
}

const ms = (iso: string | null): number | null => (iso ? Date.parse(iso) : null);

function poolOf(pool: ScheduleItem["pool"]): RatedPool {
  return pool === "bullet" ? "BULLET" : pool === "blitz" ? "BLITZ" : "RAPID";
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!);
}

export class TournamentRuntime {
  private readonly arenas = new Map<string, Arena>();
  private readonly byRef = new Map<string, string>();
  private readonly byId = new Map<string, string>();
  private readonly scheduler: TournamentScheduler;
  private readonly lastFind = new Map<string, number>();
  private readonly pairTickSamples: number[] = [];
  private readonly findSamples: number[] = [];
  private started: Promise<void> | null = null;
  private stopped = false;
  /** fix-r16 item 5: the next boot attempt after a refused schedule read (null: none pending). */
  private bootRetry: TimerHandle | null = null;

  constructor(private readonly deps: RuntimeDeps) {
    this.scheduler = new TournamentScheduler({
      clock: deps.clock,
      timing: deps.timing.tournament,
      metrics: deps.metrics,
      log: deps.log,
      handlers: {
        startingSoon: (slug) => void this.startingSoon(slug),
        start: (slug) => void this.startDue(slug),
        endingSoon: (slug) => this.endingSoon(slug),
        close: (slug) => this.close(slug),
        forcedFinalize: (slug) => {
          const a = this.arenas.get(slug);
          if (!a || a.dropped) return;
          deps.metrics.count("ws.tournament.finalize_forced");
          deps.log.warn("forced finalize: games still running are not scored", { slug, live: a.live.size });
          void this.finalize(a, true);
        },
      },
    });
  }

  // ── boot, schedule ──────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Boot: INT-9 (retried until it answers), every arena armed, the hourly re-sync started. Idempotent.
   * fix-r16 item 5: a permanent refusal (a 401 from a missing `ws` key) no longer leaves the engine idle until a
   * restart: it logs at error level and tries the boot again after 1, 2, 4 … minutes, capped at the re-sync interval.
   */
  start(): Promise<void> {
    if (this.started) return this.started;
    this.started = this.boot(0);
    return this.started;
  }

  private async boot(failures: number): Promise<void> {
    this.bootRetry = null;
    const readAt = this.deps.clock.now();
    const items = await this.retry("schedule", () => this.deps.web.schedule());
    if (this.stopped) return;
    if (!items) {
      const t = this.deps.timing.tournament;
      const delay = Math.min(t.resyncMs, t.retryMaxMs * 2 ** Math.min(failures, 16));
      this.deps.metrics.count("ws.tournament.boot_failed");
      this.deps.log.error("tournament runtime NOT started: the schedule read was refused; arenas will not start until it answers", {
        retryInMs: delay,
        failures: failures + 1,
      });
      this.bootRetry = this.deps.clock.setTimeout(() => void this.boot(failures + 1), delay);
      return;
    }
    this.sync(items, true, readAt);
    // Tournament games the boot restore brought back before the schedule was known.
    for (const session of this.deps.registry.all()) this.sessionAdopted(session);
    this.scheduler.startResync(() => void this.resync());
    this.deps.log.info("tournament runtime started", { arenas: this.arenas.size, afterFailures: failures });
  }

  /** The hourly re-sync (served from the web's Data Cache): replaces stale timers, drops arenas no longer listed. */
  async resync(): Promise<void> {
    try {
      const readAt = this.deps.clock.now();
      const items = await this.deps.web.schedule();
      if (!this.stopped) this.sync(items, true, readAt);
    } catch (error) {
      this.deps.log.warn("schedule re-sync failed", { err: error instanceof Error ? error.message : "unknown" });
    }
  }

  /**
   * WS-7 (`POST /internal/tournaments/schedule`): upserts each item, removes the `removed` slugs. Returns how many
   * arenas have armed timers.
   */
  upsert(items: readonly ScheduleItem[], removed: readonly { slug: string; reason: "cancelled" | "finalized" }[] = []): number {
    this.sync(items, false);
    for (const r of removed) {
      const a = this.arenas.get(r.slug);
      if (!a) continue;
      if (r.reason === "cancelled") this.cancelled(a, "admin");
      else this.ended(a, a.mirror.version);
    }
    return this.scheduler.armedCount();
  }

  /**
   * `full` (boot and re-sync): arenas INT-9 no longer lists are dropped, unless a WS-7 push reached them after the INT-9
   * read started at `readAt`: INT-9 is served from the web's Data Cache, so an arena an admin created while that read
   * was in flight (or before a stale entry was refreshed) is missing from it although it exists.
   */
  private sync(items: readonly ScheduleItem[], full: boolean, readAt = Number.POSITIVE_INFINITY): void {
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.slug);
      try {
        this.upsertOne(item);
      } catch (error) {
        this.deps.log.error("schedule item failed", { slug: item.slug }, error);
      }
    }
    if (!full) return;
    for (const a of [...this.arenas.values()]) {
      // Not listed any more: cancelled, finalized or deleted since (INT-9 lists every LOBBY ≤ 7 days and ACTIVE arena).
      if (seen.has(a.slug) || a.finalizing) continue;
      if (a.touchedAt >= readAt) continue;
      this.deps.log.warn("arena not in the schedule: dropped", { slug: a.slug });
      this.drop(a);
    }
  }

  private upsertOne(item: ScheduleItem): void {
    const startsAt = ms(item.startsAt)!;
    const endsAt = ms(item.endsAt);
    const existing = this.arenas.get(item.slug);
    if (existing) existing.touchedAt = this.deps.clock.now();
    if (!existing) {
      const a = this.create(item, startsAt, endsAt);
      if (a.status === "active") void a.mirror.ensureLoaded().catch(() => undefined);
      this.arm(a);
      return;
    }
    const a = existing;
    if (a.status === "active" && item.status === "lobby") {
      // A stale item (an older cached schedule): an arena never goes back to the lobby.
      this.deps.log.warn("stale schedule item ignored", { slug: item.slug });
      return;
    }
    const fields: TournamentUpdatedEvent["fields"] = [];
    if (item.name !== a.item.name) fields.push("name");
    if (item.maxParticipants !== a.item.maxParticipants) fields.push("cap");
    if (JSON.stringify(item.positions) !== JSON.stringify(a.item.positions)) fields.push("positions");
    const wasLobby = a.status === "lobby";
    const prevStartsAt = a.startsAt;
    const prevEndsAt = a.endsAt;
    a.item = item;
    if (startsAt !== a.startsAt) a.startRetryAt = null;
    a.startsAt = startsAt;
    a.endsAt = endsAt;
    if (wasLobby && item.status === "active") {
      // A host or admin start (TOU-9a, WS-7).
      a.status = "active";
      a.closed = false;
      this.emitStarted(a);
      void a.mirror.ensureLoaded().catch(() => undefined);
    } else if (item.status === "lobby" && startsAt !== prevStartsAt) {
      fields.push("startsAt");
    } else if (item.status === "active" && endsAt !== null && prevEndsAt !== null && endsAt < prevEndsAt) {
      // TOU-9b (the host ends the arena early): the banner at once.
      this.room(a, "tournament:ending_soon", { slug: a.slug, endsAt });
    }
    if (fields.length > 0) {
      this.room(a, "tournament:updated", { slug: a.slug, fields, ...(fields.includes("startsAt") ? { startsAt } : {}) });
    }
    this.arm(a);
  }

  private create(item: ScheduleItem, startsAt: number, endsAt: number | null): Arena {
    const { deps } = this;
    const id = BigInt(item.id);
    const slug = item.slug;
    const t = deps.timing.tournament;
    const arenaRef: { a: Arena | null } = { a: null };
    const mirror = new StandingsMirror({
      clock: deps.clock,
      gapWaitMs: t.gapWaitMs,
      metrics: deps.metrics,
      log: deps.log,
      load: () => (deps.store ? deps.store.loadParticipants(id) : Promise.resolve({ version: 0, participantCount: 0, rows: [] })),
      loadOne: (ref) =>
        deps.store ? deps.store.loadParticipant(id, ref) : Promise.resolve({ version: 0, participantCount: 0, rows: [] }),
      onDelta: (delta) => {
        const a = arenaRef.a;
        if (!a) return;
        this.room(a, "tournament:standings_delta", { slug, ...delta });
        a.topBoard.standingsChanged();
      },
    });
    const topBoard = new TopBoard({
      clock: deps.clock,
      minIntervalMs: t.topBoardMinMs,
      rankOf: (ref) => mirror.rankOf(ref),
      scoreOf: (ref) => mirror.row(ref)?.score ?? 0,
      build: (gameRef) => this.topBoardView(mirror, gameRef),
      emit: (view, movedAt) => {
        const a = arenaRef.a;
        if (!a) return;
        if (movedAt !== null) deps.metrics.sample("ws.tournament.top_board_lag_ms", deps.clock.now() - movedAt);
        this.room(a, "tournament:top_board", { ...view, slug, liveCount: this.liveCount(a) });
      },
    });
    const pairer = new TournamentPairer({
      slug,
      clock: deps.clock,
      timing: t,
      endsAt: () => arenaRef.a?.endsAt ?? null,
      paused: () => (noticeCovers(currentNotice(deps.io), "online") ? "maintenance" : null),
      pairings: (pairs) => deps.web.pairings(slug, pairs),
      culprits: (code, w, b) => this.culprits(arenaRef.a, code, w, b),
      onPaired: (pair, game) => {
        if (arenaRef.a) this.paired(arenaRef.a, pair, game);
      },
      onEnded: (entry, reason) => this.searchEnded(slug, entry.userRef, reason),
      random: deps.random ?? Math.random,
      metrics: {
        count: (name, tags, value) => deps.metrics.count(name, tags, value),
        sample: (name, value, tags) => {
          if (name === "ws.tournament.pair_tick_ms") this.push(this.pairTickSamples, value);
          deps.metrics.sample(name, value, tags);
        },
      },
      log: deps.log,
    });
    const a: Arena = {
      item,
      id,
      slug,
      ref: item.ref,
      status: item.status,
      startsAt,
      endsAt,
      pool: poolOf(item.pool),
      mirror,
      pairer,
      topBoard,
      live: new Map(),
      closed: false,
      finalizing: null,
      starting: null,
      startRetryAt: null,
      dropped: false,
      touchedAt: deps.clock.now(),
    };
    arenaRef.a = a;
    this.arenas.set(slug, a);
    this.byRef.set(item.ref, slug);
    this.byId.set(item.id, slug);
    return a;
  }

  private arm(a: Arena): void {
    const startsAt = a.status === "lobby" && a.startRetryAt !== null ? Math.max(a.startsAt, a.startRetryAt) : a.startsAt;
    this.scheduler.arm(a.slug, { status: a.status, startsAt, endsAt: a.endsAt, maxGameSec: a.item.maxGameSec });
  }

  private drop(a: Arena): void {
    if (a.dropped) return;
    a.dropped = true;
    this.scheduler.disarm(a.slug);
    a.pairer.stop();
    a.mirror.destroy();
    a.topBoard.destroy();
    for (const g of a.live.values()) for (const u of g.unsubscribe) u();
    a.live.clear();
    this.arenas.delete(a.slug);
    this.byRef.delete(a.ref);
    this.byId.delete(a.item.id);
  }

  // ── scheduler handlers ─────────────────────────────────────────────────────────────────────────────────────────
  private async startingSoon(slug: string): Promise<void> {
    const a = this.arenas.get(slug);
    if (!a || a.status !== "lobby") return;
    try {
      await a.mirror.ensureLoaded();
    } catch {
      return;
    }
    let n = 0;
    for (const r of a.mirror.list()) {
      if (!r.userRef) continue;
      this.deps.userRooms.emitToUser(r.userRef, "tournament:starting_soon", {
        slug,
        name: a.item.name,
        startsAt: a.startsAt,
        at: this.deps.clock.now(),
      });
      n++;
    }
    this.deps.metrics.count("ws.tournament.starting_soon", {}, n);
  }

  /** INT-11a at `startsAt` (retried until it answers). */
  private startDue(slug: string): Promise<void> {
    const a = this.arenas.get(slug);
    if (!a || a.status !== "lobby") return Promise.resolve();
    if (a.starting) return a.starting;
    a.starting = (async () => {
      const out = await this.retry("start", () => this.deps.web.start(slug, new Date(a.startsAt)), () => a.dropped);
      if (!out || a.dropped) return;
      switch (out.outcome) {
        case "started":
          a.status = "active";
          a.startsAt = Date.parse(out.startedAt);
          a.endsAt = Date.parse(out.endsAt);
          a.item = { ...a.item, status: "active", endsAt: out.endsAt, lateJoinUntil: out.lateJoinUntil };
          this.emitStarted(a);
          this.arm(a);
          void a.mirror.ensureLoaded().catch(() => undefined);
          return;
        case "delayed":
          a.startsAt = Date.parse(out.startsAt);
          a.item = { ...a.item, startsAt: out.startsAt, startDelays: 1 };
          this.room(a, "tournament:updated", { slug, fields: ["startsAt"], startsAt: a.startsAt, delayed: true });
          this.arm(a);
          return;
        case "cancelled":
          this.cancelled(a, "not_enough_players");
          return;
        case "noop":
          if (out.status === "cancelled") this.cancelled(a, "admin");
          else if (out.status === "completed") this.ended(a, a.mirror.version);
          else {
            // The web did not start a LOBBY arena: re-read the schedule, and try again after the longest backoff.
            if (out.status === "lobby") a.startRetryAt = this.deps.clock.now() + this.deps.timing.tournament.retryMaxMs;
            await this.resync();
            if (!a.dropped && a.status === "lobby") this.arm(a);
          }
          return;
      }
    })().finally(() => {
      a.starting = null;
    });
    return a.starting;
  }

  private endingSoon(slug: string): void {
    const a = this.arenas.get(slug);
    if (!a || a.status !== "active" || a.endsAt === null) return;
    this.room(a, "tournament:ending_soon", { slug, endsAt: a.endsAt });
  }

  /**
   * `endsAt`: pairing stops; finalize (a) when no game of the arena is still running or settling. An INT-10 batch sent
   * before `endsAt` may still be in flight: the web may already have created its games, which this process learns only
   * when the answer arrives (`paired`). Finalize (a) waits for that batch, so such a game is tracked and finalize (b)
   * runs once it settles: it is played AND scored (plan §8.7; verify-1 correctness 1). The web refuses a non-forced
   * finalize while a game of the arena is IN_PROGRESS as well (domain `finalizeTournament`).
   */
  private close(slug: string): void {
    const a = this.arenas.get(slug);
    if (!a || a.status !== "active") return;
    a.closed = true;
    a.pairer.clear("ended");
    void a.pairer.idle().then(() => {
      if (a.closed && !a.dropped && a.live.size === 0) void this.finalize(a, false);
    });
  }

  private finalize(a: Arena, forced: boolean): Promise<void> {
    if (a.finalizing) return a.finalizing;
    a.finalizing = (async () => {
      const out = await this.retry("finalize", () => this.deps.web.finalize(a.slug, new Date(this.deps.clock.now()), forced), () => a.dropped);
      if (!out) return;
      this.ended(a, out.finalVersion);
    })().finally(() => {
      if (!a.dropped) a.finalizing = null;
    });
    return a.finalizing;
  }

  private ended(a: Arena, finalVersion: number): void {
    a.pairer.clear("ended");
    this.room(a, "tournament:ended", { slug: a.slug, finalVersion });
    this.drop(a);
  }

  private cancelled(a: Arena, reason: TournamentCancelReason): void {
    const searchers = a.pairer.clear("cancelled");
    const at = this.deps.clock.now();
    this.room(a, "tournament:cancelled", { slug: a.slug, reason });
    for (const e of searchers) this.deps.userRooms.emitToUser(e.userRef, "tournament:cancelled", { slug: a.slug, reason, at });
    this.drop(a);
  }

  private emitStarted(a: Arena): void {
    const endsAt = a.endsAt ?? a.startsAt + a.item.durationMinutes * 60_000;
    this.room(a, "tournament:started", {
      slug: a.slug,
      startedAt: endsAt - a.item.durationMinutes * 60_000,
      endsAt,
      lateJoinUntil: ms(a.item.lateJoinUntil) ?? endsAt - 10 * 60_000,
    });
  }

  // ── commands ───────────────────────────────────────────────────────────────────────────────────────────────────
  async watch(socket: Socket, slug: string): Promise<TournamentWatchOk | AckError> {
    const a = this.arenas.get(slug);
    if (!a) return { ok: false, code: "not_found" };
    const data = socket.data as SocketData;
    const userRef = data.userRef;
    // fix-r16 item 1: an invite-only arena's room (standings, joins, the top board) only for its participants and admins;
    // anyone else gets the same answer as an unknown slug.
    try {
      if (!(await a.mirror.canWatch(userRef, data.role === "admin"))) return { ok: false, code: "not_found" };
    } catch {
      return { ok: false, code: "internal" };
    }
    void socket.join(ROOM.tournament(slug));
    const me = a.mirror.isLoaded && a.mirror.has(userRef)
      ? { searching: a.pairer.entry(userRef) ? { since: a.pairer.entry(userRef)!.since } : null, inGameRef: this.liveGameIn(a, userRef) }
      : null;
    this.deps.metrics.sample("ws.tournament.watchers", this.roomSize(a), { slug });
    return { ok: true, standingsVersion: a.mirror.version, liveCount: this.liveCount(a), topBoard: a.topBoard.view(), me };
  }

  unwatch(socket: Socket, slug: string): { ok: true } {
    void socket.leave(ROOM.tournament(slug));
    return { ok: true };
  }

  async findMatch(socket: Socket, slug: string): Promise<TournamentFindMatchOk | AckError> {
    const { deps } = this;
    const a = this.arenas.get(slug);
    if (!a) return { ok: false, code: "not_found" };
    const data = socket.data as SocketData;
    const userRef = data.userRef;
    const now = deps.clock.now();
    const maintenance = maintenanceGuard(deps.io, now);
    if (maintenance) return maintenance;
    if (a.status !== "active" || a.closed || a.endsAt === null || now >= a.endsAt) return { ok: false, code: "phase" };
    // The participant check: the mirror (loaded at the start), else one read for a member it does not know.
    if (!deps.store) return { ok: false, code: "not_participant" };
    try {
      await a.mirror.ensureLoaded();
      if (!a.mirror.has(userRef) && !(await a.mirror.learnParticipant(userRef))) return { ok: false, code: "not_participant" };
    } catch {
      return { ok: false, code: "internal" };
    }
    // Membership from the newest token (`ent`, unix s): a participant joined as a member, so a lapsed one is `expired`.
    const ent = Math.max(data.ent, deps.ents.get(userRef));
    if (ent * 1000 <= now) return { ok: false, code: "not_member", reason: "expired" };
    const live = this.liveGameOf(userRef);
    if (live) return { ok: false, code: "already_in_game", gameRef: live };
    const existing = a.pairer.entry(userRef);
    if (!existing) {
      const last = this.lastFind.get(userRef);
      if (last !== undefined && now - last < FIND_MATCH_USER_WINDOW_MS) {
        return { ok: false, code: "rate_limited", retryAfterMs: FIND_MATCH_USER_WINDOW_MS - (now - last) };
      }
    }
    this.lastFind.set(userRef, now);
    // The newest search wins (D12-16): the quick-match queue and every other arena.
    deps.queue?.moveOut(userRef);
    this.removeUserFromPools(userRef, "moved", slug);
    const row = a.mirror.row(userRef);
    const blocked = deps.queue ? await deps.queue.blockedSet(userRef) : new Set<string>();
    if (a.dropped || a.closed) return { ok: false, code: "phase" };
    const since = a.pairer.enter({
      userRef,
      rating: Math.round(deps.ratings.get(userRef, a.pool).rating),
      whiteCount: row?.whiteCount ?? 0,
      blackCount: row?.blackCount ?? 0,
      lastOpponentRef: row?.lastOpponentRef ?? null,
      blocked,
    });
    deps.metrics.count("ws.tournament.find_match", { result: existing ? "again" : "ok" });
    return { ok: true, since };
  }

  cancelSearch(socket: Socket, slug: string): { ok: true } {
    const a = this.arenas.get(slug);
    const userRef = (socket.data as SocketData).userRef;
    if (a) a.pairer.leave(userRef);
    return { ok: true };
  }

  /** D12-16: a newer search elsewhere (P9's `queue:join`, another arena) ends this member's arena searches. */
  removeUserFromPools(userRef: string, reason: SearchEndedReason, exceptSlug?: string): number {
    let n = 0;
    for (const a of this.arenas.values()) {
      if (a.slug === exceptSlug) continue;
      const e = a.pairer.entry(userRef);
      if (!e || e.pairing) continue;
      a.pairer.leave(userRef);
      this.searchEnded(a.slug, userRef, reason);
      n++;
    }
    return n;
  }

  // ── connection and session hooks (app.ts) ──────────────────────────────────────────────────────────────────────
  socketConnected(socket: Socket): void {
    const userRef = (socket.data as SocketData).userRef;
    for (const a of this.arenas.values()) a.pairer.reconnected(userRef);
  }

  /** After a socket closed: the member's search keeps its place for the grace once their LAST socket is gone. */
  socketDisconnected(socket: Socket): void {
    const userRef = (socket.data as SocketData | undefined)?.userRef;
    if (!userRef) return;
    const left = this.deps.io.sockets.adapter.rooms.get(ROOM.user(userRef))?.size ?? 0;
    if (left > 0) return;
    for (const a of this.arenas.values()) a.pairer.disconnected(userRef);
  }

  /** Any session entering memory (pairing, a first join, the boot restore): tracked when it is one of our arenas'. */
  sessionAdopted(session: LiveSession): void {
    const a = this.arenaOf(session);
    if (!a || session.phase === "ended" || a.live.has(session.ref)) return;
    const { w, b } = session.state.seats;
    if (!w.ref || !b.ref) return;
    this.track(a, session.ref, w.ref, b.ref, session.state.startedAt ?? session.state.createdAt);
  }

  /**
   * The finish of a tournament game committed (outbox): the block goes to the mirror (in version order) and
   * `game:result.tournament` is built from it. null for unscored games and games of arenas this process does not run.
   */
  async tournamentResult(session: LiveSession, out: FinishGameResult): Promise<GameResultTournament | null> {
    const a = this.arenaOf(session);
    const t0 = this.deps.clock.now();
    const { w, b } = session.state.seats;
    if (!out.finished) {
      // The first attempt committed and its response was lost: reload rather than keep a stale row.
      if (a && w.ref && b.ref) await a.mirror.lostFinish([w.ref, b.ref]).catch(() => undefined);
      return null;
    }
    const score = tournamentScoreOf(out);
    if (!score) return null;
    const arena = a ?? this.arenas.get(this.byId.get(score.tournamentId.toString()) ?? "");
    if (!arena || arena.dropped) return null;
    for (const award of score.awards) {
      const ref = award.color === "w" ? w.ref : b.ref;
      if (ref) arena.mirror.learnUserId(ref, award.userId);
    }
    const ranks = await arena.mirror.applyScore(score);
    this.deps.metrics.sample("ws.tournament.delta_emit_ms", this.deps.clock.now() - t0);
    const side = (color: "w" | "b") => {
      const award = score.awards.find((x) => x.color === color);
      const ref = color === "w" ? w.ref : b.ref;
      return { points: award?.points ?? 0, fire: award?.onFire ?? false, rank: ref && ranks ? (ranks.get(ref) ?? null) : null };
    };
    const endsAt = arena.endsAt ?? 0;
    return { sides: { w: side("w"), b: side("b") }, of: arena.mirror.size, endsAt, arenaClosed: this.deps.clock.now() >= endsAt };
  }

  /** `GameState.tournament` (the arena strip). undefined for a legacy arena (no slug): the field is left out. */
  tournamentInfo(session: LiveSession, viewer: Viewer): GameTournamentInfo | null | undefined {
    if (!session.ids.tournament?.slug) return undefined;
    const a = this.arenaOf(session);
    if (!a || a.endsAt === null) return null;
    const ref = viewer.role === "player" && viewer.color ? session.state.seats[viewer.color].ref : null;
    const row = ref ? a.mirror.row(ref) : null;
    // Every participant has a place (0 points before a first scored game: plan §4.6, verify-1 UI finding 4); a
    // spectator, or a player the mirror does not hold, has none.
    return {
      slug: a.slug,
      name: a.item.name,
      endsAt: a.endsAt,
      arenaClosed: this.deps.clock.now() >= a.endsAt,
      place: row !== null && ref ? a.mirror.rankOf(ref) : null,
      of: a.mirror.size,
      points: row !== null ? row.score : null,
      fire: row?.fire ?? false,
    };
  }

  /** The emit pipeline's hand-off (WS-3 `tournament:player_joined` / `player_left` from the web). */
  onEmit(event: string, data: Record<string, unknown>): void {
    if (event === "tournament:player_joined") {
      const e = data as unknown as TournamentPlayerJoinedEvent;
      const a = this.arenas.get(e.slug);
      if (!a || !e.player.ref) return;
      a.mirror.applyJoin({
        ref: e.player.ref,
        username: e.player.username,
        displayName: e.player.displayName,
        avatarUrl: e.player.avatarUrl,
        rating: e.player.rating,
        joinOrder: e.joinOrder,
      });
      // fix-r16 item 1: an invite-only arena's watch refuses a non-participant, so a viewer who opened its lobby with
      // the code and then joined is not in the room yet: their sockets join it now (a public arena's viewers are).
      if (a.mirror.inviteOnlyArena !== false) this.deps.io.in(ROOM.user(e.player.ref)).socketsJoin(ROOM.tournament(e.slug));
    } else if (event === "tournament:player_left") {
      const e = data as unknown as TournamentPlayerLeftEvent;
      this.arenas.get(e.slug)?.mirror.applyLeave(e.playerRef);
    }
  }

  // ── introspection (drain, metrics, tests) ──────────────────────────────────────────────────────────────────────
  /** Arenas that are live (ACTIVE, not finalized): the drain refuses while > 0 unless forced (§7.5 WS-5). */
  activeCount(): number {
    let n = 0;
    for (const a of this.arenas.values()) if (a.status === "active" && !a.dropped) n++;
    return n;
  }

  arenaCount(): number {
    return this.arenas.size;
  }

  armedCount(): number {
    return this.scheduler.armedCount();
  }

  /** The pending timer kinds of an arena (tests). */
  pendingTimers(slug: string): string[] {
    return this.scheduler.pending(slug);
  }

  /** `/internal/metrics` `tournaments` block. */
  metricsSnapshot(): { active: number; searching: number; watchers: number; pairTickP99Ms: number; findToPairedP50Ms: number } {
    let searching = 0;
    let watchers = 0;
    for (const a of this.arenas.values()) {
      searching += a.pairer.size;
      watchers += this.roomSize(a);
    }
    return {
      active: this.activeCount(),
      searching,
      watchers,
      pairTickP99Ms: percentile(this.pairTickSamples, 99),
      findToPairedP50Ms: percentile(this.findSamples, 50),
    };
  }

  /** A search entry (tests). */
  searchOf(slug: string, userRef: string): PoolEntry | null {
    return this.arenas.get(slug)?.pairer.entry(userRef) ?? null;
  }

  mirrorOf(slug: string): StandingsMirror | null {
    return this.arenas.get(slug)?.mirror ?? null;
  }

  stop(): void {
    this.stopped = true;
    if (this.bootRetry !== null) this.deps.clock.clearTimeout(this.bootRetry);
    this.bootRetry = null;
    this.scheduler.stop();
    for (const a of [...this.arenas.values()]) this.drop(a);
  }

  // ── internals ──────────────────────────────────────────────────────────────────────────────────────────────────
  private arenaOf(session: LiveSession): Arena | null {
    const t = session.ids.tournament;
    if (!t) return null;
    const slug = t.slug ?? this.byRef.get(t.ref);
    const a = slug ? this.arenas.get(slug) : undefined;
    return a && a.ref === t.ref ? a : null;
  }

  private track(a: Arena, ref: string, whiteRef: string, blackRef: string, startedAt: number): void {
    const game: LiveGame = { ref, whiteRef, blackRef, startedAt, running: true, unsubscribe: [] };
    a.live.set(ref, game);
    game.unsubscribe.push(
      this.deps.registry.onGameMove(ref, () => a.topBoard.moved(ref)),
      this.deps.registry.onGameEnded(ref, (session) => this.gameEnded(a, game, session)),
    );
    a.topBoard.gameStarted({ ref, whiteRef, blackRef, startedAt });
  }

  private gameEnded(a: Arena, game: LiveGame, session: LiveSession): void {
    if (!game.running) return;
    game.running = false;
    a.topBoard.gameEnded(game.ref);
    this.room(a, "tournament:game_ended", { slug: a.slug, gameRef: game.ref, liveCount: this.liveCount(a) });
    // Finalize (b) waits for the end statement: the last game must be scored before the arena is finalized.
    void session.whenEnded().then(() => {
      for (const u of game.unsubscribe) u();
      a.live.delete(game.ref);
      if (a.closed && !a.dropped && a.live.size === 0) void this.finalize(a, false);
    });
  }

  private liveCount(a: Arena): number {
    let n = 0;
    for (const g of a.live.values()) if (g.running) n++;
    return n;
  }

  private liveGameIn(a: Arena, userRef: string): string | null {
    for (const g of a.live.values()) if (g.running && (g.whiteRef === userRef || g.blackRef === userRef)) return g.ref;
    return null;
  }

  /**
   * Any human game the member is playing in this process (a player is never in two live games). Their own friend link
   * that nobody has joined is not one, as for INT-10's check and every other path that creates a game
   * (apps/web/lib/play/live-game.ts): its session stays in memory for as long as any of their tabs shows it.
   */
  private liveGameOf(userRef: string): string | null {
    for (const session of this.deps.registry.all()) {
      const s = session.state;
      if (s.phase === "ended") continue;
      if (s.phase === "waiting" && (!s.seats.w.ref || !s.seats.b.ref)) continue;
      if (s.seats.w.ref === userRef || s.seats.b.ref === userRef) return s.ref;
    }
    return null;
  }

  /** Who a refused pair loses (plan §8.2 "After INT-10"); the other keeps searching. */
  private culprits(a: Arena | null, code: Exclude<PairingRefusal, "ended">, w: PoolEntry, b: PoolEntry): string[] {
    const now = this.deps.clock.now();
    const refs = [w.userRef, b.userRef];
    let out: string[] = [];
    if (code === "in_game") out = refs.filter((r) => this.liveGameOf(r) !== null);
    else if (code === "not_member") out = refs.filter((r) => this.deps.ents.get(r) * 1000 <= now);
    else if (code === "not_participant") out = a ? refs.filter((r) => !a.mirror.has(r)) : [];
    // Undetermined: both leave (never pair a member the web refused).
    return out.length > 0 ? out : refs;
  }

  private paired(a: Arena, pair: PlannedPair, wire: LiveGameRecordWire): void {
    const { deps } = this;
    const now = deps.clock.now();
    const record = liveGameRecordFromWire(wire, a.slug);
    if (!deps.registry.get(record.ref)) {
      deps.registry.learn(record);
      const built = buildServerGame(record, now, deps.timing.machine.resumeMaxWaitMs, null, deps.registry.ratingFallback());
      if (!built.ok) {
        deps.log.error("paired game could not be built", { game: record.ref, slug: a.slug });
        return;
      }
      deps.registry.adopt(built.state, built.ids);
    }
    if (record.white) a.mirror.learnUserId(record.white.ref, record.white.userId);
    if (record.black) a.mirror.learnUserId(record.black.ref, record.black.userId);
    if (!a.live.has(record.ref)) this.track(a, record.ref, pair.white.userRef, pair.black.userRef, now);
    const positionLabel = this.positionLabel(a, record.startingFen, now);
    const studyStartsAt = now + deps.timing.tournament.matchedNavMs;
    for (const [me, opp, color] of [
      [pair.white, pair.black, "w"],
      [pair.black, pair.white, "b"],
    ] as const) {
      deps.userRooms.emitToUser(me.userRef, "tournament:paired", {
        slug: a.slug,
        gameRef: record.ref,
        color,
        opponent: this.person(a, opp.userRef, opp.rating),
        positionLabel,
        studyStartsAt,
        at: now,
      });
      const waited = now - me.enteredAt;
      this.push(this.findSamples, waited);
      deps.metrics.sample("ws.tournament.find_to_paired_ms", waited);
    }
    this.room(a, "tournament:game_started", {
      slug: a.slug,
      gameRef: record.ref,
      whiteRef: pair.white.userRef,
      blackRef: pair.black.userRef,
      liveCount: this.liveCount(a),
    });
  }

  private positionLabel(a: Arena, fen: string, now: number): string {
    const byFen = a.item.positions.find((p) => p.fen === fen);
    if (byFen) return byFen.label;
    const startedAt = a.endsAt !== null ? a.endsAt - a.item.durationMinutes * 60_000 : null;
    const i = slotAt({ startedAt, durationMinutes: a.item.durationMinutes, positionsCount: a.item.positions.length }, now);
    return [...a.item.positions].sort((x, y) => x.order - y.order)[i]?.label ?? "";
  }

  private person(a: Arena, userRef: string, rating: number | null) {
    const r: MirrorRow | null = a.mirror.row(userRef);
    const displayName = r?.displayName ?? "Player";
    return {
      ref: userRef,
      username: r?.username && /^[A-Za-z0-9_]{3,20}$/.test(r.username) ? r.username : null,
      displayName,
      initials: initialsOf(displayName),
      avatarUrl: r?.avatarUrl && /^https?:\/\//.test(r.avatarUrl) && r.avatarUrl.length <= 500 ? r.avatarUrl : null,
      rating: rating === null ? (r?.rating ?? null) : Math.round(rating),
    };
  }

  private topBoardView(mirror: StandingsMirror, gameRef: string): TopBoardView | null {
    const session = this.deps.registry.get(gameRef);
    if (!session) return null;
    const s = session.project({ role: "spectator" });
    const side = (color: "w" | "b") => {
      const seat = session.state.seats[color];
      const row = seat.ref ? mirror.row(seat.ref) : null;
      const person = row ? mirror.standingRow(row).player : { ref: seat.ref, username: null, displayName: (seat.name || "Player").slice(0, 40), initials: initialsOf(seat.name || "Player"), avatarUrl: null, rating: seat.rating };
      return { ...person, rank: seat.ref ? mirror.rankOf(seat.ref) : null, score: row?.score ?? 0, fire: row?.fire ?? false };
    };
    // `moves` is a space-separated UCI string (CT/socket/game.ts UciList), not an array.
    const uci = s.moves === "" ? [] : s.moves.split(" ");
    const last = uci.length > 0 ? uci[uci.length - 1]! : null;
    const plies = s.startPly + uci.length;
    const seatRow = (color: "w" | "b") => {
      const ref = session.state.seats[color].ref;
      return ref ? mirror.row(ref) : null;
    };
    return {
      gameRef,
      moveNo: Math.ceil(plies / 2),
      fen: s.fen,
      lastMove: last && last.length >= 4 ? [last.slice(0, 2), last.slice(2, 4)] : null,
      clocks: s.clocks ? { w: Math.max(0, Math.round(s.clocks.w)), b: Math.max(0, Math.round(s.clocks.b)), run: s.clocks.run, at: s.clocks.at } : null,
      white: side("w"),
      black: side("b"),
      gamesPlayed: { w: seatRow("w")?.games ?? 0, b: seatRow("b")?.games ?? 0 },
    };
  }

  private searchEnded(slug: string, userRef: string, reason: SearchEndedReason): void {
    this.deps.userRooms.emitToUser(userRef, "tournament:search_ended", { slug, reason, at: this.deps.clock.now() });
  }

  private room(a: Arena, event: string, payload: Record<string, unknown>): void {
    this.deps.io.to(ROOM.tournament(a.slug)).emit(event, { ...payload, at: this.deps.clock.now() });
  }

  private roomSize(a: Arena): number {
    return this.deps.io.sockets.adapter.rooms.get(ROOM.tournament(a.slug))?.size ?? 0;
  }

  private push(samples: number[], value: number): void {
    samples.push(value);
    if (samples.length > SAMPLE_WINDOW) samples.splice(0, samples.length - SAMPLE_WINDOW);
  }

  /** Calls `fn` until it answers: 1, 2, 4 … 60 s on transient failures; null on a permanent one or when `gone()`. */
  private async retry<T>(op: string, fn: () => Promise<T>, gone: () => boolean = () => false): Promise<T | null> {
    const t = this.deps.timing.tournament;
    for (let attempt = 0; ; attempt++) {
      if (this.stopped || gone()) return null;
      try {
        return await fn();
      } catch (error) {
        const transient = (error as { transient?: boolean }).transient !== false;
        if (!transient) {
          this.deps.log.error(`tournament ${op} failed permanently`, {}, error);
          return null;
        }
        const delay = Math.min(t.retryMaxMs, t.retryBaseMs * 2 ** attempt);
        this.deps.metrics.count("ws.tournament.web_retry", { op });
        await new Promise<void>((resolve) => this.deps.clock.setTimeout(resolve, delay));
      }
    }
  }
}

