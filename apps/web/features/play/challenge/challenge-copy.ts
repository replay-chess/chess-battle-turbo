// Copy and pure helpers of the challenge screens (phase-09 plan §4.4 share page, §4.5–§4.6 accept page; boards
// V3ChallengeShare, V3ChallengeAccept, V3ChallengeAcceptGuest; §11.4 paywall copy). No React, no zod: the client
// screens, the server pages, the OG image and the unit tests all read these.
import type { ChallengePublic } from "@repo/contracts/http/challenges";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { PAIR_RATED_CAP } from "@repo/game-core/rating/rules";

type Dto = Pick<ChallengePublic, "creator" | "tc" | "rated" | "creatorColor" | "startFrom" | "position" | "studySeconds">;

const POOL: Record<ChallengePublic["tc"]["group"], string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };

/** "Blitz 5+3". */
export function tcTitle(tc: ChallengePublic["tc"]): string {
  return `${POOL[tc.group]} ${tc.label}`;
}

/** The starting clock as the bars show it: 300 → "5:00", 90 → "1:30". */
export function clockLabel(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** "the Opera Game" / "Kasparov vs Topalov" / "a shared position". */
export function positionName(dto: Pick<Dto, "startFrom" | "position">): string | null {
  if (!dto.position) return null;
  return dto.position.name;
}

/**
 * The share page's eyebrow: "Friend game · Blitz 5+3 · rated · from the start" (+ " · for @martin_k"). It names the
 * stakes the creator asked for (2026-12-15 staging: the waiting page never said rated or casual); the accept card
 * says "casual" when the pair cap applies at accept time.
 */
export function shareEyebrow(dto: Dto, to: string | null): string {
  const from = dto.position ? `from ${dto.position.name}` : "from the start";
  return ["Friend game", tcTitle(dto.tc), dto.rated ? "rated" : "casual", from, to ? `for @${to}` : null].filter(Boolean).join(" · ");
}

/** The accept page's eyebrow: "Challenge · Blitz 5+3 · rated" ("casual" when the pair cap makes it so: fix-r3). */
export function acceptEyebrow(dto: Dto, pairCapped = false): string {
  return `Challenge · ${tcTitle(dto.tc)} · ${dto.rated && !pairCapped ? "rated" : "casual"}`;
}

/** fix-r3: the queue's match-found note (features/play/queue QUEUE_COPY.pairCapNote), for friend challenges too. */
export const PAIR_CAP_NOTE = `Casual: you’ve played ${PAIR_RATED_CAP} rated games with them today.`;

/** The invitee's colour: the opposite of the creator's; null while random. */
export function inviteeSide(dto: Pick<Dto, "creatorColor">): "w" | "b" | null {
  if (dto.creatorColor === "white") return "b";
  if (dto.creatorColor === "black") return "w";
  return null;
}

/** The creator's colour on their own page; null while random. */
export function creatorSideOf(dto: Pick<Dto, "creatorColor">): "w" | "b" | null {
  if (dto.creatorColor === "white") return "w";
  if (dto.creatorColor === "black") return "b";
  return null;
}

export const sideWord = (side: "w" | "b" | null): string => (side === "w" ? "White" : side === "b" ? "Black" : "Random");

/** "You play White" / "Random, decided when you accept". */
export function inviteeColourLine(dto: Pick<Dto, "creatorColor">): string {
  const side = inviteeSide(dto);
  return side ? `You play ${sideWord(side)}` : "Random, decided when you accept";
}

function where(position: NonNullable<Dto["position"]>): string {
  const place = [position.event, position.year != null ? String(position.year) : null].filter(Boolean).join(" ");
  return place ? `${position.name}, ${place}` : position.name;
}

/** "From the Opera Game, Paris 1858. You play White. 30 s to study before the first move." */
export function acceptBody(dto: Dto): string {
  const side = inviteeSide(dto);
  const colour = side ? `You play ${sideWord(side)}.` : "Your colour is decided when you accept.";
  if (!dto.position) return `From the standard start. ${colour}`;
  const study = dto.studySeconds > 0 ? ` ${dto.studySeconds} s to study before the first move.` : "";
  return `From ${where(dto.position)}. ${colour}${study}`;
}

/** "{name} challenges you" (the h1 and the page title). */
export const challengesYou = (dto: Pick<Dto, "creator">): string => `${dto.creator.displayName} challenges you`;

/**
 * The `/join/<code>` tab title by the link's public status (fix-r2, staging 2026-12-04 m3: a cancelled link kept
 * "<name> challenges you" in the tab while the card read "This Game Doesn't Exist"). Only an open link names the
 * creator; an expired one says so (expiry is not private, §4.5); every other dead link reads like an unknown code.
 */
export function joinPageTitle(dto: Pick<ChallengePublic, "creator" | "status">): string {
  if (dto.status === "open") return `${challengesYou(dto)} | ReplayChess`;
  if (dto.status === "expired") return "This Link Has Expired | ReplayChess";
  if (dto.status === "accepted") return "Someone Else Joined First | ReplayChess";
  return "This Game Doesn’t Exist | ReplayChess";
}

/** "1212", "1102?" (provisional) or "" (no rating yet). */
export function ratingText(card: Pick<ChallengePublic["creator"], "rating" | "provisional">): string {
  if (card.rating == null) return "";
  return `${card.rating}${card.provisional ? "?" : ""}`;
}

/** Text of the Web Share sheet (§4.4). */
export const shareText = (name: string, tc: ChallengePublic["tc"]): string => `${name} challenges you to a ${tc.label} game on ReplayChess`;

/** "Waiting for your friend · 0:42" counter from the link's creation (whole seconds; hours roll into minutes). */
export function elapsedLabel(createdAtIso: string, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - Date.parse(createdAtIso)) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** The `opponent` hint (`?to=`): `@martin_k`, `martin_k` or `%40martin_k`; anything else is dropped (§11.2). */
export function opponentHint(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let v = raw;
  try {
    v = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const m = /^@?([A-Za-z0-9_]{3,20})$/.exec(v.trim());
  return m ? m[1]! : null;
}

export const SHARE_COPY = {
  title: "Challenge a Friend",
  linkLabel: "Your Link",
  copy: "Copy Link",
  copied: "Copied",
  copiedLine: "Link copied. Send it in any chat.",
  copyFallback: "Press ⌘C to copy",
  qrCaption: "Scan to join on a phone.",
  share: "Share…",
  waitingSub: "The board opens for both of you when they join.",
  /** P10 (plan §4.11): opens the notification prompt from the share page. */
  notifyMe: "Tell me when they join",
  cancel: "Cancel Challenge",
  /** fix-r3 follow-up: the pending label (a slow cancel showed ~2.5 s of nothing). */
  cancelling: "Cancelling…",
  joined: "Your friend joined",
  goToBoard: "Go to the Board",
  /** fix-r7: the action of the "challenges you to a new game" toast (opens the join page). */
  accept: "Accept",
  expiredEyebrow: "Link expired",
  expiredBody: "Challenge links last 24 hours. Nobody used this one.",
  newLinkLong: "Create a New Link",
  cancelledEyebrow: "Cancelled",
  // The friend's page reads "This Game Doesn't Exist" (§4.5 `unavailable`, owner script step 7); the plan's §4.4 line
  // promised another string (verify-1 UI #7).
  cancelledBody: "The link no longer works. Your friend will see “This game doesn't exist”.",
  newLink: "New Link",
  backToPlay: "Back to Play",
  errorEyebrow: "Error",
  errorBody: "Couldn't create the challenge. Nothing was sent.",
  tryAgain: "Try Again",
  friendName: "Your friend",
  notJoined: "Not joined yet",
  sendTo: (to: string) => `Send this link to @${to}`,
  declined: (name: string) => `${name} declined. The link still works for someone else.`,
} as const;

export const ACCEPT_COPY = {
  accept: "Accept Challenge",
  decline: "Decline",
  joining: "Joining…",
  /** The automatic second attempt after a slow or failed first one (fix-r2 F2). */
  stillJoining: "Still joining…",
  declined: "Challenge declined.",
  fromLabel: "From",
  timeLabel: "Time",
  colourLabel: "Colour",
  waitingForYou: "waiting for you",
  unavailableEyebrow: "Unavailable",
  unavailableTitle: "This Game Doesn't Exist",
  unavailableBody: "It may have been cancelled, or the link is mistyped.",
  /** `unavailable` for an expired link (the only dead-link reason the page names: expiry is not private). */
  expiredEyebrow: "Link expired",
  expiredTitle: "This Link Has Expired",
  expiredBody: "Challenge links last 24 hours. Ask your friend for a new one.",
  legacyBody: "This link is from an older version of ReplayChess. Ask your friend for a new one.",
  findAnother: "Find Another Game",
  startedEyebrow: "Already started",
  startedTitle: "Someone Else Joined First",
  startedBody: (name: string) => `${name}'s challenge is being played. You can watch it.`,
  watch: "Watch the Game",
  playSomeoneElse: "Play Someone Else",
  signIn: "Sign In",
  ownEyebrow: "Your own link",
  ownTitle: "Share This Link With a Friend",
  ownBody: "You created this challenge. It opens for whoever you send it to.",
  backToLink: "Back to the Link",
  signInToAccept: (name: string) => `Sign In to Accept ${name}'s Challenge`,
  startTrial: "New Here? Start a 7-Day Free Trial",
  comeBack: "You'll come straight back to this challenge.",
  inGame: "Finish your current game first.",
  /** 409 already_in_game without a ref: the creator is playing another game (CHL-3). */
  creatorInGame: (name: string) => `${name} is in another game right now. Try again when it ends.`,
  returnToGame: "Return to Game",
  failed: "Couldn't accept. Try again.",
  you: "You",
  /** `own_link`: the empty seat across from the creator (the share page's wording). */
  friendName: "Your friend",
  friendJoins: "joins from your link",
  /** The neutral opponent bar of `unavailable` (no details of the dead link). */
  opponent: "Opponent",
} as const;

/** The paywalled card's sentence (§4.5, §11.4): trial copy for a member who never trialled, renew copy otherwise. */
export function paywallLine(reason: SubscriptionReason, name: string): string {
  return reason === "trial_available"
    ? `Start your 7-day free trial to accept ${name}'s challenge.`
    : `Your membership has ended. Renew to play ${name}.`;
}

/**
 * fix-r3 (staging 2026-12-04 N2: a cancel the client gave up on after 15 s showed nothing): the share page's line under
 * Cancel Challenge when the cancel failed. The link is still open; the connection is blamed only when offline.
 */
export function cancelFailedText(kind: "offline" | "timeout" | "server" | "rate_limited" | "other" | null): string {
  switch (kind) {
    case "offline":
      return "Couldn't cancel: you're offline. The link still works; try again when you're back online.";
    case "timeout":
      return "Couldn't cancel: the server didn't answer in time. The link still works; try again.";
    case "server":
      return "Couldn't cancel: the server had a problem. The link still works; try again.";
    case "rate_limited":
      return "Couldn't cancel: too many tries. Wait a moment and try again.";
    default:
      return "Couldn't cancel. The link still works; try again.";
  }
}
