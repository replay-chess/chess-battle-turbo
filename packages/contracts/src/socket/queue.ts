// Matchmaking over the socket (phase-09 plan §7.3, §8.2, §5.3 queue row, §5.5; interface check §0.12). The two commands
// are entries of the single command table (./commands.ts `COMMANDS`); their payloads, acks and the four queue events
// are defined here. Queue events are emitted by the socket server itself (never through `/internal/emit`):
// `queue:status`, `queue:timeout` and `queue:moved` to the joining socket only (`sender`), `queue:matched` to the user
// room of both players, so every tab of a matched user hears it (registry.ts `QUEUE_EVENT_SPECS`).
//
// Backward compatible: a P2 client never sends `queue:*` and never receives a queue event; the commands are additive
// rows, and server → client objects are not strict (readers ignore fields they do not know).
import { z } from "zod";
import { PositionPreview, TcGroup } from "../http/challenges";
import { Ref } from "../http/common";
import { TcPreset } from "../http/preferences";
import { DISPLAY_NAME_MAX } from "./limits";

const EpochMs = z.number().int().min(0);
const Rating = z.number().int().min(0).max(4_000);

/**
 * A bucket key as game-core builds it (`PKG/game-core/src/matchmaking/bucket-key.ts`: pool, preset, start, and in
 * APP_ENV=test the token's `e2eRun` prefix). Opaque to the client: it is echoed back in `queue:timeout`.
 */
export const PoolKey = z.string().regex(/^[A-Za-z0-9_+:.-]{1,160}$/);
export type PoolKey = z.infer<typeof PoolKey>;

/** Where a queued game starts: the position of the day from the legend pool, or the standard start. */
export const QueuePosition = z.enum(["legend", "start"]);
export type QueuePosition = z.infer<typeof QueuePosition>;

/**
 * Colour wish as the socket protocol spells colours. fix-r25 (owner 2026-12-31): Online games are always a random
 * colour; the server accepts any of these from an older client and treats it as "random".
 */
export const QueueColor = z.enum(["w", "b", "random"]);
export type QueueColor = z.infer<typeof QueueColor>;

/**
 * The rating window the matchmaker pairs inside: ±100 at join, then wider step by step (fix-r25: ±200 at 20 s, +100
 * every 10 s to ±500, any rating from 60 s). Once unlimited the server adds `any: true` and keeps the last limited
 * window in `min` / `max` / `plusMinus`, so a client that does not know `any` still shows a valid range.
 */
export const QueueRange = z.object({
  min: Rating,
  max: Rating,
  plusMinus: z.number().int().min(0).max(1_000),
  any: z.literal(true).optional(),
});
export type QueueRange = z.infer<typeof QueueRange>;

// ── Commands (client → server) ──────────────────────────────────────────────────────────────────────────────────────
/**
 * `since` = the original `joinedAt` of a search this tab is resuming after a reconnect; honoured when it is within the
 * last QUEUE_SINCE_MAX_MS and the bucket key is unchanged, so the wait time (and the widening) carries over.
 */
export const QueueJoinCommand = z.object({
  tc: TcPreset,
  position: QueuePosition,
  /** fix-r25: ignored (every entry is "random"); optional so a client may stop sending it once every server takes that. */
  color: QueueColor.optional(),
  since: EpochMs.optional(),
});
export type QueueJoinCommand = z.infer<typeof QueueJoinCommand>;

export const QueueLeaveCommand = z.object({});
export type QueueLeaveCommand = z.infer<typeof QueueLeaveCommand>;

/** The positive `queue:join` ack (≤ QUEUE_JOIN_ACK_BUDGET bytes). Position, study length and pool are fixed by the bucket. */
export const QueueJoinOk = z.object({
  ok: z.literal(true),
  poolKey: PoolKey,
  pool: TcGroup,
  preset: TcPreset,
  joinedAt: EpochMs,
  serverNow: EpochMs,
  rating: z.object({ value: Rating, provisional: z.boolean() }),
  range: QueueRange,
  /** When the window first widens (`queue:status`; one more `queue:status` follows for every later step). */
  widenAt: EpochMs,
  /** When neighbouring presets of the same group merge; null while merging is switched off (owner decision D20). */
  mergeAt: EpochMs.nullable(),
  /** When the search gives up (`queue:timeout`, then the "Play a bot" fallback). */
  timeoutAt: EpochMs,
  studySeconds: z.union([z.literal(0), z.literal(30)]),
  /** The position of the day for `position: "legend"`; null for the standard start. */
  preview: PositionPreview.nullable(),
});
export type QueueJoinOk = z.infer<typeof QueueJoinOk>;

export const QueueLeaveOk = z.object({ ok: z.literal(true) });
export type QueueLeaveOk = z.infer<typeof QueueLeaveOk>;

// ── Events (server → client) ────────────────────────────────────────────────────────────────────────────────────────
/**
 * At every widening step (fix-r25; before it: once, at the widen time): `range` is the window from now on (`any` once
 * unlimited); `merged` is false while preset merging is off (D20).
 */
export const QueueStatusEvent = z.object({
  widened: z.literal(true),
  range: QueueRange,
  merged: z.boolean(),
  group: TcGroup,
});
export type QueueStatusEvent = z.infer<typeof QueueStatusEvent>;

/**
 * The opponent as the match-found screen shows them. The plan sketched a full P2 `PlayerView`; its presence fields
 * (`isBot`, `online`, `graceEndsAt`, `ready`) mean nothing before the game exists and the event has a byte budget, so
 * the event carries the identity part only (the game's own `PlayerView` arrives with `game:join`).
 */
export const QueueOpponent = z.object({
  ref: Ref,
  displayName: z.string().min(1).max(DISPLAY_NAME_MAX),
  initials: z.string().max(3),
  avatarUrl: z.string().max(500).nullable(),
  /** The pool rating the pairing used (rounded). */
  rating: Rating,
  provisional: z.boolean(),
});
export type QueueOpponent = z.infer<typeof QueueOpponent>;

/**
 * Both players' user rooms. `startsAt` = server time the study phase may begin (match-found countdown); the clock
 * values follow from `preset`, the position and study length from the join ack (no FEN, no card, no clock block).
 */
export const QueueMatchedEvent = z.object({
  gameRef: Ref,
  you: z.enum(["w", "b"]),
  opponent: QueueOpponent,
  preset: TcPreset,
  /** Paired across neighbouring presets of the group (D20). */
  merged: z.boolean(),
  rated: z.boolean(),
  /**
   * A rated search paired as casual because the pair played its rated games of the last 24 h (plan §8.5 rule 5): the
   * match card says why (verify-2 UI #6). Absent otherwise (a short key: the event's size budget).
   */
  pairCap: z.literal(true).optional(),
  startsAt: EpochMs,
  serverNow: EpochMs,
});
export type QueueMatchedEvent = z.infer<typeof QueueMatchedEvent>;

export const QueueTimeoutEvent = z.object({ searchedMs: z.number().int().min(0), poolKey: PoolKey });
export type QueueTimeoutEvent = z.infer<typeof QueueTimeoutEvent>;

/**
 * fix-r5 F14 (staging 2026-12-16 m13: the search said "We widened the range" while the real wait was the skip of the
 * opponent just played): once per search, when the member's only compatible opponent in the queue is the one they
 * finished a game with less than RECENT_OPPONENT_MS ago, which the queue does not pair again before `until` (unless
 * someone new joins). A separate event, so a client that does not know it simply ignores it.
 */
export const QueueHeldEvent = z.object({ reason: z.literal("recent_opponent"), until: EpochMs });
export type QueueHeldEvent = z.infer<typeof QueueHeldEvent>;

/** A newer `queue:join` of the same user (another tab) replaced this socket's entry ("Search here instead"). */
export const QueueMovedEvent = z.object({});
export type QueueMovedEvent = z.infer<typeof QueueMovedEvent>;

/** The queue events by wire name (registry.ts routes them). */
export const QUEUE_EVENTS = {
  "queue:status": QueueStatusEvent,
  "queue:matched": QueueMatchedEvent,
  "queue:timeout": QueueTimeoutEvent,
  "queue:moved": QueueMovedEvent,
  "queue:held": QueueHeldEvent,
} as const;
export type QueueEventName = keyof typeof QUEUE_EVENTS;
export type QueueEventPayload<N extends QueueEventName> = z.output<(typeof QUEUE_EVENTS)[N]>;

// ── Timing the client needs (the matchmaker's constants live in game-core's matchmaking config) ────────────────────
/** `since` older than this starts a new search (the server ignores it). */
export const QUEUE_SINCE_MAX_MS = 130_000;
/** `queue:join` per user (the command's own window in COMMANDS). */
export const QUEUE_JOIN_MIN_INTERVAL_MS = 2_000;

/**
 * The client's re-subscription key for `RealtimeConnection.room(key, join, leave)` (WEB/lib/realtime/connection.ts):
 * after every reconnect the connection re-runs the join, which re-sends `queue:join {…, since}`. It names a client
 * subscription, not a server room (rooms are built only by ./rooms.ts `ROOM`).
 */
export function queueSub(poolKey: string): `queue:${string}` {
  return `queue:${poolKey}`;
}
