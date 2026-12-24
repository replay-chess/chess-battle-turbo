// Admin console events (phase-12 plan §10.1, §10.3). Closed property sets: the audit action (one of the actions the
// admin writes record in `audit_logs`), the entity kind, the FIELD NAMES an edit touched (never their values), health
// states and the §8.10 FEN rule that failed (never the FEN). No ref of the edited row, no name, no reason text.
//
// `admin_action` is the server event every ADM write sends from `after()` (`distinct_id` = the admin's ref), only when
// the admin allows analytics (the record that counts is `audit_logs`); the rest are client events of the admin pages.
import { z } from "zod";
import { ACCOUNT_DEVICES } from "./account";

/** The audit actions of §10.3 an admin write produces (`admin_action.action`). */
export const ADMIN_ACTIONS = [
  "tournament.created",
  "tournament.updated",
  "tournament.cancelled",
  "tournament.duplicated",
  "tournament.started",
  "tournament.ended",
  "admin.position_created",
  "admin.position_updated",
  "admin.position_archived",
  "admin.legend_created",
  "admin.legend_updated",
  "admin.legend_portrait_replaced",
  "moderation.report_resolved",
  "moderation.user_suspended",
  "moderation.user_renamed",
  "moderation.profile_cleared",
  "moderation.share_taken_down",
] as const;
export const ADMIN_ENTITIES = ["tournament", "position", "legend", "report", "user", "share"] as const;
/** The quick actions of the dashboard (§4.10). */
export const ADMIN_QUICK_ACTIONS = ["new_tournament", "new_position", "positions_drafts", "legends_portraits", "reports_open"] as const;
/** = SOCKET_HEALTH / ANALYSIS_HEALTH of @repo/contracts/http/admin (drift-tested). */
export const ADMIN_SOCKET_HEALTH = ["healthy", "degraded", "down", "unknown"] as const;
export const ADMIN_ANALYSIS_HEALTH = ["normal", "busy", "backed_up", "unknown"] as const;
/** The §8.10 checks of `validateFenStrict`, in order (WEB/lib/admin/fen.ts names them the same). */
export const ADMIN_FEN_RULES = [
  "fields",
  "ranks",
  "rank_squares",
  "side_to_move",
  "kings",
  "pawn_rank",
  "opponent_in_check",
  "chess_js",
] as const;

/** A field name (`maxParticipants`, `portraitLicence`): key names only, never values. */
const fieldName = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);
const fields = z.array(fieldName).max(16);
/** A snake_case error code (HTTP or client), never free text. */
const code = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

const common = { device: z.enum(ACCOUNT_DEVICES).optional() };
const ev = <S extends z.ZodRawShape>(shape: S) => z.object({ ...common, ...shape }).strict();

export const adminClientEvents = {
  admin_dashboard_viewed: ev({ health_socket: z.enum(ADMIN_SOCKET_HEALTH), health_analysis: z.enum(ADMIN_ANALYSIS_HEALTH) }),
  admin_quick_action_clicked: ev({ action: z.enum(ADMIN_QUICK_ACTIONS) }),
  admin_position_fen_invalid: ev({ rule: z.enum(ADMIN_FEN_RULES) }),
  admin_tournament_create_failed: ev({ code, fields }),
} as const;

export const adminServerEvents = {
  /** Every ADM write (and a host's or admin's TOU-9 start/end), after it committed (`ok: true`) or failed. */
  admin_action: z
    .object({ action: z.enum(ADMIN_ACTIONS), entity: z.enum(ADMIN_ENTITIES), fields, ok: z.boolean() })
    .strict(),
} as const;

export const adminEvents = { ...adminClientEvents, ...adminServerEvents } as const;
