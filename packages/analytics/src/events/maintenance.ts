// Maintenance events (phase-11 plan §10.1, S20; TST X6). Client events, consent-gated (D6). P2's
// `server_restart_notice_shown` (./game.ts) is reused for the in-game restart chip, not declared again here.
import { z } from "zod";

/** CT http/system NoticeMode. */
export const MAINTENANCE_MODES = ["scheduled", "active", "resolved"] as const;
/** CT http/system NoticeArea. */
export const MAINTENANCE_AREAS = ["all", "online", "coach", "import"] as const;
/** The `/maintenance` page's offline rows (same kinds as the offline page). */
export const MAINTENANCE_OFFLINE_KINDS = ["bank", "bot", "lessons", "review"] as const;
/** A new pairing the socket refused with the `maintenance` ack (P9 queue / challenge, P12 find match). */
export const MAINTENANCE_REFUSED_ACTIONS = ["queue", "find_match", "challenge"] as const;

export const maintenanceClientEvents = {
  maintenance_viewed: z
    .object({ mode: z.enum(MAINTENANCE_MODES), affects: z.array(z.enum(MAINTENANCE_AREAS)).min(1).max(MAINTENANCE_AREAS.length) })
    .strict(),
  maintenance_offline_action: z.object({ kind: z.enum(MAINTENANCE_OFFLINE_KINDS) }).strict(),
  /** The shell toast after a `maintenance` ack. */
  maintenance_refused_action: z.object({ action: z.enum(MAINTENANCE_REFUSED_ACTIONS) }).strict(),
} as const;

export const maintenanceEvents = { ...maintenanceClientEvents } as const;
