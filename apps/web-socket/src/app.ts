// The socket server, built without listening (phase-02 plan 7.4, 13.1 row D tasks D1–D3), so tests run it
// in-process on a random port. src/index.ts adds the real adapters, the signals and `listen`.
//
//   HTTP (express)  ── /health, /ready, /internal/* with HMAC (src/http/*), then the v1 static-token alias
//   socket.io       ── handshake (server/handshake.ts) ─┬─ proto 2 → commands/* over game/LiveSession (+ user room,
//                                                       │             session:hello, RTT watch, lobby events)
//                                                       └─ no proto, PROTOCOL_V1=on → src/v1 handlers (+ lobby events)
//   P12 arenas      ── TOURNAMENT_ENGINE=on → src/tournaments/TournamentRuntime (scheduler, pairer, mirror, top board)
//                      behind the `tournament:*` commands and WS-7; off (the default) → both inert (interface check D-E)
import { GamesChangedEvent } from "@repo/contracts/socket/analysis";
import { memberRefs } from "./analysis/afterEnd";
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import express, { type Express } from "express";
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { ROOM } from "@repo/contracts/socket/rooms";
import {
  BROADCAST_NOTICE_MAX_S,
  BROADCAST_NOTICE_MIN_S,
  MAX_HTTP_BUFFER_BYTES,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
} from "@repo/contracts/socket/limits";
import { originAllowed, type ServerEnv } from "./config/env";
import { timingFor, type Timing } from "./config/timing";
import { registerCommands } from "./commands";
import { EntitlementStore, type CommandContext } from "./commands/context";
import { detachFrom, pushSnapshots } from "./commands/game";
import { SocketIndex, watchRtt } from "./game/presence";
import { SessionRegistry } from "./game/SessionRegistry";
import type { LiveSession } from "./game/LiveSession";
import type { Viewer } from "@repo/game-core";
import { RatingCache } from "./game/ratingCache";
import { mountHttp } from "./http";
import { TournamentManager } from "./legacy/TournamentManager";
import { createLoopLag, type LoopLag } from "./obs/metrics";
import { drainSessions } from "./persist/drain";
import { Matchmaker } from "./queue/Matchmaker";
import { PresenceRegistry, presenceActivityOf } from "./presence/PresenceRegistry";
import type { QueueStore } from "./queue/store";
import {
  NOOP_METRICS,
  NOOP_TELEMETRY,
  createConsoleLogger,
  type LivePersistence,
  type Logger,
  type Metrics,
  type OutboxStats,
  type Telemetry,
} from "./ports";
import { createHandshake, releaseHandshake, type SocketData } from "./server/handshake";
import { DEFAULT_HANDSHAKE_LIMITS, HandshakeLimiter } from "./server/rateLimit";
import { UserRooms, newBootId } from "./server/rooms";
import { createV1Runtime, registerV1TournamentEventRoute, type V1Runtime, type V1RuntimeOptions } from "./v1/runtime";
import { createTournamentWeb, type TournamentWeb } from "./tournaments/internalClient";
import { TournamentRuntime, type TournamentStore } from "./tournaments/TournamentRuntime";
import { clockOf, type Clock } from "./tournaments/TournamentScheduler";

export interface SocketServerOptions {
  env: ServerEnv;
  persistence: LivePersistence;
  log?: Logger;
  metrics?: Metrics;
  telemetry?: Telemetry;
  now?: () => number;
  /** Overrides the timing derived from `env` (tests). */
  timing?: Timing;
  /** Options of the v1 runtime (tests shorten its grace and study). */
  v1?: V1RuntimeOptions;
  /** Upper bound of the shutdown drain. Default 20 s (plan 7.6: ≤ 20 s inside stop_grace_period 30 s). */
  drainTimeoutMs?: number;
  /** Event-loop lag source for /health and /internal/metrics (default: a live monitor). */
  loopLag?: LoopLag;
  /**
   * P3 `/internal/load`'s lag source, reset on every probe (default: its own live monitor, never `loopLag`, whose
   * window belongs to the metrics push).
   */
  loadLag?: LoopLag;
  /**
   * False until the boot restore finished (`/ready` 503 meanwhile); src/boot.ts passes false and calls
   * `markRestored()`. Default true (in-memory tests have nothing to restore).
   */
  restored?: boolean;
  /** `POST /internal/drain`: run the SIGTERM path (index.ts drains and exits). Default: `shutdown()`. */
  onDrainRequested?: () => void;
  /** Test spy: `/internal/emit` is about to parse `data`. */
  onEmitParse?: (event: string) => void;
  /** P9: the rating cache (boot.ts shares it with the outbox's rated finish). Default: a new one. */
  ratings?: RatingCache;
  /** P9: the queue's database port; absent → no matchmaking (`queue:join` answers `internal`). */
  queueStore?: QueueStore | null;
  /** P9: the last statement of any database client of the process (the queue's prewarm rule). */
  lastStatementAt?: () => number | null;
  /** P9: the legend pool (default LEGEND_POOL, the generated file). Tests inject a pool built from real rows. */
  legendPool?: readonly LegendPoolEntry[];
  /** P12: the arena runtime's participant reads (boot.ts: `@repo/db/tournaments`); null → no participant passes. */
  tournamentStore?: TournamentStore | null;
  /** P12: INT-9/10/11 (default: signed calls to WEB_APP_URL with kid `ws`). Tests inject a stub. */
  tournamentWeb?: TournamentWeb;
  /** P12: the arena timers' clock (default: `now` with real timers). */
  tournamentClock?: Clock;
}

export interface SocketServerHandle {
  app: Express;
  httpServer: HttpServer;
  io: Server;
  env: ServerEnv;
  timing: Timing;
  bootId: string;
  bootAt: number;
  registry: SessionRegistry;
  index: SocketIndex;
  userRooms: UserRooms;
  ents: EntitlementStore;
  limiter: HandshakeLimiter;
  tournaments: TournamentManager;
  /** P9: the quick-match queue (phase-09 plan 8.2). */
  queue: Matchmaker;
  /** P9: pool ratings and member ids learnt from tokens, loads and finishes. */
  ratings: RatingCache;
  /** P10: profile presence (phase-10 plan §7.4; in memory, no DB). */
  presence: PresenceRegistry;
  /** P12: the arena runtime; null while TOURNAMENT_ENGINE is off. */
  arena: TournamentRuntime | null;
  /** Null when PROTOCOL_V1 is off. */
  v1: V1Runtime | null;
  /** Event-loop lag (health, metrics push). */
  loopLag: LoopLag;
  /** True once the boot restore finished (`/ready`). */
  readonly restored: boolean;
  markRestored(): void;
  /** Outbox health from the persistence adapter (zeros for adapters without stats). */
  outboxStats(): OutboxStats;
  /**
   * The restart notice (plan 7.4.5 `server:restarting`, 5.7 B): no new sessions or rematches from now on, and every
   * game and spectate room hears `{restartAt, resumes: true}`. `POST /internal/broadcast` calls this.
   */
  announceRestart(inSeconds: number): { restartAt: number; rooms: number };
  /**
   * SIGTERM drain (plan 7.6): no new sessions, every running clock frozen, dirty games flushed (≤ drainTimeoutMs),
   * sockets closed. Idempotent.
   */
  shutdown(): Promise<void>;
  /** Listens on `port` (0 = random); resolves with the bound port. */
  listen(port: number, host?: string): Promise<number>;
}

export function createSocketServer(options: SocketServerOptions): SocketServerHandle {
  const { env, persistence } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? createConsoleLogger({ level: env.logLevel });
  const metrics = options.metrics ?? NOOP_METRICS;
  const telemetry = options.telemetry ?? NOOP_TELEMETRY;
  const timing = options.timing ?? timingFor(env);
  const drainTimeoutMs = options.drainTimeoutMs ?? 20_000;
  const bootAt = now();
  const bootId = newBootId();

  const loopLag = options.loopLag ?? createLoopLag();
  const loadLag = options.loadLag ?? createLoopLag();
  let restored = options.restored ?? true;
  const outboxStats = (): OutboxStats =>
    persistence.stats?.() ?? { depth: 0, oldestMs: 0, dbOkAt: null, lastFailAt: null };

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: env.allowedOrigins.length ? env.allowedOrigins : true, credentials: false },
    // Fails closed: an Origin that is not listed never upgrades (plan 7.4.1, 11.2 rule 8; loadEnv requires the
    // list in dev and production).
    allowRequest: (req, cb) => cb(null, originAllowed(env, req.headers.origin)),
    pingInterval: PING_INTERVAL_MS,
    pingTimeout: PING_TIMEOUT_MS,
    maxHttpBufferSize: MAX_HTTP_BUFFER_BYTES,
    perMessageDeflate: false,
    // No connectionStateRecovery: memory-only and useless across restarts; `game:sync` is the one resync path.
  });

  const limiter = new HandshakeLimiter({ ...DEFAULT_HANDSHAKE_LIMITS, ipGuardBootGraceMs: timing.ipGuardBootGraceMs }, bootAt);
  io.use(createHandshake({ env, limiter, now, log, metrics }));

  const index = new SocketIndex();
  const userRooms = new UserRooms(io, bootId);
  const ents = new EntitlementStore();
  const tournaments = new TournamentManager(io, log);
  const ratings = options.ratings ?? new RatingCache();
  // P10 (plan §7.4): profile presence, fed by the connection lifecycle and the session hooks below (no DB).
  const presence = new PresenceRegistry({ now, send: (socketId, state) => io.to(socketId).emit("presence:state", state) });
  // The registry's end hooks reach the matchmaker, which needs the registry: created right after it.
  let queue: Matchmaker | null = null;
  // P12: the arena runtime needs the registry and the matchmaker; the registry's hooks reach it through this binding.
  let arena: TournamentRuntime | null = null;
  const registry = new SessionRegistry({
    emit: (room, event, payload) => io.to(room).emit(event, payload),
    now,
    timing,
    persistence,
    telemetry,
    metrics,
    log,
    appEnv: env.appEnv,
    ratings,
    ...(options.legendPool ? { legendPool: options.legendPool } : {}),
    onFinished: (session, result) => {
      // Legacy arena lobby refresh, in-process (replaces chess/game-over's web → socket notify; plan 6.6.4).
      const t = session.ids.tournament;
      // Engine arenas (P12: a slug) report through the runtime instead.
      if (t && !t.slug) tournaments.emitGameEnded(t.ref, { gameReferenceId: session.ref, result: result.method });
      queue?.noteGameEnded(session); // P9: recent opponents (plan 8.2.1 RECENT_OPPONENT_MS)
      presence.gameEnded(session.ref); // P10: the players' "playing Blitz 5+3" activity ends
    },
    onAborted: (session, abortedBy, absent) => queue?.noteGameAborted(session, abortedBy, absent),
    onEvict: (ref) => {
      index.forgetGame(ref);
      presence.gameEnded(ref);
    },
    // P9 (FIX-3): any session that enters this process (first game:join, spectator, restore, rematch, queue) ends both
    // players' searches: a player is never in two live games.
    // fix-r5 F7 (staging 2026-12-16 N3: a hub tab opened before a game never showed "game in progress" when the game
    // started by rematch): a rematch starts a live game outside any page, so both players' user rooms hear
    // `games:changed {gameRef}`, the one "your live game changed" frame the hub reads (as at a game's end).
    onRematchCreated: (session, newRef) => {
      const changed = GamesChangedEvent.safeParse({ v: 1, gameRef: newRef });
      if (!changed.success) return;
      for (const ref of memberRefs(session)) userRooms.emitToUser(ref, "games:changed", changed.data);
    },
    // P12 (plan §7.7): GameState.tournament of tournament games while the engine runs.
    ...(env.tournaments.engine ? { tournamentInfo: (session: LiveSession, viewer: Viewer) => arena?.tournamentInfo(session, viewer) } : {}),
    onAdopted: (session) => {
      queue?.noteGameStarted(session.ref);
      arena?.sessionAdopted(session); // P12: a tournament game of a running arena (pairing, first join, restore)
      // P10: a live game is its players' presence activity (spectatable for quick and tournament games, §8.8).
      if (session.phase !== "ended") {
        const { w, b } = session.state.seats;
        presence.gameStarted(session.ref, [w.ref, b.ref].filter((r): r is string => typeof r === "string" && r.length > 0), presenceActivityOf(session.state));
      }
    },
  });
  queue = new Matchmaker({
    io,
    registry,
    ratings,
    store: options.queueStore ?? null,
    ...(options.legendPool ? { pool: options.legendPool } : {}),
    userRooms,
    cfg: timing.queue,
    resumeMaxWaitMs: timing.machine.resumeMaxWaitMs,
    appEnv: env.appEnv,
    now,
    log,
    metrics,
    telemetry,
    lastStatementAt: () => {
      const a = options.lastStatementAt?.() ?? null;
      const b = outboxStats().dbOkAt;
      return a === null ? b : b === null ? a : Math.max(a, b);
    },
  });
  const matchmaker = queue;
  if (env.tournaments.engine) {
    arena = new TournamentRuntime({
      io,
      registry,
      userRooms,
      ents,
      ratings,
      queue: matchmaker,
      web:
        options.tournamentWeb ??
        createTournamentWeb({ baseUrl: env.webAppUrl, keys: env.internalKeys, now: Date.now, log, metrics }),
      store: options.tournamentStore ?? null,
      timing,
      clock: options.tournamentClock ?? clockOf(now),
      metrics,
      log,
    });
  }
  const arenaRuntime = arena;
  registry.start();
  // Idle per-user/per-IP rate windows are dropped every sweep (memory only).
  const limiterPrune = setInterval(() => limiter.prune(now()), timing.evictEveryMs);
  limiterPrune.unref();

  const v1 = env.protocolV1 ? createV1Runtime(options.v1) : null;

  const ctx: CommandContext = {
    io,
    env,
    timing,
    registry,
    index,
    userRooms,
    ents,
    now,
    log,
    metrics,
    queue: matchmaker,
    ratings,
    presence,
    tournaments: arenaRuntime,
  };

  io.on("connection", (socket) => {
    const data = socket.data as SocketData;
    void socket.join(ROOM.user(data.userRef));
    presence.connected(data.userRef, socket.id);
    if (data.proto === 2 || data.ent > ctx.ents.get(data.userRef)) ents.set(data.userRef, data.ent);
    if (data.ratings) ratings.fromToken(data.userRef, data.ratings, (data.iat ?? 0) * 1000);
    tournaments.attach(socket);
    arenaRuntime?.socketConnected(socket);

    if (data.proto === 1 && v1) {
      v1.attach(socket);
    } else {
      registerCommands(socket, ctx);
      watchRtt(socket, now, (rttMs) => {
        metrics.sample("ws.client_rtt_ms", rttMs);
        for (const [ref, side] of index.playerGames(socket.id)) {
          registry.get(ref)?.dispatch({ type: "ping", side, rttMs });
        }
      });
      socket.emit("session:hello", { bootId, useq: userRooms.current(data.userRef), serverNow: now() });
    }

    socket.on("disconnect", (reason) => {
      releaseHandshake(limiter, data);
      metrics.count("ws.disconnect", { reason, proto: data.proto });
      matchmaker.disconnected(socket);
      arenaRuntime?.socketDisconnected(socket);
      presence.disconnected(data.userRef, socket.id);
      for (const ref of index.refsOf(socket.id)) detachFrom(ctx, socket, ref);
    });
  });

  let restartAt: number | null = null;
  const announceRestart = (inSeconds: number): { restartAt: number; rooms: number } => {
    const seconds = Math.min(BROADCAST_NOTICE_MAX_S, Math.max(BROADCAST_NOTICE_MIN_S, Math.round(inSeconds)));
    restartAt = now() + seconds * 1000;
    registry.draining = true;
    const payload = { restartAt, resumes: true as const };
    let rooms = 0;
    for (const session of registry.all()) {
      io.to(ROOM.game(session.ref)).emit("server:restarting", payload);
      io.to(ROOM.spectate(session.ref)).emit("server:restarting", payload);
      rooms += 2;
    }
    // P9 (plan 5.5): searching members keep their UI ("rejoining in a few seconds") and re-join with `since`.
    matchmaker.restarting(payload);
    log.info("restart announced", { inSeconds: seconds, rooms });
    return { restartAt, rooms };
  };

  let closing: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      clearInterval(limiterPrune);
      presence.stop();
      arenaRuntime?.stop();
      // A drain nobody announced (a bare SIGTERM: a manual container restart, a host reboot) still tells every game
      // it is a server restart before the sockets close, so players see "Server restarting" and the restart zone,
      // not a plain disconnect (D11). The deploy workflow's notice (`broadcast --in 30`) already did this.
      if (restartAt === null) {
        restartAt = now();
        const payload = { restartAt, resumes: true as const };
        for (const session of registry.all()) {
          io.to(ROOM.game(session.ref)).emit("server:restarting", payload);
          io.to(ROOM.spectate(session.ref)).emit("server:restarting", payload);
        }
        log.info("restart announced at drain", { rooms: registry.size * 2 });
      }
      await drainSessions({ registry, persistence, io, httpServer, v1, log, metrics, now, budgetMs: drainTimeoutMs, queue: matchmaker });
      tournaments.destroy();
      v1?.destroy();
      if (!options.loopLag) loopLag.stop();
      if (!options.loadLag) loadLag.stop();
    })();
    return closing;
  };

  mountHttp({
    app,
    io,
    registry,
    userRooms,
    tournaments,
    internalKeys: env.internalKeys,
    appEnv: env.appEnv,
    legacyTournamentFallback: v1 !== null,
    bootId,
    bootAt,
    now,
    log,
    metrics,
    loopLag,
    loadLag,
    outbox: outboxStats,
    restored: () => restored,
    draining: () => registry.draining,
    announceRestart,
    requestDrain: () => (options.onDrainRequested ? options.onDrainRequested() : void shutdown()),
    ...(options.onEmitParse ? { onEmitParse: options.onEmitParse } : {}),
    presence,
    // P9 (FIX-3): a friend game started on the web for a member who is searching ends that search at once.
    onUserEmit: (event, userRef, data) => {
      if (event === "challenge:accepted" && typeof data.gameRef === "string") matchmaker.noteUserGameStarted(userRef, data.gameRef);
      // fix-r14 item 2: a friend game started on the web (challenge accepted; the legacy join's games:changed) may never
      // be opened here: the stale clock looks at it when it can first be stale.
      if (event === "challenge:accepted" || event === "games:changed") persistence.staleWatch?.();
      // fix-r14 item 2: a legacy friend join while the creator's session is held here (their page open): the session
      // learns the friend's seat and the cancel time now (it is cancelled then if they never connect), and the open
      // pages show it.
      const changedRef = event === "games:changed" && typeof data.gameRef === "string" ? data.gameRef : null;
      if (changedRef) {
        const held = registry.get(changedRef);
        if (held && held.state.phase === "waiting" && !(held.state.seats.w.ref && held.state.seats.b.ref)) {
          void registry
            .refreshEmptySeat(held, true)
            .then((filled) => {
              if (filled) pushSnapshots(ctx, held, "");
            })
            .catch((error: unknown) => log.warn("seat refresh after games:changed failed", { game: changedRef, err: String(error) }));
        }
      }
      // P10 (plan §7.4): the blocker's own room saw `blocks:changed`: re-read that member's block set at once, and end
      // presence between the member and everyone in it, both ways, refusing the tickets signed before (§8.7, §11.2;
      // verify-1 F2: a watch started before the block must not keep flowing for the life of the socket).
      if (event === "blocks:changed") {
        void matchmaker.blocksChanged(userRef).then((refs) => {
          for (const other of refs ?? []) presence.revokePair(userRef, other);
        });
      }
      // A profile that turned private: nobody watches it any more, and tickets signed before are refused.
      if (event === "profile:updated" && data.private === true) presence.revokeTarget(userRef);
    },
    // verify-2 N1: the presence revocations above run even when the member has no socket open at that moment.
    hookAlways: (event) => event === "blocks:changed" || event === "profile:updated" || event === "challenge:accepted" || event === "games:changed",
    // P12: WS-7, the drain's live-arena check, the metrics block and the emit hand-off (inert while the engine is off).
    tournamentRuntime: () => arenaRuntime,
  });
  if (v1) {
    // The static-token route lives only while v1 does (plan 7.5.1 "Never the static token"), after the signed one.
    registerV1TournamentEventRoute(app, tournaments);
  }

  const listen = (port: number, host?: string): Promise<number> =>
    new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(port, host, () => {
        httpServer.off("error", reject);
        const address = httpServer.address();
        resolve(typeof address === "object" && address ? address.port : port);
      });
    });

  return {
    app,
    httpServer,
    io,
    env,
    timing,
    bootId,
    bootAt,
    registry,
    index,
    userRooms,
    ents,
    limiter,
    tournaments,
    queue: matchmaker,
    ratings,
    presence,
    arena: arenaRuntime,
    v1,
    loopLag,
    get restored() {
      return restored;
    },
    markRestored() {
      restored = true;
    },
    outboxStats,
    announceRestart,
    shutdown,
    listen,
  };
}
