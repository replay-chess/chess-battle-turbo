// Return targets (phase-11 plan §7.1 A2, §7.2, §8.2-§8.3; D23). `GET /api/return-target?path=` describes where a
// visitor goes back to after signing in or paying: a label for the auth aside, the pricing banner and checkout
// activation, plus a board for public catalogue rows only. It never describes a private resource: `/game/<ref>`,
// `/review/<ref>` and tournaments get fixed `page` labels with no lookup and no FEN, so the public, CDN-cached answer
// cannot reveal whether something private exists (api-perf AP-29). Unsafe or unknown paths answer 204, never a 4xx
// (no oracle).
import { z } from "zod";

/** The longest `path` accepted (the handler normalises it: query and hash dropped). */
export const RETURN_TARGET_PATH_MAX = 512;
/** CDN lifetime of an answer, 200 or 204 (plan §7.1 A2). */
export const RETURN_TARGET_S_MAXAGE = 3600;

export const ReturnTargetQuery = z.object({ path: z.string().min(1).max(RETURN_TARGET_PATH_MAX) });
export type ReturnTargetQuery = z.infer<typeof ReturnTargetQuery>;

/** D23: no "game", no "tournament". */
export const ReturnTargetKind = z.enum(["legend_position", "legend", "opening", "challenge", "page"]);
export type ReturnTargetKind = z.infer<typeof ReturnTargetKind>;

export const ReturnTargetVerb = z.enum(["play", "open", "review", "join"]);
export type ReturnTargetVerb = z.infer<typeof ReturnTargetVerb>;

export const ReturnTarget = z.object({
  kind: ReturnTargetKind,
  /** "Kasparov vs Topalov" */
  label: z.string().max(80),
  /** "Wijk aan Zee 1999 · White to move after 23…Qd6" */
  detail: z.string().max(120).optional(),
  verb: ReturnTargetVerb,
  /** Only for legend_position, opening and challenge. */
  fen: z.string().max(100).optional(),
  orientation: z.enum(["white", "black"]).optional(),
});
export type ReturnTarget = z.infer<typeof ReturnTarget>;

/** The kinds that may carry a board (`fen`); a `page` or `legend` answer never does. */
export const RETURN_TARGET_KINDS_WITH_BOARD = ["legend_position", "opening", "challenge"] as const satisfies readonly ReturnTargetKind[];
