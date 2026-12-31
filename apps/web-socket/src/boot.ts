// Composition of the production socket server (phase-02 plan 7.6, 7.7, 10.2): the journal, the outbox persistence
// over `@repo/db/live`, the socket server with its HTTP surface, the boot restore behind the registry gate, the
// hourly journal cleanup and the 60 s metrics push. src/index.ts adds the environment, Sentry, PostHog, `listen`
// and the signals; the integration tests (test/*.int.test.ts) boot the same composition on a local Postgres.
//
// Database traffic is only: one load per game on the first join, checkpoints/finish of live games, the boot restore
// list and stale sweep, and the opportunistic sweep after a finish. With no live games the server sends no query
// at all (plan 7.7), so the Neon compute can scale to zero.
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import { withTransientRetry, type SqlClient } from "@repo/db/live";
import { loadParticipant, loadParticipants } from "@repo/db/tournaments";
import type { TournamentWeb } from "./tournaments/internalClient";
import type { TransactionRunner } from "./game/repairRatings";
import { createAnalysisHook } from "./analysis/afterEnd";
import { createWorkerKicker, type WorkerKicker } from "./analysis/kick";
import { createSocketServer, type SocketServerHandle } from "./app";
import type { ServerEnv } from "./config/env";
import { timingFor, type Timing } from "./config/timing";
import type { AggregatingMetrics, LoopLag, MetricsSink } from "./obs/metrics";
import { startMetricsPush } from "./obs/metrics";
import { gamesByPhase } from "./http/metrics";
import { NOOP_SERVER_TELEMETRY, type ServerTelemetry } from "./obs/posthog";
import { Journal } from "./persist/journal";
import { createOutboxPersistence, type OutboxPersistence, type RatingsApplied } from "./persist/outbox";
import { RatingCache } from "./game/ratingCache";
import type { LiveSession } from "./game/LiveSession";
import { createQueueStore } from "./queue/store";
import { captureQueueEvent } from "./queue/metrics";
import { ratingBandOf, ratingBucketOf } from "./game/ratedGame";
import { restoreAtBoot, type RestoreReport } from "./persist/restore";
import type { LogFields, Logger, Metrics } from "./ports";

export type BootDb = SqlClient & { $disconnect(): Promise<void> } & Partial<TransactionRunner>;

export interface BootOptions {
  env: ServerEnv;
  db: BootDb;
  log: Logger;
  metrics: Metrics;
  telemetry?: ServerTelemetry;
  timing?: Timing;
  now?: () => number;
  /**
   * The boot restore's window for live games without a journal file (default RESTORE_WINDOW_MS). Tests on a shared
   * database narrow it so a boot restores only their own journals, never another suite's live games.
   */
  restoreWindowMs?: number;
  /** Default `env.journalDir`; null = no journal (restore from the DB rows only). */
  journalDir?: string | null;
  journal?: { fsyncEveryMs?: number; keepAfterEndMs?: number; maxAgeMs?: number };
  loopLag?: LoopLag;
  drainTimeoutMs?: number;
  /** `POST /internal/drain` (index.ts: drain and exit). */
  onDrainRequested?: () => void;
  /** Sentry warning without an exception. */
  warn?: (message: string, fields?: LogFields) => void;
  /** The 60 s push to Sentry (production only). */
  metricsPush?: { metrics: AggregatingMetrics; sink: MetricsSink; everyMs?: number };
  outbox?: { backoffBaseMs?: number; statementBudgetMs?: number; staleSweepEveryMs?: number };
  onEmitParse?: (event: string) => void;
  /** P3: the worker kick's transport (tests capture the signed kicks); default `fetch` to ANALYSIS_WORKER_URL. */
  kickFetch?: typeof fetch;
  /** P9: the legend pool (default LEGEND_POOL). Tests inject a pool built from real rows. */
  legendPool?: readonly LegendPoolEntry[];
  /** P12: INT-9/10/11 (tests point it at a stub web). Default: signed calls to WEB_APP_URL. */
  tournamentWeb?: TournamentWeb;
}

export interface BootedServer {
  handle: SocketServerHandle;
  persistence: OutboxPersistence;
  journal: Journal | null;
  /**
   * Runs the boot restore (gate held meanwhile), marks the server restored (`/ready`), then the boot stale sweep.
   * Call once, after `listen`.
   */
  restore(): Promise<RestoreReport>;
  /** Drain (SIGTERM path), then flush telemetry and metrics and close the journal. Idempotent. */
  stop(): Promise<void>;
}

export async function bootServer(options: BootOptions): Promise<BootedServer> {
  const { env, db, log, metrics } = options;
  const now = options.now ?? Date.now;
  const timing = options.timing ?? timingFor(env);
  const telemetry = options.telemetry ?? NOOP_SERVER_TELEMETRY;
  const journalDir = options.journalDir === undefined ? env.journalDir : options.journalDir;

  const journal = journalDir
    ? new Journal({ dir: journalDir, now, log, metrics, ...(options.journal ?? {}) })
    : null;
  await journal?.init();

  let handle: SocketServerHandle | null = null;
  const liveRefs = () => (handle ? [...handle.registry.all()].map((s) => s.ref) : []);
  // P3 (§7.4): after a finish commits, kick the analysis worker and tell both members (in-process user-room emits).
  const kicker: WorkerKicker = createWorkerKicker({
    baseUrl: env.analysisWorkerUrl,
    keys: env.internalKeys,
    now: Date.now,
    log,
    metrics,
    ...(options.kickFetch ? { fetchImpl: options.kickFetch } : {}),
  });
  // P9: one rating cache for the matchmaker, the session builds and the rated finish (plan 7.7).
  const ratings = new RatingCache();
  const onRatingsApplied = (session: LiveSession, applied: RatingsApplied) => {
    const { rating, values, pair, endedAt } = applied;
    ratings.set(rating.w.userRef, rating.pool, values.w, endedAt);
    ratings.set(rating.b.userRef, rating.pool, values.b, endedAt);
    for (const side of ["w", "b"] as const) {
      const change = pair[side];
      captureQueueEvent(telemetry, env.appEnv, "rating_changed", rating[side].userRef, {
        pool: change.pool,
        delta: change.delta,
        before_bucket: ratingBucketOf(change.before),
        provisional: change.provisional,
        games: values[side].games,
      }, {
        // fix-r28: the person property `rating_band_<pool>` (200-wide band of the new rating).
        [`rating_band_${change.pool}`]: ratingBandOf(values[side].rating),
      });
    }
    if (applied.repaired) {
      captureQueueEvent(telemetry, env.appEnv, "ratings_repaired", rating.w.userRef, { pool: pair.w.pool });
      log.warn("ratings repaired after a guard rejection", { game: session.ref });
    }
  };
  const queueStore = createQueueStore({ db, metrics, now });
  const afterEnd = createAnalysisHook({
    kicker,
    emitToUser: (userRef, event, data) => handle?.userRooms.emitToUser(userRef, event, data),
    log,
    metrics,
    telemetry,
    appEnv: env.appEnv,
  });
  const persistence = createOutboxPersistence({
    db,
    journal,
    timing,
    now,
    log,
    metrics,
    liveRefs,
    ...(env.webAppUrl ? { siteOrigin: env.webAppUrl } : {}),
    ...(options.outbox ?? {}),
    onEndCommitted: afterEnd,
    onSweepFinished: () => void kicker.kick({ v: 1, reason: "live_end" }),
    ratingsApply: env.ratingsApply,
    onRatingsApplied,
    // P12: the arena runtime's standings mirror and game:result.tournament (null while the engine is off).
    onTournamentFinish: (session, out) => handle?.arena?.tournamentResult(session, out) ?? Promise.resolve(null),
  });
  // P12 (plan §8.5): the participant reads of the arena runtime, one statement each, with P2's one retry after a
  // transient error (a Neon suspend) on the same connection rules as every socket statement.
  const tournamentStore = {
    loadParticipants: (id: bigint) => withTransientRetry(() => loadParticipants(db, id)),
    loadParticipant: (id: bigint, userRef: string) => withTransientRetry(() => loadParticipant(db, id, userRef)),
  };

  handle = createSocketServer({
    env,
    persistence,
    log,
    metrics,
    telemetry,
    timing,
    now,
    restored: false,
    ratings,
    queueStore,
    lastStatementAt: () => queueStore.lastStatementAt(),
    ...(options.loopLag ? { loopLag: options.loopLag } : {}),
    ...(options.drainTimeoutMs !== undefined ? { drainTimeoutMs: options.drainTimeoutMs } : {}),
    ...(options.onDrainRequested ? { onDrainRequested: options.onDrainRequested } : {}),
    ...(options.onEmitParse ? { onEmitParse: options.onEmitParse } : {}),
    ...(options.legendPool ? { legendPool: options.legendPool } : {}),
    tournamentStore,
    ...(options.tournamentWeb ? { tournamentWeb: options.tournamentWeb } : {}),
  });
  const h = handle;
  journal?.startCleanup(() => new Set([...liveRefs(), ...(handle ? handle.registry.deferredRefs() : [])]));

  const push = options.metricsPush
    ? startMetricsPush({
        metrics: options.metricsPush.metrics,
        sink: options.metricsPush.sink,
        loopLag: h.loopLag,
        ...(options.metricsPush.everyMs ? { everyMs: options.metricsPush.everyMs } : {}),
        base: { env: env.appEnv },
        gauges: () => {
          const o = h.outboxStats();
          return {
            sockets: h.io.engine?.clientsCount ?? 0,
            gamesByPhase: gamesByPhase(h.registry),
            outboxDepth: o.depth,
            outboxOldestMs: o.oldestMs,
            presenceWatchers: h.presence.totalWatches(),
          };
        },
      })
    : null;

  let restoring: Promise<RestoreReport> | null = null;
  const restore = (): Promise<RestoreReport> => {
    if (restoring) return restoring;
    const restored = restoreAtBoot({
      db,
      journal,
      registry: h.registry,
      persistence,
      timing,
      now,
      log,
      metrics,
      ...(options.warn ? { warn: options.warn } : {}),
      ...(options.restoreWindowMs !== undefined ? { windowMs: options.restoreWindowMs } : {}),
    });
    // Joins wait for the restore only, never for the sweep after it.
    h.registry.setGate(restored);
    restoring = restored.then(async (report) => {
      h.markRestored();
      // P12: the arena schedule (INT-9, retried until the web answers) once the restored games are in memory.
      void h.arena?.start().catch((error: unknown) => log.error("tournament runtime start failed", {}, error));
      await persistence.staleSweep(true);
      return report;
    });
    return restoring;
  };

  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      await h.shutdown();
      persistence.stop();
      await journal?.close();
      await telemetry.shutdown(3_000);
      push?.pushNow();
      push?.stop();
    })();
    return stopping;
  };

  return { handle: h, persistence, journal, restore, stop };
}
