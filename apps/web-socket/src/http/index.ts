// The socket server's HTTP surface (phase-02 plan 7.5): /health and /ready (no auth) and the signed /internal/*
// endpoints. Mounted by createSocketServer before the v1 static-token route, so a signed tournament event never
// reaches it.
import type { Express } from "express";
import type { Server } from "socket.io";
import { ReplayGuard, type KeyRing } from "@repo/contracts/internal/auth";
import type { SessionRegistry } from "../game/SessionRegistry";
import type { TournamentManager } from "../legacy/TournamentManager";
import type { LoopLag } from "../obs/metrics";
import type { Logger, Metrics, OutboxStats } from "../ports";
import type { UserRooms } from "../server/rooms";
import { mountBroadcast } from "./broadcast";
import { mountDrain } from "./drain";
import { mountEmit } from "./emit";
import { mountHealth } from "./health";
import { mountLoad } from "./load";
import { mountPresence } from "./presence";
import type { PresenceRegistry } from "../presence/PresenceRegistry";
import { mountMetrics } from "./metrics";
import { mountReady } from "./ready";
import { mountTournamentEvent } from "./tournamentEvent";
import { mountTournamentRoutes } from "../tournaments/internalRoutes";
import type { TournamentRuntime } from "../tournaments/TournamentRuntime";

export interface HttpDeps {
  app: Express;
  io: Server;
  registry: SessionRegistry;
  userRooms: UserRooms;
  tournaments: TournamentManager;
  internalKeys: KeyRing;
  appEnv: string;
  legacyTournamentFallback: boolean;
  bootId: string;
  bootAt: number;
  now(): number;
  log: Logger;
  metrics: Metrics;
  loopLag: LoopLag;
  /** P3 `/internal/load`: a lag monitor windowed per probe (reset on every read). */
  loadLag: LoopLag;
  outbox(): OutboxStats;
  restored(): boolean;
  draining(): boolean;
  announceRestart(inSeconds: number): { restartAt: number; rooms: number };
  requestDrain(): void;
  /** Test spy for `/internal/emit` (the data parse). */
  onEmitParse?(event: string): void;
  /** P9 (FIX-3): an event delivered to a user room through `/internal/emit` (the matchmaker hears `challenge:accepted`). */
  onUserEmit?(event: string, userRef: string, data: Record<string, unknown>): void;
  /** P10 (verify-2 N1): events whose onUserEmit hook runs for absent members too (http/emit.ts). */
  hookAlways?(event: string): boolean;
  /** P10 (FIX-1): `/internal/presence` answers from it; absent → the route is not mounted. */
  presence?: Pick<PresenceRegistry, "isOnline">;
  /** P12: the arena runtime (null while TOURNAMENT_ENGINE is off: WS-7 answers 202 { armed: 0 }). */
  tournamentRuntime?: () => TournamentRuntime | null;
}

const LIVE_PHASES = new Set(["study", "first_move", "playing"]);

export function mountHttp(deps: HttpDeps): void {
  const { app } = deps;
  const auth = { keys: deps.internalKeys, replay: new ReplayGuard(), now: deps.now, metrics: deps.metrics, log: deps.log };
  const liveGames = () => {
    let n = 0;
    for (const s of deps.registry.all()) if (LIVE_PHASES.has(s.phase)) n++;
    return n;
  };
  mountHealth(app, { loopLag: deps.loopLag, bootId: deps.bootId });
  mountReady(app, {
    now: deps.now,
    bootAt: deps.bootAt,
    draining: deps.draining,
    restored: deps.restored,
    outbox: deps.outbox,
    liveGames,
  });
  mountEmit(app, {
    ...auth,
    io: deps.io,
    userRooms: deps.userRooms,
    appEnv: deps.appEnv,
    ...(deps.onEmitParse ? { onParse: deps.onEmitParse } : {}),
    ...(deps.onUserEmit ? { onUserEmit: deps.onUserEmit } : {}),
    ...(deps.hookAlways ? { hookAlways: deps.hookAlways } : {}),
    ...(deps.tournamentRuntime
      ? { onTournamentEmit: (event: string, data: Record<string, unknown>) => deps.tournamentRuntime?.()?.onEmit(event, data) }
      : {}),
  });
  mountTournamentEvent(app, { ...auth, tournaments: deps.tournaments, legacyFallback: deps.legacyTournamentFallback });
  mountBroadcast(app, { ...auth, announceRestart: deps.announceRestart, io: deps.io });
  mountDrain(app, {
    ...auth,
    requestDrain: deps.requestDrain,
    activeTournaments: () => deps.tournamentRuntime?.()?.activeCount() ?? 0,
  });
  mountTournamentRoutes(app, { ...auth, runtime: () => deps.tournamentRuntime?.() ?? null });
  mountLoad(app, { ...auth, io: deps.io, loopLag: deps.loadLag, liveGames, draining: deps.draining });
  if (deps.presence) mountPresence(app, { ...auth, presence: deps.presence });
  mountMetrics(app, {
    ...auth,
    io: deps.io,
    registry: deps.registry,
    loopLag: deps.loopLag,
    outbox: deps.outbox,
    restored: deps.restored,
    bootId: deps.bootId,
    tournaments: () => deps.tournamentRuntime?.()?.metricsSnapshot() ?? null,
  });
}
