/**
 * Profile visibility projections (P10 §8.7, D1). Two pure functions, so a public route can never depend on who is
 * asking:
 *
 * - `publicProjection(target)` decides what every caller (guests, crawlers, members) gets from the public routes
 *   (PLY-1…5, `/p/{u}`, the public part of `/u/{u}`). It takes no viewer argument at all.
 * - `viewerProjection(viewer, target, blocks)` decides the per-viewer bits (PLY-7 and the per-viewer part of
 *   `/u/{u}`): relation, access, Challenge, presence ticket, head-to-head, the Block/Unblock menu item.
 *
 * Blocking is an interaction control (no challenge, no pairing, no presence, no h2h), not a privacy control for public
 * data. A viewer the target blocked is shown the private card, so the block itself is never revealed (§4.2).
 */
import type { PlayerPublic, PlayerViewer } from "@repo/contracts/http/players";

export type ProfileVisibilityValue = "PUBLIC" | "PRIVATE";
export type ProfileAccess = "full" | "limited";

/** The target user's row as the projections need it. */
export interface ProjectionTarget {
  /** users."referenceId" (the userRef). */
  ref: string;
  visibility: ProfileVisibilityValue;
  isActive: boolean;
  /** Set for a row kept after deletion started (never served). */
  deleted?: boolean;
}

/** The game sources a projection may show (§14 Q3: imported games only on the owner's own view). */
export type GameSources = "replay" | "all";

export type PublicProjection =
  | { found: false }
  | {
      found: true;
      access: ProfileAccess;
      /** Public profiles are `noindex` in v1 (§8.7 table). */
      robots: "noindex";
      sources: "replay";
    };

/** §8.7 public projection: full for PUBLIC, limited for PRIVATE, 404 for an inactive or deleted target. */
export function publicProjection(target: ProjectionTarget): PublicProjection {
  if (!target.isActive || target.deleted) return { found: false };
  return {
    found: true,
    access: target.visibility === "PRIVATE" ? "limited" : "full",
    robots: "noindex",
    sources: "replay",
  };
}

/**
 * Applies `limited` to a public body: `bio`, `gamesTotal` and `overview` are omitted (name, rating, linked chips
 * stay). A `full` body is returned unchanged.
 */
export function applyAccess(body: PlayerPublic, access: ProfileAccess): PlayerPublic {
  if (access === "full") return { ...body, access };
  return {
    ...body,
    access,
    player: { ...body.player, bio: null, gamesTotal: null, gamesImported: null },
    overview: null,
  };
}

/** Who is looking (signed in). */
export interface ProjectionViewer {
  ref: string;
  /** Entitled member (or admin): may challenge, watch presence and see head-to-head. */
  member: boolean;
}

/** The block relation between viewer and target, read in the same statement as the h2h aggregate (PLY-7). */
export interface BlockRelation {
  /** The viewer blocked the target. */
  viewerBlockedTarget: boolean;
  /** The target blocked the viewer (never revealed to the viewer). */
  targetBlockedViewer: boolean;
}

export const NO_BLOCKS: BlockRelation = { viewerBlockedTarget: false, targetBlockedViewer: false };

export type ViewerProjection =
  | { found: false }
  | {
      found: true;
      relation: PlayerViewer["relation"];
      access: ProfileAccess;
      /** The game sources the page may show: all on the own page, Replay only elsewhere. */
      sources: GameSources;
      canChallenge: boolean;
      /** The viewer blocked the target (menu shows Unblock). Never true for a block in the other direction. */
      blocked: boolean;
      /** Sign a presence ticket (§8.8): full access, member viewer, not self, no block either way. */
      presence: boolean;
      /** Compute the head-to-head card. */
      h2h: boolean;
      /** Non-members get [Start 7-day free trial] → /pricing instead of [Challenge]. */
      challengeCta: "challenge" | "pricing" | null;
    };

/** §8.7 viewer projection. */
export function viewerProjection(
  viewer: ProjectionViewer,
  target: ProjectionTarget,
  blocks: BlockRelation = NO_BLOCKS,
): ViewerProjection {
  const base = publicProjection(target);
  if (!base.found) return { found: false };

  if (viewer.ref === target.ref) {
    return {
      found: true,
      relation: "self",
      access: "full",
      sources: "all",
      canChallenge: false,
      blocked: false,
      presence: false,
      h2h: false,
      challengeCta: null,
    };
  }

  const relation = viewer.member ? "member" : "non_member";
  const anyBlock = blocks.viewerBlockedTarget || blocks.targetBlockedViewer;
  // The target blocked the viewer: exactly the private rendering, with no Challenge (§4.2 "hidden when a block exists
  // either way") and no hint of why.
  const access: ProfileAccess = blocks.targetBlockedViewer ? "limited" : base.access;
  const canChallenge = viewer.member && !anyBlock;
  return {
    found: true,
    relation,
    access,
    sources: "replay",
    canChallenge,
    // Only the viewer's own block shows (Unblock in the menu); a block by the target is never reported.
    blocked: blocks.viewerBlockedTarget,
    presence: viewer.member && access === "full" && !anyBlock,
    h2h: viewer.member && access === "full" && !anyBlock,
    challengeCta: viewer.member ? (canChallenge ? "challenge" : null) : "pricing",
  };
}
