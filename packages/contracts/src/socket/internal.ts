// Bodies and responses of the socket server's HTTP endpoints (phase-02 plan §7.5). Every `/internal/*` request is
// signed with ../internal/auth.ts. Request bodies are strict: an unknown key is a 400, so the retired `{ room }` and
// `rooms[]` emit shapes can never be half-accepted (consistency R-07).
import { z } from "zod";
import { Ref } from "../http/common";
import { SystemNoticeV1 } from "../http/system";
import { BROADCAST_NOTICE_MAX_S, BROADCAST_NOTICE_MIN_S, EMIT_MAX_TARGETS } from "./limits";
import { RoomNameSchema } from "./rooms";

// ── POST /internal/emit ─────────────────────────────────────────────────────────────────────────────────────────
/** One target: a room built with ROOM, or a user (→ ROOM.user(userRef)). */
export const EmitTarget = z.union([z.strictObject({ room: RoomNameSchema }), z.strictObject({ userRef: Ref })]);
export type EmitTarget = z.infer<typeof EmitTarget>;

/**
 * The only emit body shape (B20 `targets[]`). `event` must be in the emit registry (registry.ts) and in the caller
 * kid's allow-list; `data` is parsed against the event's schema only after empty-room targets are dropped (AP-10).
 */
export const EmitBody = z.strictObject({
  v: z.literal(1),
  targets: z.array(EmitTarget).min(1).max(EMIT_MAX_TARGETS),
  event: z.string().regex(/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/).max(64),
  data: z.unknown(),
  /** Remembered EMIT_DEDUPE_TTL_MS; a repeat is answered 202 without a second delivery. */
  dedupeKey: z.string().min(1).max(120).optional(),
});
export type EmitBody = z.infer<typeof EmitBody>;

/** 202. `delivered` = targets that had at least one socket. */
export const EmitResponse = z.object({ delivered: z.number().int().min(0), deduped: z.boolean().optional() });
export type EmitResponse = z.infer<typeof EmitResponse>;

// ── POST /internal/broadcast, /internal/drain (kid ops) ─────────────────────────────────────────────────────────
/** P2's restart notice (phase-02 plan 7.5), unchanged: strict, 5..600 s. */
export const RestartBroadcastBody = z.strictObject({
  v: z.literal(1),
  type: z.literal("restart"),
  inSeconds: z.number().int().min(BROADCAST_NOTICE_MIN_S).max(BROADCAST_NOTICE_MAX_S),
});
export type RestartBroadcastBody = z.infer<typeof RestartBroadcastBody>;

/**
 * P11 (phase-11 plan §7.2, §7.5; D10): the maintenance notice for every open tab. The socket server keeps it as its
 * `currentNotice` and sends `system:notice` to every socket; `notice: null` clears it. Strict like P2's arm.
 */
export const NoticeBroadcastBody = z.strictObject({
  v: z.literal(1),
  type: z.literal("notice"),
  notice: SystemNoticeV1.nullable(),
});
export type NoticeBroadcastBody = z.infer<typeof NoticeBroadcastBody>;

/** The broadcast body, by `type` (P2 `restart`, P11 `notice`). */
export const BroadcastBody = z.discriminatedUnion("type", [RestartBroadcastBody, NoticeBroadcastBody]);
export type BroadcastBody = z.infer<typeof BroadcastBody>;

export const BroadcastResponse = z.object({ restartAt: z.number().int(), rooms: z.number().int().min(0) });
export type BroadcastResponse = z.infer<typeof BroadcastResponse>;

/** 202 to a `notice` broadcast (phase-11 plan §7.5): `sockets` = how many sockets the event was sent to. */
export const NoticeBroadcastResponse = z.object({ ok: z.literal(true), sockets: z.number().int().min(0) });
export type NoticeBroadcastResponse = z.infer<typeof NoticeBroadcastResponse>;

export const DrainBody = z.strictObject({ v: z.literal(1) });
export type DrainBody = z.infer<typeof DrainBody>;

// ── POST /internal/tournament-event (legacy alias until P12) ────────────────────────────────────────────────────
export const LEGACY_TOURNAMENT_EVENTS = [
  "game_ended",
  "game_started",
  "tournament_started",
  "tournament_ended",
  "player_joined",
] as const;

/** The v1 body (`lib/services/tournament/notify-websocket.ts`); `data` is passed through to the lobby room. */
export const TournamentEventBody = z.object({
  event: z.enum(LEGACY_TOURNAMENT_EVENTS),
  tournamentReferenceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  data: z.unknown().optional(),
});
export type TournamentEventBody = z.infer<typeof TournamentEventBody>;

// ── GET /internal/metrics (kid ops, or web for the P12 admin tile) ──────────────────────────────────────────────
export const MetricsResponse = z.object({
  sockets: z.number().int().min(0),
  games: z.object({ byPhase: z.record(z.string(), z.number().int().min(0)) }),
  outbox: z.object({ depth: z.number().int().min(0), oldestMs: z.number().int().min(0) }),
  loopLag: z.object({ p50: z.number().min(0), p99: z.number().min(0) }),
  rssMb: z.number().min(0),
  restored: z.boolean(),
  bootId: z.string(),
});
export type MetricsResponse = z.infer<typeof MetricsResponse>;

// ── GET /internal/load (kid `wk`; P3 task E2, plan §7.4, P3-D8) ─────────────────────────────────────────────
/**
 * The worker's lag-pause probe, served from the socket's own lag monitor with no I/O. Signed, docker network only (not
 * in the Caddy allow-list). The worker pauses between searches while `loopLagP99Ms` is above its LAG_PAUSE_MS or the
 * socket is draining for a deploy.
 */
export const LoadResponse = z.object({
  /** Event-loop delay p99 (ms) since the last metrics push window reset. */
  loopLagP99Ms: z.number().min(0),
  /** Sessions in study, first_move or playing. */
  liveGames: z.number().int().min(0),
  /** Connected sockets. */
  sockets: z.number().int().min(0),
  /** A restart was announced or the SIGTERM drain runs (no new sessions). */
  draining: z.boolean(),
});
export type LoadResponse = z.infer<typeof LoadResponse>;

// ── POST /internal/presence (kids `web`, `wk`; P10 §8.11, FIX-1) ───────────────────────────────────────────────
/** At most this many refs per presence query. */
export const PRESENCE_QUERY_MAX = 50;
/**
 * Which of these members have a live socket now (the socket's in-memory presence, no I/O). The web asks it before the
 * CHALLENGE notification (the creator watching the game start needs none), the worker before REVIEW_READY (a member
 * on the site sees the review land). Answered from memory; a caller that cannot reach the socket treats everyone as
 * offline (it notifies).
 */
export const PresenceQuery = z.strictObject({
  v: z.literal(1),
  userRefs: z.array(Ref).min(1).max(PRESENCE_QUERY_MAX),
  /** A fresh value per request: two identical queries in one second would otherwise be one signature (replay 401). */
  nonce: z.string().min(1).max(40),
});
export type PresenceQuery = z.infer<typeof PresenceQuery>;
export const PresenceAnswer = z.object({ v: z.literal(1), online: z.array(Ref).max(PRESENCE_QUERY_MAX) });
export type PresenceAnswer = z.infer<typeof PresenceAnswer>;

// ── GET /health, GET /ready (no auth) ───────────────────────────────────────────────────────────────────────────
export const HealthResponse = z.object({ ok: z.boolean(), loopLagMs: z.number().min(0) });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const ReadyResponse = z.object({
  ready: z.boolean(),
  draining: z.boolean(),
  restored: z.boolean(),
  outboxOldestMs: z.number().int().min(0),
  /** Epoch ms of the last successful DB write; null before the first. */
  dbOkAt: z.number().int().nullable(),
});
export type ReadyResponse = z.infer<typeof ReadyResponse>;

/** Error body of the socket server's HTTP endpoints (401 carries no detail). */
export const InternalErrorBody = z.object({
  error: z.object({ code: z.enum(["unauthorized", "forbidden", "validation_failed", "unknown_event", "invalid_data", "internal"]) }),
});
export type InternalErrorBody = z.infer<typeof InternalErrorBody>;
