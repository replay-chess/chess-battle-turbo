// User-room events of P4 (phase-04 plan §7.6; api-perf AP-10, AP-39, AP-44). Every event goes to `user:{userRef}`
// through P2's `POST /internal/emit {v:1, targets, event, data, dedupeKey?}` and is registered in registry.ts
// EMIT_EVENTS with the schema and budget below. Payloads carry `v: 1` (as P3's analysis events); the socket server
// adds `useq` on delivery, so these objects are not strict.
//
// Emitters (CT/internal/auth.ts INTERNAL_POLICY): the worker (kid `wk`) emits `import:*` and P3's `games:changed`
// (`{v:1}`; reused for imports and purges, no new fields); the web (kid `web`) emits `entitlement:changed`. `wk`
// cannot emit `entitlement:changed`, so a compromised worker cannot fake a membership.
import { z } from "zod";
import { ProviderSlug, ImportErrorCode } from "../http/accounts";
import { Ref } from "../http/common";
import { Entitlement } from "../http/me";
import { ProgressStepKey } from "../http/weakness";
import { ENTITLEMENT_CAUSES } from "../http/billing.plain";
import { USERNAME_RE } from "../http/profile.rules";

const Count = z.int().min(0);

// ── Cadence (worker side, §7.6) ─────────────────────────────────────────────────────────────────────────────────
/** `import:progress` while reading: every this many games … */
export const IMPORT_PROGRESS_EVERY_GAMES = 250;
/** … or this often, whichever comes first; saving emits after each 100-game statement. Coalesced to ≤ 1/s. */
export const IMPORT_PROGRESS_EVERY_MS = 2_000;
export const IMPORT_PROGRESS_MIN_GAP_MS = 1_000;
/** `games:changed` from imports and purges, at most once per user per this interval. */
export const IMPORT_GAMES_CHANGED_MIN_GAP_MS = 10_000;

/** `import:finished:<runRef>`: a retried emit of a terminal event is not shown twice. */
export function importFinishedDedupeKey(runRef: string): string {
  return `import:finished:${runRef}`;
}

/** `import:failed:<runRef>:<attempt>`: one failure frame per job attempt. */
export function importFailedDedupeKey(runRef: string, attempt: number): string {
  return `import:failed:${runRef}:${attempt}`;
}

// ── Payloads ────────────────────────────────────────────────────────────────────────────────────────────────────
/** ≤ 1 per second per user. `analysed` = games of this run already reviewed (AP-10: no per-game backlog events). */
export const ImportProgressEvent = z.object({
  v: z.literal(1),
  runRef: Ref,
  provider: ProviderSlug,
  phase: z.enum(["reading", "saving"]),
  seen: Count,
  imported: Count,
  total: Count.nullable(),
  analysed: Count,
});
export type ImportProgressEvent = z.infer<typeof ImportProgressEvent>;

/** Run DONE. Not emitted for a DAILY run with 0 new games. */
export const ImportFinishedEvent = z.object({
  v: z.literal(1),
  runRef: Ref,
  provider: ProviderSlug,
  imported: Count,
  skipped: Count,
  total: Count,
  newGames: Count,
  analysisQueued: Count,
  analysed: Count,
  firstReviewGameRef: Ref.nullable(),
});
export type ImportFinishedEvent = z.infer<typeof ImportFinishedEvent>;

/** Run FAILED, or a rate-limit pause (`code: rate_limited` with `retryAt`, the run continues later). */
export const ImportFailedEvent = z.object({
  v: z.literal(1),
  runRef: Ref,
  provider: ProviderSlug,
  code: ImportErrorCode,
  retryAt: z.iso.datetime().nullable(),
  imported: Count,
  total: Count.nullable(),
});
export type ImportFailedEvent = z.infer<typeof ImportFailedEvent>;

/**
 * Every applied billing snapshot that changes the viewer's entitlement DTO, and every recorded payment failure
 * (web only). The client writes `entitlement` into `qk.me()` without a refetch (AP-39). `subscriptionUpdatedAt`
 * replaces P10's `membership:updated` (api-perf §1); `paymentFailed` lets an open activation page turn `failed`.
 */
export const EntitlementChangedEvent = z.object({
  v: z.literal(1),
  entitlement: Entitlement,
  subscriptionUpdatedAt: z.iso.datetime().nullable(),
  paymentFailed: z.boolean().optional(),
  /**
   * P10 (phase-10 §5.4, plan §0.2 "one event"): why it changed. `payment_*` also stales `qk.billing.details()`;
   * `pause_start` / `pause_end` come from the pause-edge job (INT-P2). Optional: P4's emitters send none.
   */
  cause: z.enum(ENTITLEMENT_CAUSES).optional(),
});
export type EntitlementChangedEvent = z.infer<typeof EntitlementChangedEvent>;

// ── P5 (phase-05 plan §7.1, §7.4, §5.5): the Mistake Bank events ───────────────────────────────────────────────
// Changes that come from an analysis are folded into `analysis:done` / `analysis:batch` (`bankAdded`, `bankDue`,
// ./analysis.ts); these two are emitted only off the analysis path. The worker (kid `wk`) emits `mistakes:added`
// from the EXTRACT_MISTAKES backfill (coalesced ≤ 1 per user per 60 s, dedupeKey mistakesAddedDedupeKey());
// the web (kid `web`) emits `bank:due_changed` after a member's own grading, skip, removal or A6 toggle.

/** `mistakes:added` is coalesced per user to at most one per this interval (WK/src/extract/coalesce.ts). */
export const MISTAKES_ADDED_MIN_GAP_MS = 60_000;

/** `mistakes:<userRef>:<minute>`: one coalesced frame per user and minute (minute = floor(epoch ms / 60 000)). */
export function mistakesAddedDedupeKey(userRef: string, epochMs: number): string {
  return `mistakes:${userRef}:${Math.floor(epochMs / 60_000)}`;
}

export { BankAdded } from "./analysis";

/** The member's due counts after a change made elsewhere (another device graded, skipped or removed a card). */
export const BankDueChangedEvent = z.object({
  v: z.literal(1),
  /** The capped count the nav and Home show. */
  bankDue: Count,
  /** Due before the daily cap. */
  dueRaw: Count,
  /** BANK cards in the bank. */
  total: Count,
  /** The next release with due cards, or null. */
  nextAt: z.iso.datetime().nullable(),
});
export type BankDueChangedEvent = z.infer<typeof BankDueChangedEvent>;

/** Backfill / re-extraction only (`cardsAdded > 0`). `games` = games extracted since the last frame. */
export const MistakesAddedEvent = z.object({
  v: z.literal(1),
  games: Count,
  /** Mistake rows inserted or seen again. */
  added: Count,
  cardsAdded: Count,
  total: Count,
  bankDue: Count,
});
export type MistakesAddedEvent = z.infer<typeof MistakesAddedEvent>;

// ── P6 (phase-06 plan §7.3, §7.4.4): the Weakness Profile events ───────────────────────────────────────────────
// The worker (kid `wk`, `weakness:*` in INTERNAL_POLICY) emits both to the member's user room. `z.object`, not strict
// (interface check §0.7): the socket parses `data` with these schemas, and an older socket must not drop a frame a
// newer worker sent with an extra field.

/** `weakness:progress` at most once per this interval per user, or on every WEAKNESS_PROGRESS_STEP_PCT step. */
export const WEAKNESS_PROGRESS_MIN_GAP_MS = 10_000;
export const WEAKNESS_PROGRESS_STEP_PCT = 5;

/** `weakness:ready:<userRef>:<snapshotKey>`: one frame per snapshot write. */
export function weaknessReadyDedupeKey(userRef: string, snapshotKey: string): string {
  return `weakness:ready:${userRef}:${snapshotKey}`;
}

/** While the member has no READY profile: an in-scope analysis finished, an import page landed, a recompute started. */
export const WeaknessProgressEvent = z.object({
  v: z.literal(1),
  pct: z.int().min(0).max(100),
  step: ProgressStepKey,
  etaSec: z.int().min(0).max(86_400).nullable(),
  stalled: z.boolean(),
  analysed: Count,
  target: z.int().min(1).max(300),
  importDone: Count.nullable(),
  importTotal: Count.nullable(),
});
export type WeaknessProgressEvent = z.infer<typeof WeaknessProgressEvent>;

/** After every snapshot write (READY, INSUFFICIENT or FAILED). `bumped` → the client turns the Train dot on. */
export const WeaknessReadyEvent = z.object({
  v: z.literal(1),
  snapshotKey: z.string().min(1).max(40),
  status: z.enum(["ready", "insufficient", "failed"]),
  version: Count,
  bumped: z.boolean(),
  topLabel: z.string().max(40).nullable(),
});
export type WeaknessReadyEvent = z.infer<typeof WeaknessReadyEvent>;

// ── P7 (phase-07 plan §0 D10, §7.8, §7.9): the LLM review text of one colour is written ───────────────────────────
// The worker (kid `wk`, whose `review:*` allow-list already admits it) emits it after the REVIEW_TEXT transaction
// commits, to the member whose colour got text. Review and the game-over card invalidate `qk.review(gameRef)`. `status`
// `fallback` = the templates stayed (breaker, kill switch or verification); `v: 1` is the user-event convention.

/** The highest prompt version a payload may name (versions are small integers, raised by hand). */
export const REVIEW_TEXT_PROMPT_VERSION_MAX = 9_999;

export const ReviewTextReadyEvent = z.object({
  v: z.literal(1),
  gameRef: Ref,
  color: z.enum(["w", "b"]),
  status: z.enum(["ready", "fallback"]),
  promptVersion: z.int().min(1).max(REVIEW_TEXT_PROMPT_VERSION_MAX),
});
export type ReviewTextReadyEvent = z.infer<typeof ReviewTextReadyEvent>;

/** `review_text_ready:<gameId>:<color>:v<promptVersion>`: one frame per game side and prompt version (§7.8). */
export function reviewTextReadyDedupeKey(gameId: bigint | number | string, color: "w" | "b", promptVersion: number): string {
  if (!Number.isInteger(promptVersion) || promptVersion < 1) throw new Error(`reviewTextReadyDedupeKey: bad prompt version ${promptVersion}`);
  return `review_text_ready:${String(gameId)}:${color}:v${promptVersion}`;
}

// ── P9 (phase-09 plan §7.3, §7.4, §5.4, §5.5): challenge answers and synced preferences ─────────────────────────────
// The web (kid `web`, INTERNAL_POLICY `events: "all"`) emits all three through `/internal/emit` in `after()`:
// `challenge:accepted` / `challenge:declined` to the creator's user room from CHL-3 / CHL-4 (dedupeKey
// `challengeEmitDedupeKey()` of ../http/challenges.ts), `prefs:updated` to the viewer's own room after ME-3b. The worker
// may emit none of them. Payloads are `z.object` (a newer server's extra fields are stripped by older readers).

/** Bytes of the display name a challenge event carries, so the event stays ≤ 120 B with a 25-character ref. */
export const CHALLENGE_EVENT_NAME_MAX_BYTES = 32;

/**
 * A display name cut to CHALLENGE_EVENT_NAME_MAX_BYTES of UTF-8 (whole code points, "…" when cut): the toast reads
 * "{name} accepted your challenge". Names within the limit pass unchanged.
 */
export function clipDisplayName(name: string, maxBytes = CHALLENGE_EVENT_NAME_MAX_BYTES): string {
  const trimmed = name.trim() || "Your friend";
  const encoder = new TextEncoder();
  if (encoder.encode(trimmed).length <= maxBytes) return trimmed;
  const ellipsis = "…";
  const budget = maxBytes - encoder.encode(ellipsis).length;
  let out = "";
  let used = 0;
  for (const ch of trimmed) {
    const size = encoder.encode(ch).length;
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return `${out.trimEnd()}${ellipsis}`;
}

const EventName = z
  .string()
  .min(1)
  .max(CHALLENGE_EVENT_NAME_MAX_BYTES)
  .refine((n) => new TextEncoder().encode(n).length <= CHALLENGE_EVENT_NAME_MAX_BYTES, "display name over the byte limit");
const ChallengeCodeWire = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/);

/** The creator's link was accepted: the share page goes `joined` and navigates; other tabs toast "Go to the Board". */
export const ChallengeAcceptedEvent = z.object({
  v: z.literal(1),
  code: ChallengeCodeWire,
  gameRef: Ref,
  by: z.object({ displayName: EventName }),
});
export type ChallengeAcceptedEvent = z.infer<typeof ChallengeAcceptedEvent>;

/** Someone declined the link (it stays open for someone else unless owner decision D3 closes it). */
export const ChallengeDeclinedEvent = z.object({
  v: z.literal(1),
  code: ChallengeCodeWire,
  by: z.object({ displayName: EventName }),
});
export type ChallengeDeclinedEvent = z.infer<typeof ChallengeDeclinedEvent>;

/**
 * fix-r7 (staging run 9: "New Challenge with <name>" after a finished game reached the opponent only if the link was
 * sent by hand): the web (kid `web`) tells the opponent of that game, in their user room, that the other player made a
 * new challenge for them (CHL-1 with `rematchOf`); a tab shows a toast with Accept, which opens the join page `/join/<code>`.
 * `tc` is the clock label ("3+2").
 */
export const ChallengeInvitedEvent = z.object({
  v: z.literal(1),
  code: ChallengeCodeWire,
  from: z.object({ displayName: EventName }),
  tc: z.string().min(1).max(8),
});
export type ChallengeInvitedEvent = z.infer<typeof ChallengeInvitedEvent>;

/** Another device changed the viewer's preferences: a tab refetches `qk.prefs()` only when its version is lower (AP-24). */
export const PrefsUpdatedEvent = z.object({
  v: z.literal(1),
  version: z.number().int().min(0),
});
export type PrefsUpdatedEvent = z.infer<typeof PrefsUpdatedEvent>;

// ── P10 (phase-10 plan §5.4, §7.4): profile, blocks, export and milestone events ──────────────────────────────────
// The web (kid `web`) emits `profile:updated` (ME-6b, ME-7, P5 W8 on a zone change) and `blocks:changed` (ME-12a/b,
// to the blocker's own room only: the blocked user is never told); the worker (kid `wk`) emits `export:ready`
// (EXPORT_BUILD) and `milestone:awarded` (MILESTONES_EVALUATE).
export const PROFILE_FIELDS = ["displayName", "avatar", "bio", "country", "visibility", "username", "timeZone"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

/** Stale `qk.me()`, `qk.profile.mine()` and `qk.players.public(self)` in every tab and device. */
export const ProfileUpdatedEvent = z.object({
  v: z.literal(1),
  fields: z.array(z.enum(PROFILE_FIELDS)).min(1).max(PROFILE_FIELDS.length),
  /**
   * Set when `fields` has "visibility": the profile is now private. The socket then drops every presence watch of
   * this member and refuses the tickets signed before (verify-1 F2); public again: nothing to do.
   */
  private: z.boolean().optional(),
});
export type ProfileUpdatedEvent = z.infer<typeof ProfileUpdatedEvent>;

/** Patch `qk.players.viewer(username).blocked`; the socket drops its cached block set for this user (Matchmaker). */
export const BlocksChangedEvent = z.object({
  v: z.literal(1),
  username: z.string().regex(USERNAME_RE),
  blocked: z.boolean(),
});
export type BlocksChangedEvent = z.infer<typeof BlocksChangedEvent>;

/** `setQueryData(qk.account.exportStatus(), ready)` + the "Your data export is ready" toast. */
export const ExportReadyEvent = z.object({
  v: z.literal(1),
  jobRef: Ref,
  expiresAt: z.iso.datetime(),
});
export type ExportReadyEvent = z.infer<typeof ExportReadyEvent>;
/** One frame per export (a retried emit is not shown twice). */
export function exportReadyDedupeKey(jobRef: string): string {
  return `export:ready:${jobRef}`;
}

/** The achievement toast; stale `qk.mine.milestones()` and `qk.players.public(self)`. */
export const MilestoneAwardedEvent = z.object({
  v: z.literal(1),
  kind: z.string().max(40),
  key: z.string().max(80),
  title: z.string().max(80),
  detail: z.string().max(120).nullable(),
});
export type MilestoneAwardedEvent = z.infer<typeof MilestoneAwardedEvent>;
/** One frame per awarded milestone. */
export function milestoneAwardedDedupeKey(userRef: string, kind: string, key: string): string {
  return `milestone:${userRef}:${kind}:${key}`;
}

// ── Registry input (registry.ts spreads these into EMIT_EVENTS with `to: ["user"]`, `seq: false`) ──────────────
export const USER_EVENTS = {
  "import:progress": ImportProgressEvent,
  "import:finished": ImportFinishedEvent,
  "import:failed": ImportFailedEvent,
  "entitlement:changed": EntitlementChangedEvent,
  "bank:due_changed": BankDueChangedEvent,
  "mistakes:added": MistakesAddedEvent,
  "weakness:progress": WeaknessProgressEvent,
  "weakness:ready": WeaknessReadyEvent,
  "review:text_ready": ReviewTextReadyEvent,
  "challenge:accepted": ChallengeAcceptedEvent,
  "challenge:declined": ChallengeDeclinedEvent,
  "challenge:invited": ChallengeInvitedEvent,
  "prefs:updated": PrefsUpdatedEvent,
  // P10
  "profile:updated": ProfileUpdatedEvent,
  "blocks:changed": BlocksChangedEvent,
  "export:ready": ExportReadyEvent,
  "milestone:awarded": MilestoneAwardedEvent,
} as const;
export type UserEventName = keyof typeof USER_EVENTS;
export type UserEventPayload<N extends UserEventName> = z.output<(typeof USER_EVENTS)[N]>;
export const USER_EVENT_NAMES = Object.keys(USER_EVENTS) as UserEventName[];

/**
 * Serialised `data` budgets in bytes, measured with the worst-case fixtures in ./fixtures/user.ts (25-character
 * refs, 7-digit counters, the longest provider and error code, a full entitlement DTO with a payment issue) and
 * asserted by test/user.p4.test.ts (worst cases today: 153 / 231 / 160 / 547 B). §7.6's "≈ 125 B" is the typical progress frame.
 * P5 (phase-05 §9.4 "≤ 120 B each", asserted by test/user.p5.test.ts with 5-digit counters and an ISO instant):
 * bank:due_changed 88 B, mistakes:added 84 B.
 * P6 (phase-06 §7.3, §9.3; asserted by test/user.p6.test.ts): weakness:progress 138 B (6-digit counters, a full-day
 * ETA) within the plan's 180 B. weakness:ready measures 154 B at its schema limits (a 7-digit version, the plan's own
 * 40-character `topLabel` maximum): the plan's "≤ 120 B" cannot hold that schema, so the budget is 160 B (a typical
 * READY frame is 112 B).
 * P9 (phase-09 §7.3, §9.4 "≤ 120 B", asserted by test/user.p9.test.ts with a 25-character ref and a 32-byte name):
 * challenge:accepted 119 B, challenge:declined 81 B, prefs:updated 26 B (a 10-digit version).
 * P10 (phase-10 §5.4; asserted by test/user.p4.test.ts at the schema limits): profile:updated with all seven fields
 * 92 B (108 B with FIX-1's `private`), blocks:changed with a 20-character username 57 B, export:ready 84 B, milestone:awarded with a 40-character
 * kind, an 80-character key and title and a 120-character detail 369 B (the toast copy needs the room);
 * entitlement:changed with `cause: "scheduled_change"` 574 B, inside P4's 640 B.
 */
export const USER_EVENT_BUDGETS = {
  "import:progress": 192,
  "import:finished": 256,
  "import:failed": 192,
  "entitlement:changed": 640,
  "bank:due_changed": 120,
  "mistakes:added": 120,
  "weakness:progress": 180,
  "weakness:ready": 160,
  // P7 (phase-07 §7.9): worst case 98 B (25-char ref, `fallback`, prompt version 9999; test/user.p7.test.ts).
  "review:text_ready": 120,
  "challenge:accepted": 120,
  "challenge:declined": 96,
  // fix-r7: worst case 94 B (a 32-byte name, a 5-character clock label; test/user.p9.test.ts).
  "challenge:invited": 112,
  "prefs:updated": 32,
  "profile:updated": 120,
  "blocks:changed": 64,
  "export:ready": 96,
  "milestone:awarded": 384,
} as const satisfies Record<UserEventName, number>;
