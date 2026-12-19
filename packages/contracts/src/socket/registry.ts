// The server → client event registry (phase-02 plan §7.4.5, §7.5; api-perf §5 "name registry"). One name, one
// schema, for the whole socket protocol: the game events of events.ts plus the user-room events later phases emit
// through `/internal/emit` (P3 analysis:*, P4 import:*, P10 presence:state, …). A phase adds its events here.
//
// Only events in EMIT_EVENTS may be sent through `/internal/emit`, and only by a kid whose allow-list admits them
// (../internal/auth.ts INTERNAL_POLICY). Game-room events are emitted by the socket server itself and can never be
// injected over HTTP. P2 registers one emit event, `test:echo`, outside production; P3 the analysis events.
import { z } from "zod";
import { ANALYSIS_EVENTS, ANALYSIS_EVENT_BUDGETS, type AnalysisEventName } from "./analysis";
import { GAME_EVENTS, type GameEventName } from "./events";
import { eventBudget } from "./limits";
import { PRESENCE_EVENTS, PRESENCE_STATE_BUDGET, type PresenceEventName } from "./presence";
import { QUEUE_EVENTS, type QueueEventName } from "./queue";
import type { RoomKind } from "./rooms";
import { SYSTEM_EVENT_BUDGETS, SYSTEM_EVENTS, type SystemEventName } from "./system";
import {
  TOURNAMENT_EMIT_EVENTS,
  TOURNAMENT_EVENT_BUDGETS,
  TOURNAMENT_EVENTS,
  type TournamentEmitEventName,
  type TournamentEventName,
} from "./tournament";
import { USER_EVENTS, USER_EVENT_BUDGETS, type UserEventName } from "./user";

/**
 * Where an event goes. `sender` = only the socket that caused it; `all-games` = every game and spectate room;
 * `all-sockets` = every connected socket, including user-room-only (`ent=false`) ones (P11 `system:notice`);
 * `watchers` = the sockets that watch a user's presence with a valid ticket (P10 `presence:state`, ./presence.ts).
 */
export type EventRoute = RoomKind | "sender" | "all-games" | "all-sockets" | "watchers";

export type EventSpec = {
  readonly schema: z.ZodType;
  readonly to: readonly EventRoute[];
  /** Carries the per-room `seq`. */
  readonly seq: boolean;
  /** Serialised size budget in bytes (limits.ts). */
  readonly budget: number;
};

function spec(name: GameEventName, to: readonly EventRoute[], seq: boolean): EventSpec {
  return { schema: GAME_EVENTS[name], to, seq, budget: eventBudget(name) };
}

/** The game protocol (§7.4.5 table). */
export const GAME_EVENT_SPECS = {
  "game:snapshot": spec("game:snapshot", ["sender"], true),
  "game:phase": spec("game:phase", ["game", "spectate"], true),
  "study:ready": spec("study:ready", ["game"], true),
  "move:applied": spec("move:applied", ["game", "spectate"], true),
  "clock:sync": spec("clock:sync", ["game", "spectate"], true),
  "presence:update": spec("presence:update", ["game", "spectate"], true),
  "draw:offered": spec("draw:offered", ["game"], true),
  "draw:declined": spec("draw:declined", ["game"], true),
  "draw:cancelled": spec("draw:cancelled", ["game"], true),
  "game:ended": spec("game:ended", ["game", "spectate"], true),
  "game:result": spec("game:result", ["game"], true),
  "session:hello": spec("session:hello", ["sender"], false),
  "rematch:offered": spec("rematch:offered", ["game"], true),
  "rematch:declined": spec("rematch:declined", ["game"], true),
  "rematch:cancelled": spec("rematch:cancelled", ["game"], true),
  "rematch:expired": spec("rematch:expired", ["game"], true),
  "rematch:started": spec("rematch:started", ["game"], true),
  "spectators:update": spec("spectators:update", ["game", "spectate"], false),
  "game:error": spec("game:error", ["sender"], false),
  "server:restarting": spec("server:restarting", ["all-games"], false),
} as const satisfies Record<GameEventName, EventSpec>;

// ── P9 queue events (phase-09 plan §7.3; ./queue.ts). Emitted by the socket server itself, never through /internal/emit:
// status, timeout and moved go to the joining socket only; matched goes to both players' user rooms (every tab).
function queueSpec<N extends QueueEventName>(name: N, to: readonly EventRoute[]) {
  return { schema: QUEUE_EVENTS[name], to, seq: false, budget: eventBudget(name) } as const;
}

export const QUEUE_EVENT_SPECS = {
  "queue:status": queueSpec("queue:status", ["sender"]),
  "queue:matched": queueSpec("queue:matched", ["user"]),
  "queue:timeout": queueSpec("queue:timeout", ["sender"]),
  "queue:moved": queueSpec("queue:moved", ["sender"]),
  "queue:held": queueSpec("queue:held", ["sender"]),
} as const satisfies Record<QueueEventName, EventSpec>;

// ── P10 presence (phase-10 plan §7.4; ./presence.ts). Emitted by the socket server itself to the watching sockets,
// never through /internal/emit; coalesced to ≤ 1 per 2 s per target.
export const PRESENCE_EVENT_SPECS = {
  "presence:state": { schema: PRESENCE_EVENTS["presence:state"], to: ["watchers"], seq: false, budget: PRESENCE_STATE_BUDGET },
} as const satisfies Record<PresenceEventName, EventSpec>;

// ── P12 arena tournaments (phase-12 plan §7.7; ./tournament.ts). Emitted by the socket server itself, never through
// /internal/emit: the pairing and search events go to the players' user rooms, `cancelled` to the room and the
// searchers' user rooms, everything else to the watchers of `tournament:{slug}`. Budgets: TOURNAMENT_EVENT_BUDGETS.
function tournamentSpec<N extends TournamentEventName>(name: N, to: readonly EventRoute[]) {
  return { schema: TOURNAMENT_EVENTS[name], to, seq: false, budget: TOURNAMENT_EVENT_BUDGETS[name] } as const;
}

export const TOURNAMENT_EVENT_SPECS = {
  "tournament:paired": tournamentSpec("tournament:paired", ["user"]),
  "tournament:search_ended": tournamentSpec("tournament:search_ended", ["user"]),
  "tournament:starting_soon": tournamentSpec("tournament:starting_soon", ["user"]),
  "tournament:started": tournamentSpec("tournament:started", ["tournament"]),
  "tournament:updated": tournamentSpec("tournament:updated", ["tournament"]),
  "tournament:game_started": tournamentSpec("tournament:game_started", ["tournament"]),
  "tournament:game_ended": tournamentSpec("tournament:game_ended", ["tournament"]),
  "tournament:standings_delta": tournamentSpec("tournament:standings_delta", ["tournament"]),
  "tournament:top_board": tournamentSpec("tournament:top_board", ["tournament"]),
  "tournament:ending_soon": tournamentSpec("tournament:ending_soon", ["tournament"]),
  "tournament:ended": tournamentSpec("tournament:ended", ["tournament"]),
  "tournament:cancelled": tournamentSpec("tournament:cancelled", ["tournament", "user"]),
} as const satisfies Record<TournamentEventName, EventSpec>;

/** P12: the two arena events the web emits through /internal/emit after a join or leave commits (TOU-4a/4b). */
function tournamentEmitSpec<N extends TournamentEmitEventName>(name: N) {
  return { schema: TOURNAMENT_EMIT_EVENTS[name], to: ["tournament"], seq: false, budget: TOURNAMENT_EVENT_BUDGETS[name] } as const;
}

// ── Emit events (fan-out through POST /internal/emit) ───────────────────────────────────────────────────────────
/** Dev/test round-trip event for emit.int.test.ts and the post-deploy check. Refused when APP_ENV=production. */
export const TestEchoEvent = z.object({ text: z.string().max(200), at: z.number().int().min(0).optional() });
export type TestEchoEvent = z.infer<typeof TestEchoEvent>;

export type EmitEventSpec = EventSpec & {
  /** Refused by the socket server when APP_ENV=production. */
  readonly devOnly?: boolean;
};

/** A P3 analysis event (./analysis.ts): user rooms only, no per-room seq (the user room's `useq` orders them). */
function analysisSpec<N extends AnalysisEventName>(name: N) {
  return { schema: ANALYSIS_EVENTS[name], to: ["user"], seq: false, budget: ANALYSIS_EVENT_BUDGETS[name] } as const;
}

/** A P4 user event (./user.ts): user rooms only, no per-room seq (phase-04 §7.6). */
function userSpec<N extends UserEventName>(name: N) {
  return { schema: USER_EVENTS[name], to: ["user"], seq: false, budget: USER_EVENT_BUDGETS[name] } as const;
}

export const EMIT_EVENTS = {
  "test:echo": { schema: TestEchoEvent, to: ["user", "game", "spectate", "tournament"], seq: false, budget: 300, devOnly: true },
  // ── P3 server analysis (phase-03 plan §5.11, §7.4). Only the game's member players receive them. The web emits
  // `analysis:queued` (A3/A4) and the socket server emits `analysis:queued` + `games:changed` in-process after a finish;
  // the worker (kid `wk`) emits the rest. INTERNAL_POLICY limits `wk` to these domains.
  "analysis:queued": analysisSpec("analysis:queued"),
  "analysis:progress": analysisSpec("analysis:progress"),
  "analysis:writing": analysisSpec("analysis:writing"),
  "analysis:done": analysisSpec("analysis:done"),
  "analysis:failed": analysisSpec("analysis:failed"),
  "analysis:batch": analysisSpec("analysis:batch"),
  "compare:ready": analysisSpec("compare:ready"),
  "games:changed": analysisSpec("games:changed"),
  // ── P4 import and billing (phase-04 plan §7.6). The worker (kid `wk`, `import:*`) emits the import events; the web
  // (kid `web`) emits `entitlement:changed`. Imports and purges reuse P3's `games:changed`.
  "import:progress": userSpec("import:progress"),
  "import:finished": userSpec("import:finished"),
  "import:failed": userSpec("import:failed"),
  "entitlement:changed": userSpec("entitlement:changed"),
  // P5 (phase-05 plan §7.4): the Mistake Bank events off the analysis path.
  "bank:due_changed": userSpec("bank:due_changed"),
  "mistakes:added": userSpec("mistakes:added"),
  // P6 (phase-06 plan §7.3): the Weakness Profile events, emitted by the worker (kid `wk`, `weakness:*`).
  "weakness:progress": userSpec("weakness:progress"),
  "weakness:ready": userSpec("weakness:ready"),
  // P7 (phase-07 plan §7.9): the worker (kid `wk`, `review:*`) after the REVIEW_TEXT transaction commits.
  "review:text_ready": userSpec("review:text_ready"),
  // P9 (phase-09 plan §7.3, §7.4): the web (kid `web`) answers to a challenge and the synced-preferences version.
  "challenge:accepted": userSpec("challenge:accepted"),
  "challenge:declined": userSpec("challenge:declined"),
  // fix-r7: a new challenge after a finished game, to that game's opponent (CHL-1 `rematchOf`).
  "challenge:invited": userSpec("challenge:invited"),
  "prefs:updated": userSpec("prefs:updated"),
  // P10 (phase-10 plan §5.4, §7.4): the web (kid `web`) emits profile and block changes; the worker (kid `wk`) the
  // export and milestone events. `entitlement:changed` (P4, above) gained an optional `cause`.
  "profile:updated": userSpec("profile:updated"),
  "blocks:changed": userSpec("blocks:changed"),
  "export:ready": userSpec("export:ready"),
  "milestone:awarded": userSpec("milestone:awarded"),
  // P12 (phase-12 plan §7.5 WS-3, §7.7): the web (kid `web`; INTERNAL_POLICY keeps `wk` out) after TOU-4a / TOU-4b
  // commit; the socket's emit pipeline also hands them to the tournament runtime (the standings mirror, §8.5).
  "tournament:player_joined": tournamentEmitSpec("tournament:player_joined"),
  "tournament:player_left": tournamentEmitSpec("tournament:player_left"),
} as const satisfies Record<string, EmitEventSpec>;

export type EmitEventName = keyof typeof EMIT_EVENTS;
export type EmitEventPayload<N extends EmitEventName> = z.output<(typeof EMIT_EVENTS)[N]["schema"]>;

// ── System events (P11, phase-11 plan §7.5; D17) ────────────────────────────────────────────────────────────────
/** Sent by the socket server itself on a signed `ops` broadcast; never through `/internal/emit`. */
function systemSpec<N extends SystemEventName>(name: N) {
  return { schema: SYSTEM_EVENTS[name], to: ["all-sockets"], seq: false, budget: SYSTEM_EVENT_BUDGETS[name] } as const;
}

export const SYSTEM_EVENT_SPECS = {
  "system:notice": systemSpec("system:notice"),
} as const satisfies Record<SystemEventName, EventSpec>;

/** Every server → client event. */
export const SERVER_EVENTS = { ...GAME_EVENT_SPECS, ...QUEUE_EVENT_SPECS, ...EMIT_EVENTS, ...SYSTEM_EVENT_SPECS, ...PRESENCE_EVENT_SPECS, ...TOURNAMENT_EVENT_SPECS } as const;
export type ServerEventName = keyof typeof SERVER_EVENTS;
export type ServerEventPayload<N extends ServerEventName> = z.output<(typeof SERVER_EVENTS)[N]["schema"]>;
export const SERVER_EVENT_NAMES = Object.keys(SERVER_EVENTS) as ServerEventName[];

/**
 * Every event delivered to a `user:{ref}` room carries `useq`, the user's per-process counter (§7.4.1 step 6); the
 * socket server adds it to `data` on delivery. A client that sees a `useq` gap (or a new `bootId` in
 * `session:hello`) refetches the user-level queries.
 */
export const UseqStamp = z.object({ useq: z.number().int().min(1) });
export type WithUseq<T> = T & { useq: number };

/** socket.io typing for `Server<…, ServerToClientEvents>` and the client socket. */
export type ServerToClientEvents = {
  [N in ServerEventName]: (payload: ServerEventPayload<N>) => void;
};

export function isServerEventName(value: unknown): value is ServerEventName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SERVER_EVENTS, value);
}

export function isEmitEventName(value: unknown): value is EmitEventName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EMIT_EVENTS, value);
}

/**
 * Looks up an emit event for `/internal/emit`: `unknown` (→ 422) when it is not registered or is dev-only in
 * production; otherwise its schema (parse `data` with it after dropping empty-room targets).
 */
export function emitEventFor(
  event: string,
  appEnv: string,
): { ok: true; name: EmitEventName; schema: z.ZodType } | { ok: false; reason: "unknown" } {
  if (!isEmitEventName(event)) return { ok: false, reason: "unknown" };
  const entry: EmitEventSpec = EMIT_EVENTS[event];
  if (entry.devOnly && appEnv === "production") return { ok: false, reason: "unknown" };
  return { ok: true, name: event, schema: entry.schema };
}
