// The challenge lifecycle as pure rules (phase-09 plan §4.4, §4.5, §8.9). No database here: the use cases in this
// directory read a row and ask these functions what it means.
//
//             create (CHL-1; the 6th open link auto-cancels the oldest)
//                  │
//                OPEN ──accept (CHL-3)──► ACCEPTED (gameId set)
//                  │ ├──creator DELETE (CHL-5)──► CANCELLED
//                  │ ├──decline (CHL-4)──► stays OPEN, declinedAt set   (owner decision D3 default: the link stays open)
//                  │ └──now ≥ expiresAt──► EXPIRED (derived on read and accept; written by the daily HOUSEKEEPING slice)
//                  └──creator account deleted──► row deleted (Cascade)
//
// Public statuses (CHL-2, the accept page, OG-1): `expired` is derived for an OPEN row past `expiresAt` (GETs never
// write); `unavailable` is an OPEN row whose creator can no longer play (lapsed membership; the reason is never shown).
import type { ChallengePublicStatus } from "@repo/contracts/http/challenges";

export const CHALLENGE_STATUSES = ["OPEN", "ACCEPTED", "DECLINED", "CANCELLED", "EXPIRED"] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

export const CHALLENGE_STARTS = { start: "START", legend: "LEGEND", shared: "SHARED" } as const;
export type ChallengeStartDb = (typeof CHALLENGE_STARTS)[keyof typeof CHALLENGE_STARTS];
export type ChallengeStartWire = keyof typeof CHALLENGE_STARTS;

export function startToWire(start: string): ChallengeStartWire {
  return start === "LEGEND" ? "legend" : start === "SHARED" ? "shared" : "start";
}

export function isChallengeStatus(value: unknown): value is ChallengeStatus {
  return typeof value === "string" && (CHALLENGE_STATUSES as readonly string[]).includes(value);
}

/** What a reader sees for a stored row (`expired` = the database clock is at or past `expiresAt`). */
export function publicStatusOf(row: { status: ChallengeStatus; expired: boolean; creatorPlays: boolean }): ChallengePublicStatus {
  switch (row.status) {
    case "OPEN":
      if (row.expired) return "expired";
      return row.creatorPlays ? "open" : "unavailable";
    case "ACCEPTED":
      return "accepted";
    case "EXPIRED":
      return "expired";
    case "CANCELLED":
      return "cancelled";
    case "DECLINED":
      return "declined";
  }
}

// ── The accept page (`/join/[code]`, §4.5, §4.6, §11.1) ─────────────────────────────────────────────────────────────
export const ACCEPT_PAGE_STATES = [
  "default",
  "loading",
  "joining",
  "unavailable",
  "already_started",
  "own_link",
  "paywalled",
  "logged_out",
] as const;
export type AcceptPageState = (typeof ACCEPT_PAGE_STATES)[number];

/** The states the server decides (loading and joining are client states). */
export type ServerAcceptState = Exclude<AcceptPageState, "loading" | "joining">;

export type AcceptViewer = {
  /** users.id as a decimal string (the cached projection stores ids as strings). */
  id: string;
  /** `entitlement.member` (paywall off and admins count as members). */
  member: boolean;
};

export type AcceptDecision =
  | { kind: "state"; state: ServerAcceptState }
  /** The viewer is one of the two players of the accepted game: straight to it (§4.5 `already_started`). */
  | { kind: "game"; gameRef: string };

/**
 * The page state for a challenge row and a viewer (null = signed out). The creator always sees `own_link` (even after
 * the accept, the share page redirects them to the game instead); a player of the accepted game goes to the game; an
 * unknown code is `unavailable` (404 from not-found.tsx is for malformed codes only).
 */
export function acceptPageState(
  row: { publicStatus: ChallengePublicStatus; creatorId: string; acceptedById: string | null; gameRef: string | null } | null,
  viewer: AcceptViewer | null,
): AcceptDecision {
  if (!row) return { kind: "state", state: "unavailable" };
  if (viewer && viewer.id === row.creatorId) {
    if (row.publicStatus === "accepted" && row.gameRef) return { kind: "game", gameRef: row.gameRef };
    // fix-r3 (staging 2026-12-04 item 13): a dead link (cancelled, expired, declined) is dead for its creator too: the
    // card says what the tab title says, never "Share This Link With a Friend". A lapsed creator's open link
    // (`unavailable` to others) is still theirs to share or cancel.
    if (row.publicStatus === "open" || row.publicStatus === "unavailable") return { kind: "state", state: "own_link" };
    return { kind: "state", state: "unavailable" };
  }
  if (row.publicStatus === "accepted") {
    if (viewer && row.acceptedById === viewer.id && row.gameRef) return { kind: "game", gameRef: row.gameRef };
    return { kind: "state", state: "already_started" };
  }
  if (row.publicStatus !== "open") return { kind: "state", state: "unavailable" };
  if (!viewer) return { kind: "state", state: "logged_out" };
  return { kind: "state", state: viewer.member ? "default" : "paywalled" };
}

// ── The creator's share page (`/play/friend/[code]`, §4.4) ──────────────────────────────────────────────────────────
export const SHARE_PAGE_STATES = ["waiting", "copied", "joined", "expired", "cancelled", "error"] as const;
export type SharePageState = (typeof SHARE_PAGE_STATES)[number];

/**
 * The share page's state from the public status (the creator's view; `copied` and `error` are client states).
 * A lapsed creator's own link reads `waiting` (they can still cancel it; the invitee sees `unavailable`).
 */
export function sharePageStateOf(status: ChallengePublicStatus): Extract<SharePageState, "waiting" | "joined" | "expired" | "cancelled"> {
  switch (status) {
    case "open":
    case "unavailable":
      return "waiting";
    case "accepted":
      return "joined";
    case "expired":
      return "expired";
    case "cancelled":
    case "declined":
      return "cancelled";
  }
}

// ── Colours (§8.4: white/black honoured, random is a coin flip at accept) ─────────────────────────────────────────
export type CreatorColor = "white" | "black" | "random";

export function isCreatorColor(value: unknown): value is CreatorColor {
  return value === "white" || value === "black" || value === "random";
}

/** The creator's side at accept; `coin` is 0 or 1 (`crypto.randomInt(2)`), used only for random. */
export function creatorSide(color: CreatorColor, coin: number): "w" | "b" {
  if (color === "white") return "w";
  if (color === "black") return "b";
  return coin === 0 ? "w" : "b";
}

/** The invitee's colour as the accept page words it. */
export function inviteeColorText(color: CreatorColor): string {
  if (color === "white") return "You play Black";
  if (color === "black") return "You play White";
  return "Random, decided when you accept";
}
