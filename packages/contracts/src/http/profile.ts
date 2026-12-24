// HTTP contracts of the own profile (phase-10 plan §7.1 ME-6a/b, ME-8, ME-12a/b, P10-1, P10-2; §7.2 profile.ts;
// §8.16). Messages and patterns come from ./profile.rules.ts (zod-free), so the `/profile/edit` form validates with
// the same rules without zod in its bundle. Registry entries: registry/account.ts.
import { z } from "zod";
import { CursorParam, IsoDateTime, Limit, Ref } from "./common";
import { ReplayUsername } from "./players";
import {
  AVATAR_KEY_RE,
  AVATAR_MAX_BYTES,
  AVATAR_TYPES,
  BIO_LINK_RE,
  BIO_MAX,
  COUNTRY_CODE_RE,
  DISPLAY_NAME_MAX,
  DISPLAY_NAME_MIN,
  DISPLAY_NAME_RE,
  MSG,
  PROFILE_VISIBILITIES,
  normaliseBio,
  normaliseDisplayName,
} from "./profile.rules";

export * from "./profile.rules";

/** NFC, trimmed, whitespace collapsed, then 3–24 of letters, digits, spaces, dots and dashes. */
export const DisplayName = z
  .string()
  .transform(normaliseDisplayName)
  .pipe(z.string().min(DISPLAY_NAME_MIN, MSG.nameShort).max(DISPLAY_NAME_MAX, MSG.nameLong).regex(DISPLAY_NAME_RE, MSG.nameChars));

/** Newlines collapsed, ≤ 160, no links. */
export const Bio = z
  .string()
  .transform(normaliseBio)
  .pipe(
    z
      .string()
      .max(BIO_MAX, MSG.bioLong)
      .refine((s) => !BIO_LINK_RE.test(s), MSG.bioLink),
  );

export const ProfileVisibility = z.enum(PROFILE_VISIBILITIES);
export type ProfileVisibility = z.infer<typeof ProfileVisibility>;

export const AvatarChoice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("upload"), key: z.string().regex(AVATAR_KEY_RE) }),
  z.strictObject({ kind: z.literal("initials") }),
]);
export type AvatarChoice = z.infer<typeof AvatarChoice>;

/** ME-6b `PATCH /api/me/profile`. */
export const UpdateProfileBody = z
  .strictObject({
    displayName: DisplayName.optional(),
    bio: Bio.nullable().optional(),
    countryCode: z.string().regex(COUNTRY_CODE_RE).nullable().optional(),
    visibility: ProfileVisibility.optional(),
    avatar: AvatarChoice.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, MSG.nothingToUpdate);
export type UpdateProfileBody = z.infer<typeof UpdateProfileBody>;
export type UpdateProfileInput = z.input<typeof UpdateProfileBody>;

/** ME-6a / ME-6b answer (the edit form's state). */
export const MyProfile = z.strictObject({
  username: ReplayUsername.nullable(),
  displayName: z.string().max(120),
  initials: z.string().max(2),
  bio: z.string().max(BIO_MAX).nullable(),
  countryCode: z.string().length(2).nullable(),
  visibility: ProfileVisibility,
  avatarUrl: z.string().max(500).nullable(),
  /** "Blitz 1184" */
  headlineRating: z.string().max(40).nullable(),
  usernameChangeableAt: IsoDateTime.nullable(),
});
export type MyProfile = z.infer<typeof MyProfile>;

/** ME-8 `POST /api/me/avatar/upload-url`: the declared type and size (the presign signs both). */
export const AvatarUploadBody = z.strictObject({
  contentType: z.enum(AVATAR_TYPES),
  bytes: z.number().int().min(1).max(AVATAR_MAX_BYTES),
});
export type AvatarUploadBody = z.infer<typeof AvatarUploadBody>;
export const AvatarUploadData = z.object({
  uploadUrl: z.url(),
  method: z.literal("PUT"),
  /** The headers the PUT must carry exactly (signed). */
  headers: z.record(z.string(), z.string()),
  key: z.string().regex(AVATAR_KEY_RE),
  publicUrl: z.url(),
  expiresAt: IsoDateTime,
});
export type AvatarUploadData = z.infer<typeof AvatarUploadData>;

// ── Blocks (ME-12a/b) ───────────────────────────────────────────────────────────────────────────────────────────
export const BlockBody = z.strictObject({ username: ReplayUsername });
export type BlockBody = z.infer<typeof BlockBody>;
export const BlockData = z.object({ username: ReplayUsername, blockedAt: IsoDateTime });
export type BlockData = z.infer<typeof BlockData>;
/** `GET /api/me/blocks` (docs/native, 11-profile-settings-onboarding.md B5): newest first, `meta.nextCursor`. */
export const BLOCK_LIST_PAGE = { defaultLimit: 20, maxLimit: 50 } as const;
export const BlockListQuery = z.object({
  cursor: CursorParam,
  limit: Limit(BLOCK_LIST_PAGE.defaultLimit, BLOCK_LIST_PAGE.maxLimit),
});
export type BlockListQuery = z.infer<typeof BlockListQuery>;
export const BlockListItem = z.object({
  /** Null for a player without a handle (an account from before handles, or one being deleted). */
  username: ReplayUsername.nullable(),
  displayName: z.string().max(120),
  avatarUrl: z.string().max(500).nullable(),
  initials: z.string().max(2),
  blockedAt: IsoDateTime,
});
export type BlockListItem = z.infer<typeof BlockListItem>;
export const BlockListData = z.array(BlockListItem);
export type BlockListData = z.infer<typeof BlockListData>;
export const BlockParams = z.object({ username: ReplayUsername });
export type BlockParams = z.infer<typeof BlockParams>;

// ── Own games bulk actions (P10-1, P10-2) ────────────────────────────────────────────────────────────────────────
export const REVIEW_BATCH_MAX = 50;
export const REVIEW_BATCH_SKIP_REASONS = ["not_player", "not_finished", "in_progress", "too_short"] as const;
/** P10-1 `POST /api/me/games/review-batch` (Idempotency-Key header). */
export const ReviewBatchBody = z.strictObject({ refs: z.array(Ref).min(1).max(REVIEW_BATCH_MAX) });
export type ReviewBatchBody = z.infer<typeof ReviewBatchBody>;
export const ReviewBatchData = z.object({
  queued: z.number().int().min(0),
  alreadyDone: z.number().int().min(0),
  skipped: z.array(z.object({ ref: Ref, reason: z.enum(REVIEW_BATCH_SKIP_REASONS) })).max(REVIEW_BATCH_MAX),
});
export type ReviewBatchData = z.infer<typeof ReviewBatchData>;

export const EXPORT_PGN_MAX_REFS = 500;
/** `all=1` stops after this many games and ends with a PGN comment pointing to Account › Download your data. */
export const EXPORT_PGN_ALL_CAP = 2_000;
/** P10-2 `GET /api/me/games/export.pgn?refs=a,b|all=1`. */
export const ExportPgnQuery = z
  .object({
    refs: z
      .string()
      .max(EXPORT_PGN_MAX_REFS * 33)
      .transform((s) => s.split(",").filter(Boolean))
      .pipe(z.array(Ref).min(1).max(EXPORT_PGN_MAX_REFS))
      .optional(),
    all: z.literal("1").optional(),
  })
  .refine((q) => (q.refs ? 1 : 0) + (q.all ? 1 : 0) === 1, "Give refs or all=1");
export type ExportPgnQuery = z.infer<typeof ExportPgnQuery>;

/** `replaychess-{username}-{YYYY-MM-DD}.pgn` (UTC date). */
export function exportPgnFilename(username: string, at: Date): string {
  const safe = username.replace(/[^A-Za-z0-9_]/g, "_");
  return `replaychess-${safe}-${at.toISOString().slice(0, 10)}.pgn`;
}
