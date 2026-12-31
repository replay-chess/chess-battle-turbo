// Friend challenges (phase-09 plan §7.1 CHL-1…5, §7.2, §8.9, §11.1, §11.3; interface check §0.17). Registry entries live
// in registry/play.ts. A challenge is an open link `/join/<code>` (invitee) with a creator page `/play/friend/<code>`.
//
// Public projections (CHL-2, the accept page, the OG image) expose the display name, initials, avatar URL, rating and
// user ref only (§11.3): no ids, no emails, no billing state (a lapsed creator reads `unavailable` without a reason).
import { z } from "zod";
import { Color, FenLoose, IsoDateTime, Ref } from "./common";
import { ShareCode } from "./share";
import { ColorChoice, TcPreset } from "./preferences";

// ── Codes and slugs ─────────────────────────────────────────────────────────────────────────────────────────────────
/** Challenge codes: 8 Crockford base32 characters, upper case (R25), from 5 random bytes (PKG/game-core/src/codes). */
export const CHALLENGE_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CHALLENGE_CODE_LENGTH = 8;
export const ChallengeCode = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/);
export type ChallengeCode = z.infer<typeof ChallengeCode>;

/**
 * A practice position's slug: P8's kebab slugs and, until P8 lands, today's `ChessPosition.referenceId` cuids
 * (interface check §0.17, §6).
 */
export const PositionSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
export type PositionSlug = z.infer<typeof PositionSlug>;

/** `User.username` (P10, R24). Null on every DTO until P10 adds the column. */
export const Username = z.string().regex(/^[A-Za-z0-9_]{3,20}$/);
export type Username = z.infer<typeof Username>;

// Rules, limits, paths and tags (zod-free, so client code can import them): ./play-paths.ts.
export {
  CHALLENGE_ACCEPT_LIMIT,
  CHALLENGE_CDN_MAX_AGE_SEC,
  CHALLENGE_CREATE_LIMIT,
  CHALLENGE_DAILY_CAP,
  CHALLENGE_OPEN_MAX,
  CHALLENGE_PRUNE_AFTER_DAYS,
  CHALLENGE_TTL_HOURS,
  challengeCacheTag,
  challengeEmitDedupeKey,
  challengeImagePath,
  challengeJoinPath,
  challengeSharePath,
  PLAY_WRITE_LIMIT,
} from "./play-paths";

// ── Shared DTO parts ────────────────────────────────────────────────────────────────────────────────────────────────
export const START_FROMS = ["start", "legend", "shared"] as const;
export const ChallengeStartFrom = z.enum(START_FROMS);
export type ChallengeStartFrom = z.infer<typeof ChallengeStartFrom>;

/**
 * A player as anyone holding a link may see them (the plan's `PlayerCard`; renamed because P3's review.ts exports a
 * different `PlayerCard`, and OpenAPI component names are global).
 */
export const ChallengePlayerCard = z.object({
  ref: Ref,
  /** Null until P10 adds `User.username` (R24). */
  username: Username.nullable(),
  displayName: z.string().min(1).max(40),
  initials: z.string().max(2),
  avatarUrl: z.url().nullable(),
  /** The pool rating of the challenge's time control (rounded); null when the player has none. */
  rating: z.number().int().nullable(),
  /** `games < 5` in that pool: the UI appends "?". */
  provisional: z.boolean(),
});
export type ChallengePlayerCard = z.infer<typeof ChallengePlayerCard>;

/** A start position as the accept and share pages preview it (null for the standard start). */
export const PositionPreview = z.object({
  /** Practice positions only; null for a shared FEN. */
  slug: PositionSlug.nullable(),
  /** "Kasparov vs Topalov" */
  name: z.string().max(80),
  /** "Wijk aan Zee" */
  event: z.string().max(80).nullable(),
  year: z.number().int().nullable(),
  sideToMove: Color,
  /** "After 23…Qd6" */
  afterLabel: z.string().max(24).nullable(),
  fen: FenLoose,
});
export type PositionPreview = z.infer<typeof PositionPreview>;

/** The pool a time control is rated in (lower case on the wire; the DB enum is `TimeClass`). */
export const TcGroup = z.enum(["bullet", "blitz", "rapid"]);
export type TcGroup = z.infer<typeof TcGroup>;

export const ChallengeTc = z.object({
  preset: TcPreset,
  initialSeconds: z.number().int().min(0),
  incrementSeconds: z.number().int().min(0),
  /** "5+3" */
  label: z.string().max(12),
  /** "5 min + 3 s per move" */
  long: z.string().max(40),
  group: TcGroup,
});
export type ChallengeTc = z.infer<typeof ChallengeTc>;

// ── CHL-1 `POST /api/challenges` (+ Idempotency-Key) → 201 ChallengeCreateData ─────────────────────────────────────
export const ChallengeCreateBody = z
  .strictObject({
    startFrom: ChallengeStartFrom,
    /** Required when startFrom = legend. */
    positionSlug: PositionSlug.optional(),
    /** Required when startFrom = shared (a P3 share code of kind POSITION). */
    sharedCode: ShareCode.optional(),
    /** The nine hub presets only (no arbitrary clocks). */
    tc: TcPreset,
    color: ColorChoice,
    /** Downgraded to casual by the server when the start is not rated-eligible (§8.5). */
    rated: z.boolean().default(true),
    /**
     * fix-r7: the finished FRIEND / ONLINE game this challenge follows ("New Challenge with <name>" on its result card).
     * The server tells that game's opponent (`challenge:invited` to their user room); the link works as any other.
     */
    rematchOf: Ref.optional(),
  })
  .superRefine((b, ctx) => {
    if (b.startFrom === "legend" && !b.positionSlug) ctx.addIssue({ code: "custom", path: ["positionSlug"], message: "Required" });
    if (b.startFrom === "shared" && !b.sharedCode) ctx.addIssue({ code: "custom", path: ["sharedCode"], message: "Required" });
    if (b.startFrom !== "legend" && b.positionSlug) ctx.addIssue({ code: "custom", path: ["positionSlug"], message: "Unexpected position" });
    if (b.startFrom !== "shared" && b.sharedCode) ctx.addIssue({ code: "custom", path: ["sharedCode"], message: "Unexpected position" });
  });
export type ChallengeCreateBody = z.infer<typeof ChallengeCreateBody>;
export type ChallengeCreateInput = z.input<typeof ChallengeCreateBody>;

/** Statuses a reader sees. `expired` is derived (OPEN past `expiresAt`); `unavailable` = OPEN but the creator lapsed. */
export const CHALLENGE_PUBLIC_STATUSES = ["open", "accepted", "expired", "cancelled", "declined", "unavailable"] as const;
export const ChallengePublicStatus = z.enum(CHALLENGE_PUBLIC_STATUSES);
export type ChallengePublicStatus = z.infer<typeof ChallengePublicStatus>;

// ── CHL-2 `GET /api/challenges/{code}` → ChallengePublic (public-static, 10 s CDN) ──────────────────────────────────
export const ChallengePublic = z.object({
  code: ChallengeCode,
  status: ChallengePublicStatus,
  creator: ChallengePlayerCard,
  tc: ChallengeTc,
  /** Requested AND eligible at creation; the pair cap is applied at accept. */
  rated: z.boolean(),
  /** The invitee plays the other side ("random" stays random until the accept). */
  creatorColor: ColorChoice,
  startFrom: ChallengeStartFrom,
  /** Null for the standard start. */
  position: PositionPreview.nullable(),
  /** 30 when the start is not the initial position (P2 rule). */
  studySeconds: z.union([z.literal(0), z.literal(30)]),
  expiresAt: IsoDateTime,
  createdAt: IsoDateTime,
  /** Accepted only ("Watch the Game"). */
  gameRef: Ref.nullable(),
});
export type ChallengePublic = z.infer<typeof ChallengePublic>;

export const ChallengeCodeParams = z.object({ code: ChallengeCode });
export type ChallengeCodeParams = z.infer<typeof ChallengeCodeParams>;

export const ChallengeCreateData = z.object({
  code: ChallengeCode,
  /** Absolute: `${appOrigin()}/join/<code>`. */
  url: z.url(),
  expiresAt: IsoDateTime,
  challenge: ChallengePublic,
});
export type ChallengeCreateData = z.infer<typeof ChallengeCreateData>;

// ── CHL-3 `POST /api/challenges/{code}/accept` → ChallengeAcceptData ───────────────────────────────────────────────
export const ChallengeAcceptData = z.object({
  gameRef: Ref,
  /** The accepting player's colour. */
  you: Color,
  /** After the pair cap (§8.5). */
  rated: z.boolean(),
});
export type ChallengeAcceptData = z.infer<typeof ChallengeAcceptData>;

// ── Error details the challenge routes answer (codes.ts registers the reasons) ─────────────────────────────────────
/** 409 `conflict` from CHL-3/4/5: `gameRef` with `already_started` and `already_in_game`. */
export const ChallengeConflictDetails = z.object({
  reason: z.enum(["already_started", "own_link", "already_in_game"]),
  gameRef: Ref.optional(),
});
export type ChallengeConflictDetails = z.infer<typeof ChallengeConflictDetails>;

/** 410 `gone` from CHL-3/4. */
export const ChallengeGoneDetails = z.object({ reason: z.enum(["expired", "cancelled", "declined", "creator_unavailable"]) });
export type ChallengeGoneDetails = z.infer<typeof ChallengeGoneDetails>;

/** 429 `rate_limited` from CHL-1: the burst window (`minute`) or the durable daily cap (`day`, reason registered). */
export const PlayRateLimitDetails = z.object({
  window: z.enum(["minute", "day"]),
  reason: z.enum(["challenge_daily_limit", "share_daily_limit"]).optional(),
});
export type PlayRateLimitDetails = z.infer<typeof PlayRateLimitDetails>;
