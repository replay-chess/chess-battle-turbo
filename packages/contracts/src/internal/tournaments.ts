// Internal tournament contracts (phase-12 plan §7.4 INT-9/10/11, §7.5 WS-7, §8.2, §8.3, §8.7; D12-4, D12-10, D12-15).
// Server-only (the `@repo/contracts/internal` lint rule keeps this module out of client code).
//
// Callers and receivers:
// - INT-9/10/11 are web routes (`/api/internal/tournaments/*`, `auth: "internal"`), called by the socket server signed
//   with kid `ws` (WEB/lib/auth/internal-socket.ts verifies; interface check §1.2). Every body carries `v: 1`; every
//   route is idempotent and safe to retry (the socket's outbox retries with 1, 2, 4 … 60 s backoff).
// - WS-7 `POST /internal/tournaments/schedule` is a socket route, called by the web from `after()` signed with kid
//   `web` (./auth.ts INTERNAL_POLICY). While the socket's TOURNAMENT_ENGINE is off it answers 202 `{ armed: 0 }`.
//
// Times are ISO-8601 UTC (`IsoDateTime`) like every web route; the socket converts them to epoch ms once.
import { z } from "zod";
import { IsoDateTime, Ref, Slug } from "../http/common";
import { StandingRow, TOURNAMENT_CLOCKS, TOURNAMENT_POOLS, TOURNAMENT_POSITIONS_MAX } from "../http/tournaments";

const nonNeg = () => z.number().int().min(0);
/** A bigint id as a decimal string (JSON has no bigint). */
const BigIntString = z.string().regex(/^\d{1,20}$/);

/** The body version every INT-9/10/11 and WS-7 body carries. */
export const TOURNAMENT_INTERNAL_V = 1 as const;
const V = z.literal(TOURNAMENT_INTERNAL_V);

/** Pairs per INT-10 call (`TOURNAMENT_PAIR_BATCH` default and ceiling). */
export const TOURNAMENT_PAIR_BATCH_MAX = 8;
/** Items per WS-7 push. */
export const SCHEDULE_PUSH_MAX = 20;
/** INT-9 lists LOBBY tournaments starting within this window (plus every ACTIVE one). */
export const SCHEDULE_HORIZON_MS = 7 * 24 * 60 * 60 * 1000;
/** An existing game between exactly this pair created less than this long ago is INT-10's idempotent retry answer. */
export const PAIRING_RETRY_WINDOW_MS = 120_000;

export const TOURNAMENT_INTERNAL_PATHS = {
  /** INT-9 (web). */
  schedule: "/api/internal/tournaments/schedule",
  /** INT-10 (web). */
  pairings: (slug: string) => `/api/internal/tournaments/${slug}/pairings`,
  /** INT-11a (web). */
  start: (slug: string) => `/api/internal/tournaments/${slug}/start`,
  /** INT-11b (web). */
  finalize: (slug: string) => `/api/internal/tournaments/${slug}/finalize`,
  /** WS-7 (socket). */
  socketSchedule: "/internal/tournaments/schedule",
} as const;

// ── INT-9 schedule / WS-7 items ─────────────────────────────────────────────────────────────────────────────────────
/**
 * What the socket's runtime, scheduler and pairer need of one tournament (D12-10). `id` is internal only (the socket's
 * direct participant read). `maxGameSec` is DOM `maxGameSec(clock)` (plan §8.7); `startDelays` counts the one
 * 10-minute delay. INT-9 lists only tournaments with a slug (created through ADM-8b or backfilled; D-E).
 */
export const ScheduleItem = z.strictObject({
  v: V,
  slug: Slug,
  ref: Ref,
  id: BigIntString,
  status: z.enum(["lobby", "active"]),
  name: z.string().max(100),
  startsAt: IsoDateTime,
  endsAt: IsoDateTime.nullable(),
  lobbyOpensAt: IsoDateTime,
  lateJoinUntil: IsoDateTime.nullable(),
  durationMinutes: z.number().int().min(1),
  positions: z
    .array(z.strictObject({ order: z.number().int().min(0), fen: z.string().max(100), label: z.string().max(80) }))
    .min(1)
    .max(TOURNAMENT_POSITIONS_MAX),
  /**
   * `preset` null: a clock outside the three presets, which only a legacy tournament can have (the legacy create route
   * took any time control; B7 gives it a slug). The socket needs only the seconds (verify-2 correctness 3).
   */
  clock: z.strictObject({ preset: z.enum(TOURNAMENT_CLOCKS).nullable(), initialSeconds: z.number().int().min(1), incrementSeconds: nonNeg() }),
  pool: z.enum(TOURNAMENT_POOLS),
  maxGameSec: z.number().int().min(1),
  startDelays: z.number().int().min(0).max(1),
  participantCount: nonNeg(),
  maxParticipants: z.number().int().min(2).nullable(),
});
export type ScheduleItem = z.infer<typeof ScheduleItem>;

/** INT-9 `GET /api/internal/tournaments/schedule` (Data Cache, tag `tournaments:schedule`; ≤ 20 KB, §9.4). */
export const ScheduleData = z.strictObject({ items: z.array(ScheduleItem).max(200) });
export type ScheduleData = z.infer<typeof ScheduleData>;

/**
 * WS-7 `POST /internal/tournaments/schedule` body: upserts the runtime for each slug and re-arms its timers; `removed`
 * slugs (cancelled, finalized) are dropped. The socket emits `started` / `updated` / `cancelled` / `ending_soon` to the
 * room when the status or the times changed.
 */
export const ScheduleUpsertBody = z
  .strictObject({
    v: V,
    items: z.array(ScheduleItem).max(SCHEDULE_PUSH_MAX),
    removed: z.array(z.strictObject({ slug: Slug, reason: z.enum(["cancelled", "finalized"]) })).max(SCHEDULE_PUSH_MAX).optional(),
  })
  .refine((b) => b.items.length + (b.removed?.length ?? 0) >= 1, { message: "nothing to schedule" });
export type ScheduleUpsertBody = z.infer<typeof ScheduleUpsertBody>;

/** WS-7 202 answer: how many tournaments have armed timers after the push (0 while TOURNAMENT_ENGINE is off). */
export const ScheduleUpsertResult = z.strictObject({ armed: nonNeg() });
export type ScheduleUpsertResult = z.infer<typeof ScheduleUpsertResult>;

// ── INT-10 pairings ─────────────────────────────────────────────────────────────────────────────────────────────────
/** `clientPairId`: the pairer's id for one pairing, reused on a transport retry (the idempotency key, §8.3). */
export const ClientPairId = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);

export const PairingsBody = z.strictObject({
  v: V,
  pairs: z
    .array(z.strictObject({ whiteRef: Ref, blackRef: Ref, clientPairId: ClientPairId }))
    .min(1)
    .max(TOURNAMENT_PAIR_BATCH_MAX),
});
export type PairingsBody = z.infer<typeof PairingsBody>;

const Iso = IsoDateTime;
const LiveSide = z.strictObject({
  userId: BigIntString,
  ref: Ref,
  name: z.string().max(100),
  rating: z.number().int().nullable(),
  title: z.string().max(10).nullable(),
  avatarUrl: z.string().max(500).nullable(),
});
const PoolRatingWire = z.strictObject({
  rating: z.number(),
  rd: z.number(),
  volatility: z.number(),
  games: nonNeg(),
  peak: z.number().nullable(),
  peakAt: Iso.nullable(),
  seededFrom: z.string().max(40).nullable(),
  seedRating: z.number().nullable(),
  seedRd: z.number().nullable(),
  updatedAt: Iso,
});

/**
 * P2's `LiveGameRecord` (`@repo/db/live` loadLiveGame) as JSON, so the socket opens the session without a read: every
 * bigint is a decimal string, every Date an ISO string, the enums keep their DB values, `meta` is the raw `games.meta`
 * object (the socket parses it with `parseGameMeta`). The web serialises with the DB package's record, the socket
 * revives it; both sides round-trip test it (C2 and D).
 */
export const LiveGameRecordWire = z.strictObject({
  id: BigIntString,
  ref: Ref,
  status: z.enum(["WAITING_FOR_OPPONENT", "IN_PROGRESS", "COMPLETED", "CANCELLED", "EXPIRED", "ABORTED"]),
  mode: z.enum(["LEGEND_BOT", "BOT", "FRIEND", "ONLINE", "TOURNAMENT"]).nullable(),
  rated: z.boolean(),
  timeClass: z.enum(["BULLET", "BLITZ", "RAPID", "CLASSICAL", "DAILY", "UNTIMED"]).nullable(),
  startingFen: z.string().max(100),
  startPly: nonNeg(),
  studySeconds: nonNeg(),
  initialTimeSeconds: nonNeg(),
  incrementSeconds: nonNeg(),
  moves: z.string().max(10_000),
  moveClocksMs: z.array(nonNeg()).max(1_200),
  plyCount: nonNeg(),
  fen: z.string().max(100).nullable(),
  whiteTimeMs: nonNeg().nullable(),
  blackTimeMs: nonNeg().nullable(),
  clockRunning: z.enum(["w", "b"]).nullable(),
  phase: z.enum(["WAITING", "STUDY", "FIRST_MOVE", "PLAYING", "ENDED"]).nullable(),
  phaseEndsAt: Iso.nullable(),
  lastMoveAt: Iso.nullable(),
  startedAt: Iso.nullable(),
  completedAt: Iso.nullable(),
  createdAt: Iso,
  expiresAt: Iso,
  endMethod: z.string().max(40).nullable(),
  outcome: z.enum(["WHITE", "BLACK", "DRAW", "NONE"]).nullable(),
  botElo: z.number().int().nullable(),
  creatorId: BigIntString.nullable(),
  opponentId: BigIntString.nullable(),
  rematchOfId: BigIntString.nullable(),
  rematchOfRef: Ref.nullable(),
  chessPositionId: BigIntString.nullable(),
  openingId: BigIntString.nullable(),
  tournament: z.strictObject({ id: BigIntString, ref: Ref, name: z.string().max(100) }).nullable(),
  meta: z.record(z.string(), z.unknown()).nullable(),
  white: LiveSide.nullable(),
  black: LiveSide.nullable(),
  whiteName: z.string().max(100).nullable(),
  blackName: z.string().max(100).nullable(),
  whiteRating: z.number().int().nullable(),
  blackRating: z.number().int().nullable(),
  ratings: z
    .strictObject({ pool: z.enum(["BULLET", "BLITZ", "RAPID"]), w: PoolRatingWire.nullable(), b: PoolRatingWire.nullable() })
    .nullable()
    .optional(),
});
export type LiveGameRecordWire = z.infer<typeof LiveGameRecordWire>;

/** Why one pair was refused; the pairer returns both players to the pool with their original `since`. */
export const PAIRING_REFUSALS = ["not_participant", "in_game", "ended", "not_member"] as const;
export type PairingRefusal = (typeof PAIRING_REFUSALS)[number];

export const PairingResult = z.discriminatedUnion("ok", [
  z.strictObject({ clientPairId: ClientPairId, ok: z.literal(true), game: LiveGameRecordWire }),
  z.strictObject({ clientPairId: ClientPairId, ok: z.literal(false), code: z.enum(PAIRING_REFUSALS) }),
]);
export type PairingResult = z.infer<typeof PairingResult>;

/** One result per pair, in request order. */
export const PairingsData = z.strictObject({ results: z.array(PairingResult).min(1).max(TOURNAMENT_PAIR_BATCH_MAX) });
export type PairingsData = z.infer<typeof PairingsData>;

// ── INT-11a start, INT-11b finalize ─────────────────────────────────────────────────────────────────────────────────
/** `at`: the scheduler's planned instant (the route uses its own clock; `at` is logged and bounds clock skew). */
export const InternalStartBody = z.strictObject({ v: V, at: IsoDateTime });
export type InternalStartBody = z.infer<typeof InternalStartBody>;

export const InternalStartData = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("started"), startedAt: IsoDateTime, endsAt: IsoDateTime, lateJoinUntil: IsoDateTime }),
  z.strictObject({ outcome: z.literal("delayed"), startsAt: IsoDateTime }),
  z.strictObject({ outcome: z.literal("cancelled"), reason: z.literal("not_enough_players") }),
  z.strictObject({ outcome: z.literal("noop"), status: z.enum(["lobby", "active", "completed", "cancelled"]) }),
]);
export type InternalStartData = z.infer<typeof InternalStartData>;

/** `forced`: the fallback at `endsAt + maxGameSec`; games still running are not scored (plan §8.7 (c)). */
export const InternalFinalizeBody = z.strictObject({ v: V, at: IsoDateTime, forced: z.boolean() });
export type InternalFinalizeBody = z.infer<typeof InternalFinalizeBody>;

/** A second call returns the stored result (guard `finalizedAt IS NULL`). */
export const InternalFinalizeData = z.strictObject({ finalVersion: nonNeg(), podium: z.array(StandingRow).max(3) });
export type InternalFinalizeData = z.infer<typeof InternalFinalizeData>;
