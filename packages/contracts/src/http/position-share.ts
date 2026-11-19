// Shared positions `/s/<code>` (phase-09 plan §7.1 SP-1…3, §7.2, §8.10, §11.1–§11.3; interface check §0.18). The file is
// `position-share.ts` because P3 owns `share.ts` (REVIEW shares). Both kinds live in P3's `shares` table and use P3's
// lower-case share code (R25), so `ShareCode` and the cache tag come from ./share.ts.
//
// The public projection carries the FEN, the sharer's display name (unless hidden) and a sanitised note only: never
// the game ref, the opponent or the moves of a shared game position (§11.2 "Private-game data leaking").
import { z } from "zod";
import { Color, FenLoose, IsoDateTime, Ref } from "./common";
import { PositionSlug, Username } from "./challenges";
import { SHARE_NOTE_INPUT_MAX, SHARE_NOTE_MAX } from "./play-paths";
import { ShareCode } from "./share";

export {
  POSITION_SHARE_CDN_MAX_AGE_SEC,
  POSITION_SHARE_CDN_SWR_SEC,
  POSITION_SHARE_CREATE_LIMIT,
  POSITION_SHARE_DAILY_CAP,
  POSITION_SHARE_DEFAULT_TC,
  POSITION_SHARE_STALE_MS,
  positionShareImagePath,
  positionSharePath,
  SHARE_NOTE_INPUT_MAX,
  SHARE_NOTE_MAX,
} from "./play-paths";

// ── SP-1 `POST /api/shared-positions` (+ Idempotency-Key) → 201 SharePositionCreateData ────────────────────────────
export const SharePositionCreateBody = z
  .strictObject({
    /** A practice position (the catalogue's FEN). */
    positionSlug: PositionSlug.optional(),
    /** A raw position (compare view, analysis). Legality is checked on the server (422 illegal_position). */
    fen: FenLoose.optional(),
    /** A position from one of the viewer's own finished games, at `sourcePly`. */
    sourceGameRef: Ref.optional(),
    sourcePly: z.number().int().min(0).max(1_000).optional(),
    note: z.string().max(SHARE_NOTE_INPUT_MAX).optional(),
  })
  .refine((b) => [b.positionSlug, b.fen, b.sourceGameRef].filter((v) => v !== undefined).length === 1, {
    message: "Exactly one source",
  })
  .refine((b) => !b.sourceGameRef || b.sourcePly !== undefined, { path: ["sourcePly"], message: "Required with sourceGameRef" })
  .refine((b) => b.sourcePly === undefined || b.sourceGameRef !== undefined, { path: ["sourcePly"], message: "Only with sourceGameRef" });
export type SharePositionCreateBody = z.infer<typeof SharePositionCreateBody>;
export type SharePositionCreateInput = z.input<typeof SharePositionCreateBody>;

export const SharePositionCreateData = z.object({
  code: ShareCode,
  /** Absolute: `${appOrigin()}/s/<code>`. */
  url: z.url(),
});
export type SharePositionCreateData = z.infer<typeof SharePositionCreateData>;

export const SharePositionCodeParams = z.object({ code: ShareCode });
export type SharePositionCodeParams = z.infer<typeof SharePositionCodeParams>;

// ── SP-2 `GET /api/shared-positions/{code}` → SharePublic (public-static; 410 gone `revoked`) ────────────────────────
export const SharePublic = z.object({
  code: ShareCode,
  fen: FenLoose,
  sideToMove: Color,
  /** "Kasparov vs Topalov, 1999" · "From Martin's game" · null for a raw FEN. */
  title: z.string().max(80).nullable(),
  /** "After 23…Qd6" · "Move 23 · White to move" · "White to move". */
  subtitle: z.string().max(40).nullable(),
  themes: z.array(z.string().max(24)).max(4),
  note: z.string().max(SHARE_NOTE_MAX).nullable(),
  /** Null when the sharer deleted their account or hid their name (`showUsername = false`). */
  sharer: z.object({ displayName: z.string().max(40), username: Username.nullable(), ref: Ref }).nullable(),
  /** A practice position: "Play vs Bot" starts from it by slug. */
  positionSlug: PositionSlug.nullable(),
  defaultTc: z.object({ initialSeconds: z.number().int().min(0), incrementSeconds: z.number().int().min(0) }),
  imageVersion: z.number().int().min(1),
  createdAt: IsoDateTime,
});
export type SharePublic = z.infer<typeof SharePublic>;

/** 409 `conflict` from SP-1 (`live_game`: the source game is still in progress). */
export const SharePositionConflictDetails = z.object({ reason: z.literal("live_game") });
/** 410 `gone` from SP-2. */
export const SharePositionGoneDetails = z.object({ reason: z.literal("revoked") });
