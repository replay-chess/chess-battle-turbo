// HTTP contracts of Settings › Account (phase-10 plan §7.1 SYS-7, ME-7, ME-13a/b/c, ME-14, ME-15, DEV-2…6; §7.2
// account.ts; §8.6, §8.12, §8.13). Registry entries: registry/account.ts. The internal purge step call (INT-P1) is in
// ../internal/account.ts.
import { z } from "zod";
import { MEMBERSHIP_MANAGERS } from "./billing.plain";
import { IsoDateTime, Ref } from "./common";
import { NotificationKind } from "./notifications";
import { ReplayUsername } from "./players";
import { USERNAME_AVAILABILITY_REASONS, normaliseUsernameInput } from "./profile.rules";

// ── Usernames (SYS-7, ME-7) ─────────────────────────────────────────────────────────────────────────────────────
/** SYS-7 `GET /api/usernames/availability?u=` (any string; `invalid` is an answer, not a 400). */
export const UsernameAvailabilityQuery = z.object({ u: z.string().max(40).transform(normaliseUsernameInput) });
export type UsernameAvailabilityQuery = z.infer<typeof UsernameAvailabilityQuery>;
export const UsernameAvailability = z.object({
  available: z.boolean(),
  reason: z.enum(USERNAME_AVAILABILITY_REASONS).optional(),
  suggestion: ReplayUsername.optional(),
  /** Only with `reason: "cooldown"` (the caller's own next change date). */
  nextChangeAt: IsoDateTime.optional(),
});
export type UsernameAvailability = z.infer<typeof UsernameAvailability>;

/** ME-7 `PATCH /api/me/username`. */
export const UsernameBody = z.strictObject({ username: z.string().max(40).transform(normaliseUsernameInput).pipe(ReplayUsername) });
export type UsernameBody = z.infer<typeof UsernameBody>;
export const UsernameData = z.object({ username: ReplayUsername, usernameKey: z.string().max(20), nextChangeAt: IsoDateTime });
export type UsernameData = z.infer<typeof UsernameData>;

// ── Data export (ME-13a/b/c, §8.13) ─────────────────────────────────────────────────────────────────────────────
export const EXPORT_STATUSES = ["none", "queued", "running", "ready", "failed", "expired"] as const;
export type ExportStatusName = (typeof EXPORT_STATUSES)[number];
/** One export request per this window (counted from the `data_export_jobs` row, so it survives restarts). */
export const EXPORT_COOLDOWN_SEC = 86_400;
/** A READY archive stays downloadable this long. */
export const EXPORT_TTL_DAYS = 7;
/** The presigned download lives this long. */
export const EXPORT_DOWNLOAD_URL_SEC = 600;
/** The archive's entries (the export test asserts exactly these). */
export const EXPORT_ENTRIES = [
  "games.pgn",
  "reviews.json",
  "mistake-bank.json",
  "training-history.json",
  "coach.json",
  "settings.json",
  "profile.json",
  "README.txt",
] as const;
/** The export status fallback poll (socket down, tab visible): 10 s ×6, then 30 s, stop after 30 min (§5.5). */
export const EXPORT_POLL_MS = { first: 10_000, firstCount: 6, then: 30_000, stopAfter: 30 * 60_000 } as const;

export const ExportStatusDTO = z.strictObject({
  ref: Ref.nullable(),
  status: z.enum(EXPORT_STATUSES),
  requestedAt: IsoDateTime.nullable(),
  readyAt: IsoDateTime.nullable(),
  expiresAt: IsoDateTime.nullable(),
  nextAllowedAt: IsoDateTime.nullable(),
});
export type ExportStatusDTO = z.infer<typeof ExportStatusDTO>;

// ── Deletion (ME-14, ME-15, §8.12) ──────────────────────────────────────────────────────────────────────────────
export const DELETION_BLOCKERS = ["in_game", "last_admin", "hosting_tournament"] as const;
export type DeletionBlocker = (typeof DELETION_BLOCKERS)[number];
/** The name shown in place of a deleted member on shared games and finished standings. */
export const DELETED_PLAYER_NAME = "Deleted player";
export const DELETION_SOURCES = ["user", "clerk", "admin"] as const;
export type DeletionSource = (typeof DELETION_SOURCES)[number];
/**
 * The outbox steps of `ACCOUNT_PURGE`, in order. `billing_cancel` ends the subscription at the payment provider;
 * `billing_customer_delete` then deletes (anonymises) the provider's customer (provider-neutral).
 */
export const PURGE_STEPS = ["billing_cancel", "billing_customer_delete", "clerk_delete", "lichess_revoke", "r2_delete", "posthog_delete", "confirmation_email"] as const;
export type PurgeStep = (typeof PURGE_STEPS)[number];
/** `retired_provider`: a subscription the current billing provider does not hold (owner action; never `completedAt`). */
export const PURGE_STEP_STATUSES = ["pending", "done", "skipped", "failed", "retired_provider"] as const;
export type PurgeStepStatus = (typeof PURGE_STEP_STATUSES)[number];

export const DeletionPreview = z.strictObject({
  username: z.string().max(20),
  emailMasked: z.string().max(120),
  counts: z.strictObject({ games: z.number().int(), mistakes: z.number().int(), linkedAccounts: z.number().int() }),
  membership: z.strictObject({
    active: z.boolean(),
    inTrial: z.boolean(),
    periodEnd: IsoDateTime.nullable(),
    /**
     * Who goes on billing it. Deleting the account ends a `web` membership; it cannot end an App Store or Google Play one
     * (only the buyer can), and the apps and the web say so before the delete. Null when nothing is billed: no
     * membership, or a lifetime purchase.
     */
    managedBy: z.enum(MEMBERSHIP_MANAGERS).nullable(),
  }),
  blockers: z.array(z.enum(DELETION_BLOCKERS)).max(DELETION_BLOCKERS.length),
});
export type DeletionPreview = z.infer<typeof DeletionPreview>;

/**
 * ME-15 `DELETE /api/me` body: the typed username (exact match). `appleAuthorizationCode`: the iOS app sends the code of
 * a fresh Sign in with Apple authorization when the account has an Apple sign-in, so the server can revoke its tokens
 * (App Review 5.1.1(v)); single use, five minutes, never stored.
 */
export const DeleteAccountBody = z.strictObject({
  confirm: z.string().max(20),
  appleAuthorizationCode: z.string().min(1).max(400).regex(/^[\x21-\x7e]+$/).optional(),
});
export type DeleteAccountBody = z.infer<typeof DeleteAccountBody>;
export const DeleteAccountData = z.object({ deleted: z.literal(true), emailMasked: z.string().max(120) });
export type DeleteAccountData = z.infer<typeof DeleteAccountData>;

// ── Test hooks (DEV-2…6; `isNonProd()` + `x-e2e-token`, 404 otherwise) ─────────────────────────────────────────
/** DEV-2 `GET /api/dev/jobs?mine=1&kind=`. */
export const DevJobsQuery = z.object({ mine: z.literal("1").optional(), kind: z.string().max(40).regex(/^[A-Z_]+$/).optional() });
export const DevJobsData = z.object({
  items: z
    .array(
      z.object({
        kind: z.string(),
        status: z.string(),
        priority: z.number().int(),
        dedupeKey: z.string().nullable(),
        runAt: IsoDateTime,
        payload: z.unknown(),
        result: z.unknown().nullable(),
      }),
    )
    .max(200),
});
export type DevJobsData = z.infer<typeof DevJobsData>;

/** DEV-3 `POST /api/dev/push-sink/{token}`: the local push sink records what the worker's web-push sent. */
export const PushSinkParams = z.object({ token: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/) });
export const PushSinkData = z.object({ received: z.number().int().min(0) });

/** DEV-4 `GET /api/dev/notifications?kind=` (the caller's rows, newest first). */
export const DevNotificationsQuery = z.object({ kind: NotificationKind.optional() });
export const DevNotificationsData = z.object({
  items: z
    .array(
      z.object({
        id: Ref,
        kind: NotificationKind,
        title: z.string(),
        body: z.string(),
        url: z.string().nullable(),
        pushStatus: z.string(),
        emailStatus: z.string(),
        createdAt: IsoDateTime,
        /** The dry-run transport's record (rendered subject + headers) when the email went out. */
        email: z.unknown().nullable(),
      }),
    )
    .max(100),
});
export type DevNotificationsData = z.infer<typeof DevNotificationsData>;

/** DEV-5 `GET /api/dev/account-deletions/latest` (no PII: hashes and step states only). */
export const DevDeletionData = z.object({
  id: z.string(),
  source: z.enum(DELETION_SOURCES),
  userRefHash: z.string(),
  emailHash: z.string(),
  steps: z.record(z.enum(PURGE_STEPS), z.object({ status: z.enum(PURGE_STEP_STATUSES), attempts: z.number().int() })),
  createdAt: IsoDateTime,
  completedAt: IsoDateTime.nullable(),
});
export type DevDeletionData = z.infer<typeof DevDeletionData>;

/** DEV-6 `POST /api/dev/fixtures/game`: a finished game between the caller and `opponent` from a fixture PGN. */
export const DevGameFixtureBody = z.strictObject({
  opponent: ReplayUsername,
  fixture: z.string().max(80).regex(/^[a-z0-9-]+$/),
  live: z.boolean().optional(),
});
export const DevGameFixtureData = z.object({ gameRef: Ref });
