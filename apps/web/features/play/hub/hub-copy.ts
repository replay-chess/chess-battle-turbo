// The Play hub's words (phase-09 plan §4.1 "Per-tab content", "States", §8.11; board V3PlayHub). DS rules: buttons in
// Title Case, no exclamation marks, the strength captions and persona lines from game-core (§8.11).
import type { Side } from "@repo/contracts/socket/game";
import { BOT_PERSONAS, strengthCaption, type HubBotStep } from "@repo/game-core/matchmaking/fallback";
import type { RatingPool } from "@repo/game-core/rules/timeClass";
import type { HubColor, HubTab, OnlinePos } from "./hub-state";
import { poolWord } from "./hub-state";

export const HUB_TITLE = "New Game";
export const TAB_LABELS: Record<HubTab, string> = { legend: "Legend", bot: "Bot", friend: "Friend", online: "Online" };

export const CTA_LABELS: Record<HubTab, string> = {
  legend: "Play This Position",
  bot: "Play the Bot",
  friend: "Create Challenge Link",
  online: "Find Opponent",
};
export const CREATING_LABEL = "Creating game…";
/** fix-r6 (staging m6): the CTA's hidden busy label before hydration: nothing is being created yet. */
export const LOADING_LABEL = "Loading…";
/** The busy label the CTA carries: "Loading…" while the page is not hydrated, "Creating game…" once it can create. */
export function ctaLoadingLabel(pending: boolean): string {
  return pending ? LOADING_LABEL : CREATING_LABEL;
}

export const NOTES = {
  legend: "vs Engine at your level · you can also queue online from the Online tab.",
  bot: "Unlimited bot games. Unrated, but the coach still reviews them.",
  friend: "Your friend picks up the link; no account needed to view.",
} as const;

/** The Legend tab when its CTA opens Phase 8's practice route (`learn-v3`): a study phase, the position's own clock. */
export const LEGEND_PRACTICE_NOTE = "Legend practice: study the position, then play it at its own clock.";
/** The Legend CTA while the search hides every position or the selected one (nothing to play is in view). */
export const PICK_POSITION_NOTE = "Pick a position from the list to play it.";

export const OFFLINE_NOTE = "Needs a connection";
export const LIVE_GAME_NOTE = "Finish your current game first.";
/**
 * fix-r6 (staging 6065f6db M1: a bot or legend game could start during a live human game, with nothing said; the owner
 * has not decided whether to block it): the Bot and Legend CTAs stay enabled and say what that game is doing.
 */
export function liveEngineNote(opponentName: string | null): string {
  return opponentName ? `You’re still in a game against ${opponentName}: its clock keeps running.` : "You’re still in a live game: its clock keeps running.";
}

export const ERROR_TEXT = "Failed to create game. Check your connection and try again.";
/**
 * fix-r3 (staging 2026-12-04 N2: a create the client gave up on after 15 s said "Check your connection" on a working
 * connection): the copy follows why it failed (lib/api/errors.ts failureKindOf). The connection is blamed only when the
 * browser is offline; a request nobody answered says so.
 */
export function createErrorText(kind: "offline" | "timeout" | "server" | "rate_limited" | "other" | null): string {
  switch (kind) {
    case "offline":
      return ERROR_TEXT;
    case "timeout":
      return "Failed to create game. The server didn't answer in time. Try again.";
    case "server":
      return "Failed to create game. The server had a problem. Try again.";
    default:
      return "Failed to create game. Try again.";
  }
}
export const GONE_TEXT = "That position is no longer available.";
export const DAILY_CAP_TEXT = "You've created a lot of links today. Try again tomorrow.";
export const LIMIT_TRIAL_TEXT = "Start your 7-day free trial to play.";
export const LIMIT_ENDED_TEXT = "Your membership has ended. Your free trial has been used, so renew to play legend positions and get new reviews.";
export const LIMIT_PAYMENT_TEXT = "Your last payment didn't go through. Update your payment method to play.";
/** P10 (phase-10 §11.4): inside a pause window (only reachable with `account-v3` on). */
export const LIMIT_PAUSED_TEXT = "Your membership is paused. Resume it to play.";

export const LEGEND_LABEL = "Legendary Positions";
export const SEARCH_PLACEHOLDER = "Search legends…";
export const SEARCH_EMPTY_HINT = "Try a player, an event or a year.";
export const CLEAR_SEARCH = "Clear Search";
export const NO_POSITIONS_TITLE = "No Legend Positions Yet";
export const NO_POSITIONS_BODY = "Legend positions appear here once they are published.";

export const FRIEND_START_HINT = "You get a link and a QR code. The game starts when your friend opens it.";
export const FRIEND_CASUAL = "Casual: shared and legend positions are never rated";
export const ONLINE_LEGEND_HINT = "Both players get the same famous position and a 30 s look before the first move.";
export const ONLINE_START_ONLY = "Everyone starts from the standard position for now.";

/** "No legends match “zzz”". */
export function searchEmptyTitle(q: string): string {
  return `No legends match “${q.trim()}”`;
}

/** "Rated · Blitz pool · you play a random colour" (fix-r25: Online is always a random colour; there is no picker). */
export function onlineNote(pool: RatingPool): string {
  return `Rated · ${poolWord(pool)} pool · you play a random colour`;
}

/** "You have a game in progress vs martin_k." */
export function liveGameText(opponentName: string | null): string {
  return opponentName ? `You have a game in progress vs ${opponentName}.` : "You have a game in progress.";
}

/** The strength caption with the "Close to your rating." clause (§8.11). */
export function strengthText(step: HubBotStep, rating: number | null): string {
  return strengthCaption(step, rating);
}

/** aria-valuetext of the slider: "1200, Knows tactics, slips under pressure. Close to your rating." */
export function strengthValueText(step: HubBotStep, rating: number | null): string {
  return `${step}, ${strengthCaption(step, rating)}`;
}

/** "Opera Game" style short names: the surname of each side ("Kasparov vs Topalov"); team names stay whole. */
export function shortName(full: string): string {
  const name = full.trim();
  if (/\s(&|and)\s/i.test(name) || !name.includes(" ")) return name;
  const parts = name.split(/\s+/);
  return parts[parts.length - 1]!;
}

export type PositionWords = { white: string; black: string; event: string | null; year: number | null; sideToMove: Side };

/** "Kasparov vs Topalov". */
export function positionName(p: PositionWords): string {
  return `${shortName(p.white)} vs ${shortName(p.black)}`;
}

/** "Wijk aan Zee 1999 · White to move". */
export function positionSub(p: PositionWords): string {
  const where = [p.event, p.year != null ? String(p.year) : null].filter(Boolean).join(" ");
  const move = p.sideToMove === "w" ? "White to move" : "Black to move";
  return where ? `${where} · ${move}` : move;
}

/** "Attack" for the first theme key. */
export function themeLabel(themes: readonly string[]): string | null {
  const t = themes[0];
  return t ? t.charAt(0).toUpperCase() + t.slice(1).replace(/[-_]+/g, " ") : null;
}

export type BarCopy = { initials: string; name: string; sub: string };

/** The Online opponent hint (fix-r27). */
export const ONLINE_OPPONENT_SUB = "closest rating first · widens while you wait";

/** The preview's opponent bar per tab (board V3PlayHub `oppInit` / `oppName` / `oppSub`). */
export function opponentBar(input: {
  tab: HubTab;
  strength: HubBotStep;
  /** The side the engine plays, and its player (Legend). */
  legendOpponent: string | null;
  opponent: string | null;
  rating: number | null;
}): BarCopy {
  switch (input.tab) {
    case "legend":
      return { initials: "E", name: "Engine", sub: input.legendOpponent ? `plays ${input.legendOpponent}’s side` : "plays the other side" };
    case "bot": {
      const p = BOT_PERSONAS[input.strength];
      return { initials: "B", name: p.title, sub: p.quote };
    }
    case "friend":
      return input.opponent
        ? { initials: "?", name: `@${input.opponent}`, sub: "joins from your link" }
        : { initials: "?", name: "Your friend", sub: "joins from your link" };
    case "online":
      // fix-r27: no fixed ±100 window is shown. The queue starts at the closest rating and its range keeps widening
      // to any rating while the member waits (fix-r25), so a number here was wrong after the first seconds.
      return { initials: "?", name: "Opponent", sub: ONLINE_OPPONENT_SUB };
  }
}

/** The friend opponent hint under the options (not designed; kit Field hint style). */
export function opponentHintText(opponent: string): string {
  return `Send this link to @${opponent}. Anyone with the link can accept.`;
}

/** The phone summary card's last line: "Blitz 5+3 · You play White" / "Random colour". */
export function colourLabel(color: HubColor): string {
  return color === "random" ? "Random colour" : `You play ${color === "white" ? "White" : "Black"}`;
}

/**
 * The phone summary card's last line. Online says "Rated" here too (fix-r27): at phone width the note under the
 * button ("Rated · Blitz pool · you play a random colour") is hidden, and this card is the only place left to say it.
 */
export function summaryLine(input: { tab: HubTab; group: string; tc: string; color: HubColor }): string {
  const line = `${input.group} ${input.tc} · ${colourLabel(input.color)}`;
  return input.tab === "online" ? `Rated · ${line}` : line;
}

/** The Online tab's position words for the preview cards. */
export function onlineStartWords(pos: OnlinePos): { name: string; sub: string } | null {
  return pos === "start" ? { name: "Standard start position", sub: "White to move" } : null;
}

/** "MK" from "Martin Kovacs", "KO" from "Knight Owl", "KN" from "knightowl_88" (number-only words are skipped). */
export function initialsOf(name: string): string {
  const words = name.trim().split(/[\s_.-]+/).filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return "?";
  const first = words[0]!;
  return (words.length > 1 ? `${first.charAt(0)}${words[1]!.charAt(0)}` : first.slice(0, 2)).toUpperCase();
}
