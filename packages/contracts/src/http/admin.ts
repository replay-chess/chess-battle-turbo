// Phase 12 admin contracts (phase-12 plan §7.3 ADM-1…14, §4.10-4.15, §8.9, §8.10). Registry entries: registry/admin.ts.
// Handlers: WEB/app/api/admin/** (P12-G1; ADM-8a…f P12-C2). ADM-5 and the GET half of ADM-6 are P8's routes and
// schemas (./catalog.ts `VerifyPositionBody`, `AdminLegendsData`), reused unchanged; P8's `AdminLegendRow` there is the
// legacy list row, the v3 editor row below is `AdminLegendRow` of this module (the OpenAPI document inlines both).
//
// Admin schemas may ship in admin chunks (plan §9.5: the admin console is not budgeted and is excluded from the SW
// precache); they never reach a member page. Every update carries `If-Match: "<version>"` (`version` = `updatedAt`
// epoch ms, API §2.9): a stale write answers 412 `precondition_failed`.
import { z } from "zod";
import { Color, CursorParam, IsoDateTime, Limit, Ref, Slug } from "./common";
import {
  TOURNAMENT_CLOCKS,
  TOURNAMENT_DESCRIPTION_MAX,
  TOURNAMENT_MAX_PLAYERS_CEILING,
  TOURNAMENT_MIN_PLAYERS,
  TOURNAMENT_NAME_MAX,
  TOURNAMENT_POSITIONS_MAX,
  TOURNAMENT_START_MAX_LEAD_MS,
  TOURNAMENT_START_MIN_LEAD_MS,
  TOURNAMENT_VISIBILITIES,
} from "./tournaments.plain";
import { AdminPhase, PersonLite } from "./tournaments";
import { ReplayUsername } from "./players";
import { normaliseUsernameInput } from "./profile.rules";
import { ShareCode } from "./share";

const int = () => z.number().int();
const nonNeg = () => z.number().int().min(0);
/** `updatedAt` epoch ms: the `If-Match` value of the next write. */
const Version = z.number().int().min(0);

// ── Copy the forms show (plan §4.11-4.14; exact strings, admin.test.ts) ──────────────────────────────────────────────
export const ADMIN_FORM_COPY = {
  tournamentName: "Give the tournament a name.",
  tournamentNameLong: "Keep the name under 100 characters.",
  tournamentDescription: "Keep the description under 280 characters.",
  tournamentStartPast: "That time has passed. Pick a start at least 10 minutes from now.",
  tournamentStartTooFar: "Pick a start within the next 60 days.",
  tournamentPositions: "Pick at least one position.",
  tournamentPositionsMax: "Pick at most 10 positions.",
  portraitLicence: "Pick the portrait's licence.",
  portraitSource: "Add where the portrait came from.",
  portraitSquare: "Use a square image at least 512 px wide.",
} as const;

/** "Between 2 and {cap}." (D12-18: the cap is `TOURNAMENT_MAX_PLAYERS`, 64 until the 256-player run passes). */
export function maxPlayersMessage(cap: number): string {
  return `Between ${TOURNAMENT_MIN_PLAYERS} and ${cap}.`;
}

// ── ADM-1 metrics, ADM-11 health, ADM-2 activity ─────────────────────────────────────────────────────────────────────
export const AdminMetrics = z.strictObject({
  users: z.strictObject({ total: nonNeg(), week: nonNeg() }),
  /** Platform games (source REPLAY), COMPLETED; `today` in the admin's time zone. */
  games: z.strictObject({ total: nonNeg(), today: nonNeg() }),
  /** `active` mirrors `isEntitled()` (`@repo/db/billing/entitled-sql`). */
  members: z.strictObject({ active: nonNeg(), pastDue: nonNeg() }),
  positions: z.strictObject({ total: nonNeg(), drafts: nonNeg() }),
  legends: z.strictObject({ total: nonNeg(), needPortraits: nonNeg() }),
  tournaments: z.strictObject({ total: nonNeg(), live: nonNeg(), upcoming: nonNeg() }),
  asOf: IsoDateTime,
});
export type AdminMetrics = z.infer<typeof AdminMetrics>;

export const SOCKET_HEALTH = ["healthy", "degraded", "down", "unknown"] as const;
export const ANALYSIS_HEALTH = ["normal", "busy", "backed_up", "unknown"] as const;

/** Status rules: plan §8.9. A timeout is `unknown`, never an error. */
export const AdminHealth = z.strictObject({
  socket: z.strictObject({
    status: z.enum(SOCKET_HEALTH),
    gamesLive: nonNeg().nullable(),
    sockets: nonNeg().nullable(),
    loopLagP99Ms: z.number().min(0).nullable(),
    outboxOldestMs: z.number().min(0).nullable(),
    tournamentsActive: nonNeg().nullable(),
    checkedAt: IsoDateTime,
  }),
  analysis: z.strictObject({
    status: z.enum(ANALYSIS_HEALTH),
    medianWaitSec: z.number().min(0).nullable(),
    queued: nonNeg().nullable(),
    oldestJobAgeSec: z.number().min(0).nullable(),
    checkedAt: IsoDateTime,
  }),
});
export type AdminHealth = z.infer<typeof AdminHealth>;

/** `audit_logs.category` values the feed reads (D12-3), lower case on the wire. */
export const ADMIN_ACTIVITY_CATEGORIES = ["tournament", "billing", "content", "account", "moderation", "system"] as const;
export const ADMIN_ACTIVITY_KINDS = ["tournament", "billing", "positions", "users", "legends", "system", "moderation"] as const;

export const ActivityQuery = z.object({
  category: z.enum(ADMIN_ACTIVITY_CATEGORIES).optional(),
  cursor: CursorParam,
  limit: Limit(50, 50),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

/** One feed line, formatted on the server (`WEB/lib/admin/activity-format.ts`); never an email. */
export const ActivityRow = z.strictObject({
  at: IsoDateTime,
  kind: z.enum(ADMIN_ACTIVITY_KINDS),
  message: z.string().max(160),
  href: z.string().max(300).nullable(),
});
export type ActivityRow = z.infer<typeof ActivityRow>;

export const ActivityData = z.array(ActivityRow).max(50);
export type ActivityData = z.infer<typeof ActivityData>;

// ── ADM-3/4 positions ────────────────────────────────────────────────────────────────────────────────────────────────
export const ADMIN_POSITION_STATUSES = ["draft", "published", "archived"] as const;
export const AdminPositionStatus = z.enum(ADMIN_POSITION_STATUSES);
export type AdminPositionStatus = z.infer<typeof AdminPositionStatus>;

export const AdminRefParams = z.object({ ref: Ref });
export type AdminRefParams = z.infer<typeof AdminRefParams>;

export const AdminPositionsQuery = z.object({
  q: z.string().trim().min(2).max(64).optional(),
  status: AdminPositionStatus.optional(),
  /** A legend ref: positions whose hero legend it is. */
  legend: Ref.optional(),
  cursor: CursorParam,
  limit: Limit(50, 50),
});
export type AdminPositionsQuery = z.infer<typeof AdminPositionsQuery>;

export const AdminPositionRow = z.strictObject({
  ref: Ref,
  slug: Slug.nullable(),
  title: z.string().max(80).nullable(),
  event: z.string().max(80).nullable(),
  /** The `heroSide` legend. */
  legend: z.strictObject({ ref: Ref, slug: Slug.nullable(), name: z.string().max(120), side: Color }).nullable(),
  year: int().nullable(),
  status: AdminPositionStatus,
  fen: z.string().max(100),
  sideToMove: Color,
  blurb: z.string().max(280).nullable(),
  version: Version,
});
export type AdminPositionRow = z.infer<typeof AdminPositionRow>;

/** `Paged<AdminPositionRow>`; `meta.total` on page 1 (cached count, 60 s). No explanation JSON (ADB DB-14). */
export const AdminPositionsData = z.array(AdminPositionRow).max(50);
export type AdminPositionsData = z.infer<typeof AdminPositionsData>;

/**
 * The FEN arrives as text: the server's `validateFenStrict()` (plan §8.10, `WEB/lib/admin/fen.ts`) answers the exact
 * editor messages as a `validation_failed` field error on `fen`, so no shape regex here pre-empts them. Absent: the
 * start position. `sideToMove` is derived from the FEN, never sent.
 */
const PositionFields = {
  fen: z.string().trim().min(1).max(100),
  title: z.string().trim().max(80),
  legendRef: Ref,
  heroSide: Color,
  year: int().min(1500).max(2100),
  blurb: z.string().trim().max(280),
};

export const PositionCreate = z.strictObject({
  fen: PositionFields.fen.optional(),
  title: PositionFields.title.optional(),
  legendRef: PositionFields.legendRef.optional(),
  heroSide: PositionFields.heroSide.optional(),
  year: PositionFields.year.optional(),
  blurb: PositionFields.blurb.optional(),
  status: z.enum(["draft", "published"]).default("draft"),
});
export type PositionCreate = z.infer<typeof PositionCreate>;

/** Every field optional; `legendRef: null` unlinks the legend. Archive is ADM-4b, not a status here. */
export const PositionPatch = z.strictObject({
  fen: PositionFields.fen.optional(),
  title: PositionFields.title.optional(),
  legendRef: PositionFields.legendRef.nullable().optional(),
  heroSide: PositionFields.heroSide.optional(),
  year: PositionFields.year.nullable().optional(),
  blurb: PositionFields.blurb.nullable().optional(),
  status: z.enum(["draft", "published"]).optional(),
});
export type PositionPatch = z.infer<typeof PositionPatch>;

// ── ADM-6b/7 legends, ADM-9 uploads ──────────────────────────────────────────────────────────────────────────────────
export const PORTRAIT_LICENCES = ["public_domain", "cc_by", "cc_by_sa", "own", "permission"] as const;
export const PortraitLicence = z.enum(PORTRAIT_LICENCES);
export type PortraitLicence = z.infer<typeof PortraitLicence>;

/** The v3 legend editor row (ADM-6b/7 responses). */
export const AdminLegendRow = z.strictObject({
  ref: Ref,
  slug: Slug.nullable(),
  name: z.string().max(80),
  era: z.string().max(40),
  style: z.string().max(60).nullable(),
  bio: z.string().max(500),
  positions: nonNeg(),
  profilePhotoUrl: z.string().url().max(500).nullable(),
  portraitSource: z.string().url().max(300).nullable(),
  portraitLicence: PortraitLicence.nullable(),
  living: z.boolean(),
  isVisible: z.boolean(),
  version: Version,
});
export type AdminLegendRow = z.infer<typeof AdminLegendRow>;

const LegendFields = {
  name: z.string().trim().min(2).max(80),
  era: z.string().trim().min(2).max(40),
  style: z.string().trim().max(60),
  bio: z.string().trim().min(1).max(500),
};

export const LegendCreate = z.strictObject({
  name: LegendFields.name,
  era: LegendFields.era,
  style: LegendFields.style.optional(),
  bio: LegendFields.bio,
});
export type LegendCreate = z.infer<typeof LegendCreate>;

/**
 * A portrait needs its licence, and a source unless the admin made it (`own`). The server also checks the URL lies
 * under the legend's media prefix and HEADs the object (it must exist, ≤ 2 MB, `image/*`), plan §7.3 ADM-9.
 */
export const LegendPatch = z
  .strictObject({
    name: LegendFields.name.optional(),
    era: LegendFields.era.optional(),
    style: LegendFields.style.optional(),
    bio: LegendFields.bio.optional(),
    profilePhotoUrl: z.string().url().max(500).nullable().optional(),
    portraitSource: z.string().url().max(300).nullable().optional(),
    portraitLicence: PortraitLicence.nullable().optional(),
  })
  .refine((p) => p.profilePhotoUrl == null || p.portraitLicence != null, {
    path: ["portraitLicence"],
    message: ADMIN_FORM_COPY.portraitLicence,
  })
  .refine((p) => p.profilePhotoUrl == null || p.portraitLicence === "own" || p.portraitSource != null, {
    path: ["portraitSource"],
    message: ADMIN_FORM_COPY.portraitSource,
  });
export type LegendPatch = z.infer<typeof LegendPatch>;

export const PORTRAIT_MAX_BYTES = 2_000_000;
export const PORTRAIT_MIN_PX = 512;
export const PORTRAIT_MAX_PX = 4096;
/** Width and height may differ by at most this share of the width. */
export const PORTRAIT_SQUARE_TOLERANCE = 0.02;
export const PORTRAIT_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
/** The presigned PUT expires after this long. */
export const UPLOAD_TICKET_TTL_SEC = 300;

export const UploadRequest = z
  .strictObject({
    kind: z.literal("legend-portrait"),
    legendRef: Ref,
    contentType: z.enum(PORTRAIT_CONTENT_TYPES),
    bytes: int().min(1).max(PORTRAIT_MAX_BYTES),
    width: int().min(PORTRAIT_MIN_PX).max(PORTRAIT_MAX_PX),
    height: int().min(PORTRAIT_MIN_PX).max(PORTRAIT_MAX_PX),
  })
  .refine((u) => Math.abs(u.width - u.height) / u.width <= PORTRAIT_SQUARE_TOLERANCE, {
    path: ["width"],
    message: ADMIN_FORM_COPY.portraitSquare,
  });
export type UploadRequest = z.infer<typeof UploadRequest>;

export const UploadTicket = z.strictObject({
  uploadUrl: z.string().url(),
  publicUrl: z.string().url(),
  headers: z.strictObject({ "content-type": z.string().max(40), "content-length": z.string().regex(/^\d{1,8}$/) }),
  expiresAt: IsoDateTime,
});
export type UploadTicket = z.infer<typeof UploadTicket>;

// ── ADM-8a…f tournaments ─────────────────────────────────────────────────────────────────────────────────────────────
export const TournamentClock = z.enum(TOURNAMENT_CLOCKS);
/** One of TOURNAMENT_DURATIONS (30, 60, 90). */
export const TournamentDurationMinutes = z.union([z.literal(30), z.literal(60), z.literal(90)]);

const TournamentFields = {
  name: z.string().trim().min(1, ADMIN_FORM_COPY.tournamentName).max(TOURNAMENT_NAME_MAX, ADMIN_FORM_COPY.tournamentNameLong),
  description: z.string().trim().max(TOURNAMENT_DESCRIPTION_MAX, ADMIN_FORM_COPY.tournamentDescription),
  clock: TournamentClock,
  durationMinutes: TournamentDurationMinutes,
  /** Refined against the server clock: ≥ now + 10 min, ≤ now + 60 days (`tournamentStartIssue`). */
  startsAt: IsoDateTime,
  /** Refined against `TOURNAMENT_MAX_PLAYERS` (`maxPlayersIssue`); the schema bound is the hard ceiling. */
  maxParticipants: int()
    .min(TOURNAMENT_MIN_PLAYERS, maxPlayersMessage(TOURNAMENT_MAX_PLAYERS_CEILING))
    .max(TOURNAMENT_MAX_PLAYERS_CEILING, maxPlayersMessage(TOURNAMENT_MAX_PLAYERS_CEILING)),
  positionRefs: z
    .array(Ref)
    .min(1, ADMIN_FORM_COPY.tournamentPositions)
    .max(TOURNAMENT_POSITIONS_MAX, ADMIN_FORM_COPY.tournamentPositionsMax),
  visibility: z.enum(TOURNAMENT_VISIBILITIES),
  /** API-only (O12-1): another user hosts (Start / End). Default: none (admins run it). */
  hostRef: Ref,
};

export const TournamentCreate = z.strictObject({
  name: TournamentFields.name,
  description: TournamentFields.description.default(""),
  clock: TournamentFields.clock,
  durationMinutes: TournamentFields.durationMinutes,
  startsAt: TournamentFields.startsAt,
  maxParticipants: TournamentFields.maxParticipants,
  positionRefs: TournamentFields.positionRefs,
  visibility: TournamentFields.visibility,
  hostRef: TournamentFields.hostRef.optional(),
});
export type TournamentCreate = z.infer<typeof TournamentCreate>;
export type TournamentCreateInput = z.input<typeof TournamentCreate>;

/** Only before the start (409 `already_started` after). `rotateInviteCode: true` invalidates every shared link. */
export const TournamentPatch = z.strictObject({
  name: TournamentFields.name.optional(),
  description: TournamentFields.description.optional(),
  clock: TournamentFields.clock.optional(),
  durationMinutes: TournamentFields.durationMinutes.optional(),
  startsAt: TournamentFields.startsAt.optional(),
  maxParticipants: TournamentFields.maxParticipants.optional(),
  positionRefs: TournamentFields.positionRefs.optional(),
  visibility: TournamentFields.visibility.optional(),
  hostRef: TournamentFields.hostRef.nullable().optional(),
  rotateInviteCode: z.boolean().optional(),
});
export type TournamentPatch = z.infer<typeof TournamentPatch>;

/** A field error the server's clock- and env-dependent rules add (`validation_failed` `fields`). */
export type AdminFieldIssue = { path: string; message: string };

/** The start window rule (plan §4.14): null when `startsAt` is inside [now + 10 min, now + 60 days]. */
export function tournamentStartIssue(startsAt: string, nowMs: number): AdminFieldIssue | null {
  const at = Date.parse(startsAt);
  if (!Number.isFinite(at) || at < nowMs + TOURNAMENT_START_MIN_LEAD_MS) {
    return { path: "startsAt", message: ADMIN_FORM_COPY.tournamentStartPast };
  }
  if (at > nowMs + TOURNAMENT_START_MAX_LEAD_MS) return { path: "startsAt", message: ADMIN_FORM_COPY.tournamentStartTooFar };
  return null;
}

/** The cap rule (D12-18): null when `2 ≤ maxParticipants ≤ cap` (and, on an edit, ≥ the players already in). */
export function maxPlayersIssue(maxParticipants: number, cap: number, participants = 0): AdminFieldIssue | null {
  const floor = Math.max(TOURNAMENT_MIN_PLAYERS, participants);
  if (!Number.isInteger(maxParticipants) || maxParticipants < floor || maxParticipants > cap) {
    return { path: "maxParticipants", message: participants > TOURNAMENT_MIN_PLAYERS ? `Between ${floor} and ${cap}.` : maxPlayersMessage(cap) };
  }
  return null;
}

export const AdminTournamentsQuery = z.object({
  status: AdminPhase.optional(),
  cursor: CursorParam,
  limit: Limit(50, 50),
});
export type AdminTournamentsQuery = z.infer<typeof AdminTournamentsQuery>;

/** Every visibility and status (ADM-8a). `inviteUrl` is the admin's tagged share link. */
export const AdminTournamentRow = z.strictObject({
  ref: Ref,
  slug: Slug,
  name: z.string().max(100),
  phase: AdminPhase,
  startsAt: IsoDateTime,
  players: nonNeg(),
  cap: int().nullable(),
  clockLabel: z.string().max(16),
  visibility: z.enum(TOURNAMENT_VISIBILITIES),
  inviteUrl: z.string().url(),
  version: Version,
});
export type AdminTournamentRow = z.infer<typeof AdminTournamentRow>;

export const AdminTournamentsData = z.array(AdminTournamentRow).max(50);
export type AdminTournamentsData = z.infer<typeof AdminTournamentsData>;

/** The edit form's model (ADM-8c, ADM-8d response). */
export const AdminTournamentDetail = z.strictObject({
  ref: Ref,
  slug: Slug,
  name: z.string().max(100),
  description: z.string().max(280),
  clock: TournamentClock,
  durationMinutes: TournamentDurationMinutes,
  startsAt: IsoDateTime,
  maxParticipants: int().nullable(),
  positions: z
    .array(z.strictObject({ ref: Ref.nullable(), order: int().min(0), label: z.string().max(80), fen: z.string().max(100) }))
    .min(1)
    .max(TOURNAMENT_POSITIONS_MAX),
  visibility: z.enum(TOURNAMENT_VISIBILITIES),
  host: PersonLite.nullable(),
  phase: AdminPhase,
  players: nonNeg(),
  startedAt: IsoDateTime.nullable(),
  endsAt: IsoDateTime.nullable(),
  cancelledReason: z.string().max(200).nullable(),
  url: z.string().url(),
  inviteUrl: z.string().url(),
  version: Version,
});
export type AdminTournamentDetail = z.infer<typeof AdminTournamentDetail>;

export const TournamentCreated = z.strictObject({ slug: Slug, ref: Ref, url: z.string().url(), inviteUrl: z.string().url() });
export type TournamentCreated = z.infer<typeof TournamentCreated>;

export const CancelTournamentBody = z.strictObject({ reason: z.string().trim().min(1).max(200) });
export type CancelTournamentBody = z.infer<typeof CancelTournamentBody>;
export const CancelTournamentData = z.strictObject({ phase: z.literal("cancelled") });
export type CancelTournamentData = z.infer<typeof CancelTournamentData>;

export const DuplicateTournamentBody = z.strictObject({ startsAt: IsoDateTime });
export type DuplicateTournamentBody = z.infer<typeof DuplicateTournamentBody>;
export const TournamentDuplicated = z.strictObject({ slug: Slug, ref: Ref, url: z.string().url() });
export type TournamentDuplicated = z.infer<typeof TournamentDuplicated>;

// ── ADM-12/13 reports, ADM-14 suspend ────────────────────────────────────────────────────────────────────────────────
/** P5's `ReportTarget` (CS R-02), lower case. */
export const ADMIN_REPORT_TARGETS = ["user", "game", "mistake", "puzzle", "lesson", "position", "coach_message"] as const;
/** P5's and P10's `ReportReason`, lower case. */
export const ADMIN_REPORT_REASONS = [
  "cheating",
  "abuse",
  "inappropriate_name",
  "wrong_solution",
  "better_move",
  "illegal_move",
  "text_wrong",
  "other",
] as const;
export const ADMIN_REPORT_STATUSES = ["open", "actioned", "dismissed"] as const;

export const AdminReportsQuery = z.object({
  status: z.enum(ADMIN_REPORT_STATUSES).default("open"),
  cursor: CursorParam,
  limit: Limit(50, 100),
});
export type AdminReportsQuery = z.infer<typeof AdminReportsQuery>;

export const ReportRow = z.strictObject({
  ref: Ref,
  targetType: z.enum(ADMIN_REPORT_TARGETS),
  targetRef: z.string().max(100),
  targetLabel: z.string().max(80),
  reason: z.enum(ADMIN_REPORT_REASONS),
  note: z.string().max(500).nullable(),
  /** null when the reporter deleted their account. */
  reporter: PersonLite.nullable(),
  status: z.enum(ADMIN_REPORT_STATUSES),
  createdAt: IsoDateTime,
});
export type ReportRow = z.infer<typeof ReportRow>;

export const AdminReportsData = z.array(ReportRow).max(100);
export type AdminReportsData = z.infer<typeof AdminReportsData>;

export const ResolveReportBody = z.strictObject({ action: z.enum(["dismiss", "actioned"]) });
export type ResolveReportBody = z.infer<typeof ResolveReportBody>;

/** Refuses the viewer (403 `forbidden {reason: "self"}`) and the last active admin (409 `last_admin`). */
export const SuspendUserBody = z.strictObject({ suspended: z.boolean(), reason: z.string().trim().max(200) });
export type SuspendUserBody = z.infer<typeof SuspendUserBody>;
export const SuspendUserData = z.strictObject({ ref: Ref, suspended: z.boolean() });
export type SuspendUserData = z.infer<typeof SuspendUserData>;

/**
 * ADM-15 `POST /api/admin/users/{ref}/rename` (plan §4.15 "Rename (`INAPPROPRIATE_NAME`) is offered … when P10's
 * username column exists", O12-9; verify-1 UI finding 13): the admin gives a reported member another username, with
 * P10's username rules (ME-7's input normalisation and pattern) minus the member's 30-day cooldown.
 */
export const RenameUserBody = z.strictObject({ username: z.string().max(40).transform(normaliseUsernameInput).pipe(ReplayUsername) });
export type RenameUserBody = z.infer<typeof RenameUserBody>;
export const RenameUserData = z.strictObject({ ref: Ref, username: ReplayUsername });
export type RenameUserData = z.infer<typeof RenameUserData>;

/** What a moderator can clear from a reported profile (docs/native, 11-profile-settings-onboarding.md B13). */
export const CLEARABLE_PROFILE_FIELDS = ["displayName", "bio", "avatar"] as const;
export type ClearableProfileField = (typeof CLEARABLE_PROFILE_FIELDS)[number];
/**
 * `POST /api/admin/users/{ref}/clear-profile`: a cleared name becomes the member's username, a cleared bio is empty, a
 * cleared photo shows initials. `cleared` lists the fields that held something. The member may set them again.
 */
export const ClearProfileBody = z.strictObject({ fields: z.array(z.enum(CLEARABLE_PROFILE_FIELDS)).min(1).max(CLEARABLE_PROFILE_FIELDS.length) });
export type ClearProfileBody = z.infer<typeof ClearProfileBody>;
export const ClearProfileData = z.strictObject({ ref: Ref, cleared: z.array(z.enum(CLEARABLE_PROFILE_FIELDS)) });
export type ClearProfileData = z.infer<typeof ClearProfileData>;

/**
 * `POST /api/admin/shares/{code}/take-down`: a reported shared position (`/s/<code>`) is switched off for everybody, for
 * good; its owner can share again under a new code. `takenDown` false: it was off already.
 */
export const TakeDownShareData = z.strictObject({ code: ShareCode, takenDown: z.boolean() });
export type TakeDownShareData = z.infer<typeof TakeDownShareData>;
