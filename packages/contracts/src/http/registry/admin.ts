// Phase 12 admin endpoints (phase-12 plan §7.3 ADM-1…14, §11.1, §11.2). Handlers: WEB/app/api/admin/** (P12-G1;
// ADM-8a…f P12-C2). ADM-5 (`admin.positions.verify`) and ADM-6a (`admin.legends.list`) are P8's entries in
// ./catalog.ts, reused unchanged; ADM-6b adds the POST to P8's `/api/admin/legends` route file. ADM-10 (the scraper
// import) stays a legacy handler (API key or admin) and is not a registry entry.
//
// Every entry is `auth: "admin"` (the DB role from the viewer; the Clerk claim is never trusted alone, §11.2), cache
// `no-store`, `maxDuration = 10` in the route file. Updates require `If-Match: "<version>"` → 412
// `precondition_failed` on a stale write. Archive, cancel-with-participants and suspend need a Clerk reverification
// (403 `reverification_required`, P10's code and seam). Every write is audited and purges its cache tags in `after()`.
//
// ADM-4's path segment is `{slug}` although it carries the position's REF: P8's verify route already owns the folder
// `app/api/admin/positions/[slug]/`, and Next refuses two different dynamic segment names at one level.
// Maintenance: admin routes are never in an area (P11 lets admins through a window).
import { defineEndpoint } from "../endpoint";
import {
  ActivityData,
  ActivityQuery,
  AdminHealth,
  AdminLegendRow,
  AdminMetrics,
  AdminPositionRow,
  AdminPositionsData,
  AdminPositionsQuery,
  AdminRefParams,
  AdminReportsData,
  AdminReportsQuery,
  AdminTournamentDetail,
  AdminTournamentsData,
  AdminTournamentsQuery,
  CancelTournamentBody,
  CancelTournamentData,
  DuplicateTournamentBody,
  LegendCreate,
  LegendPatch,
  PositionCreate,
  PositionPatch,
  ReportRow,
  ResolveReportBody,
  ClearProfileBody,
  ClearProfileData,
  RenameUserBody,
  RenameUserData,
  TakeDownShareData,
  SuspendUserBody,
  SuspendUserData,
  TournamentCreate,
  TournamentCreated,
  TournamentDuplicated,
  TournamentPatch,
  UploadRequest,
  UploadTicket,
} from "../admin";
import { Ref } from "../common";
import { ShareCodeParams } from "../share";
import { TournamentSlugParams } from "../tournaments";
import { P12_MAX_BODY_BYTES } from "./tournaments";
import { z } from "zod";

/** ADM-4 params: the folder is P8's `[slug]`, the value is a position ref (see the header). */
export const AdminPositionParams = z.object({ slug: Ref });

export const P12_ADMIN_LIMITS = {
  /** ADM-3a with `q` (the route's `rateLimitWhen`). */
  search: { bucket: "admin-search", limit: 60, windowSec: 60, by: "user" },
  /** ADM-9: 20 presigned uploads an hour per admin (durable, CA AP-11). */
  upload: { bucket: "admin-upload", limit: 20, windowSec: 3_600, by: "user", store: "durable" },
} as const;

export const adminEndpoints = {
  /** ADM-1. One statement of scalar subqueries, Data Cache 60 s (tag `admin:metrics`). */
  metrics: defineEndpoint({
    id: "admin.metrics",
    method: "GET",
    path: "/api/admin/metrics",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    response: AdminMetrics,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Dashboard counts",
  }),
  /** ADM-11. The socket's and the worker's `/internal/metrics` in parallel; a timeout is `unknown`, never an error. */
  health: defineEndpoint({
    id: "admin.health",
    method: "GET",
    path: "/api/admin/health",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    response: AdminHealth,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Socket server and analysis worker health",
  }),
  /** ADM-2. `audit_logs` formatted into feed lines (never an email). */
  activity: defineEndpoint({
    id: "admin.activity",
    method: "GET",
    path: "/api/admin/activity",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    query: ActivityQuery,
    response: ActivityData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Recent admin, billing, content and tournament activity",
  }),
  /** ADM-3a. `meta.total` on page 1 (cached count, 60 s); never the explanation JSON. */
  positionsList: defineEndpoint({
    id: "admin.positions.list",
    method: "GET",
    path: "/api/admin/positions",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    rateLimit: P12_ADMIN_LIMITS.search,
    query: AdminPositionsQuery,
    response: AdminPositionsData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Every position for the editor, with filters",
  }),
  /** ADM-3b. 409 `fen_taken` (+ `details: { ref, title }`); FEN legality by `validateFenStrict()` (400 on `fen`). */
  positionsCreate: defineEndpoint({
    id: "admin.positions.create",
    method: "POST",
    path: "/api/admin/positions",
    auth: "admin",
    class: "X",
    cache: "no-store",
    body: PositionCreate,
    response: AdminPositionRow,
    status: 201,
    errors: ["conflict", "illegal_position", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Creates a position (draft or published)",
  }),
  /** ADM-4a (`If-Match`). Status and `isActive` move together (CS fix 12.4). */
  positionsUpdate: defineEndpoint({
    id: "admin.positions.update",
    method: "PATCH",
    path: "/api/admin/positions/{slug}",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminPositionParams,
    body: PositionPatch,
    response: AdminPositionRow,
    errors: ["precondition_failed", "conflict", "illegal_position", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Edits a position",
  }),
  /** ADM-4b (reverification). Archives: `status = ARCHIVED`, `isActive = false`; the row is kept. */
  positionsArchive: defineEndpoint({
    id: "admin.positions.archive",
    method: "DELETE",
    path: "/api/admin/positions/{slug}",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminPositionParams,
    status: 204,
    errors: ["reverification_required", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Archives a position",
  }),
  /** ADM-6b (P8's route file, additive POST). 409 `name_taken`. */
  legendsCreate: defineEndpoint({
    id: "admin.legends.create",
    method: "POST",
    path: "/api/admin/legends",
    auth: "admin",
    class: "X",
    cache: "no-store",
    body: LegendCreate,
    response: AdminLegendRow,
    status: 201,
    errors: ["conflict"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Creates a legend",
  }),
  /** ADM-7 (`If-Match`). A portrait URL must lie under the legend's media prefix and exist (HEAD), with its licence. */
  legendsUpdate: defineEndpoint({
    id: "admin.legends.update",
    method: "PATCH",
    path: "/api/admin/legends/{ref}",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminRefParams,
    body: LegendPatch,
    response: AdminLegendRow,
    errors: ["precondition_failed", "conflict", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Edits a legend and its portrait",
  }),
  /** ADM-9. A presigned R2 PUT (P10's `lib/r2/presign.ts`), 300 s; type, size and squareness checked first. */
  uploadsCreate: defineEndpoint({
    id: "admin.uploads.create",
    method: "POST",
    path: "/api/admin/uploads",
    auth: "admin",
    class: "X",
    cache: "no-store",
    rateLimit: P12_ADMIN_LIMITS.upload,
    body: UploadRequest,
    response: UploadTicket,
    errors: ["not_found", "not_configured"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "A presigned upload for a legend portrait",
  }),
  /** ADM-8a. Every visibility and status. */
  tournamentsList: defineEndpoint({
    id: "admin.tournaments.list",
    method: "GET",
    path: "/api/admin/tournaments",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    query: AdminTournamentsQuery,
    response: AdminTournamentsData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Every tournament for the admin list",
  }),
  /**
   * ADM-8b (`Idempotency-Key` required). Start window and the `TOURNAMENT_MAX_PLAYERS` cap are server refinements
   * (400 with the form's exact copy); positions must be PUBLISHED. No auto-join.
   */
  tournamentsCreate: defineEndpoint({
    id: "admin.tournaments.create",
    method: "POST",
    path: "/api/admin/tournaments",
    auth: "admin",
    class: "X",
    cache: "no-store",
    body: TournamentCreate,
    response: TournamentCreated,
    status: 201,
    errors: ["idempotency_key_reused", "in_flight", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Creates a tournament",
  }),
  /** ADM-8c. The edit form's model with its `version`. */
  tournamentsGet: defineEndpoint({
    id: "admin.tournaments.get",
    method: "GET",
    path: "/api/admin/tournaments/{slug}",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    params: TournamentSlugParams,
    response: AdminTournamentDetail,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "One tournament for the edit form",
  }),
  /** ADM-8d (`If-Match`). Before the start only (409 `already_started`); a start move moves the reminders. */
  tournamentsUpdate: defineEndpoint({
    id: "admin.tournaments.update",
    method: "PATCH",
    path: "/api/admin/tournaments/{slug}",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: TournamentSlugParams,
    body: TournamentPatch,
    response: AdminTournamentDetail,
    errors: ["precondition_failed", "conflict", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Edits a tournament before it starts",
  }),
  /** ADM-8e (reverification when it has participants). 409 `already_ended`; running games finish unscored. */
  tournamentsCancel: defineEndpoint({
    id: "admin.tournaments.cancel",
    method: "POST",
    path: "/api/admin/tournaments/{slug}/cancel",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: TournamentSlugParams,
    body: CancelTournamentBody,
    response: CancelTournamentData,
    errors: ["conflict", "reverification_required", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Cancels a tournament",
  }),
  /** ADM-8f (`Idempotency-Key`). A copy with a new start (same rules as create). */
  tournamentsDuplicate: defineEndpoint({
    id: "admin.tournaments.duplicate",
    method: "POST",
    path: "/api/admin/tournaments/{slug}/duplicate",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: TournamentSlugParams,
    body: DuplicateTournamentBody,
    response: TournamentDuplicated,
    status: 201,
    errors: ["idempotency_key_reused", "in_flight", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Duplicates a tournament with a new start",
  }),
  /** ADM-12. P5's `reports` (one table for every report kind). */
  reportsList: defineEndpoint({
    id: "admin.reports.list",
    method: "GET",
    path: "/api/admin/reports",
    auth: "admin",
    class: "R2",
    cache: "no-store",
    query: AdminReportsQuery,
    response: AdminReportsData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Reports by status",
  }),
  /** ADM-13. 409 `already_resolved`. */
  reportsResolve: defineEndpoint({
    id: "admin.reports.resolve",
    method: "POST",
    path: "/api/admin/reports/{ref}/resolve",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminRefParams,
    body: ResolveReportBody,
    response: ReportRow,
    errors: ["conflict", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Dismisses or actions a report",
  }),
  /**
   * ADM-14 (reverification). 403 `forbidden {reason: "self"}`, 409 `last_admin`. Suspend sets `users.isActive = false`
   * and bans the Clerk user through a seam that never reaches Clerk in local runs (interface check D-D).
   */
  usersSuspend: defineEndpoint({
    id: "admin.users.suspend",
    method: "POST",
    path: "/api/admin/users/{ref}/suspend",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminRefParams,
    body: SuspendUserBody,
    response: SuspendUserData,
    errors: ["conflict", "reverification_required", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Suspends or unsuspends a member",
  }),
  usersRename: defineEndpoint({
    id: "admin.users.rename",
    method: "POST",
    path: "/api/admin/users/{ref}/rename",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminRefParams,
    body: RenameUserBody,
    response: RenameUserData,
    errors: ["conflict", "not_found", "validation_failed"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Gives a reported member another username",
  }),
  usersClearProfile: defineEndpoint({
    id: "admin.users.clearProfile",
    method: "POST",
    path: "/api/admin/users/{ref}/clear-profile",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: AdminRefParams,
    body: ClearProfileBody,
    response: ClearProfileData,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Clears a reported member's display name, bio or photo",
  }),
  sharesTakeDown: defineEndpoint({
    id: "admin.shares.takeDown",
    method: "POST",
    path: "/api/admin/shares/{code}/take-down",
    auth: "admin",
    class: "X",
    cache: "no-store",
    params: ShareCodeParams,
    response: TakeDownShareData,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Switches a reported shared position off for everybody",
  }),
} as const;
