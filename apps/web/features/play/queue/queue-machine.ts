// The matchmaking queue's state machine and copy (phase-09 plan §4.2, §4.3, §5.5, §5.6, §7.3; boards V3Queue,
// V3NoOpponent, V3MatchFound). Pure: no React, no socket, no zod (the client bundle imports it), so every transition and
// every label is unit-tested (queue-machine.test.ts). `useQueue` feeds it socket acks and events; the demo routes build
// a model per state with `demoModel`.
//
//   initializing → searching → widened ─┐
//        │              │ └→ matched (countdown → ready → /game/<ref>)
//        │              ├→ timeout → creating → /game/<ref> (bot from the same position)
//        │              ├→ cancelling → /play?tab=online
//        │              └→ error (moved) / offline (rejoins with `since`, the timer continues)
//        └→ error (ack error, ack timeout, 10 s without a connection, a failed creation)
import type { PositionPreview, TcGroup } from "@repo/contracts/http/challenges";
import type { QueueJoinOk, QueueMatchedEvent, QueueRange } from "@repo/contracts/socket/queue";
import type { GameCreateInput } from "@repo/contracts/http/games";
import { fallbackBot, type FallbackBot } from "@repo/game-core/matchmaking/fallback";
import { isTcPreset, presetPool, presetSeconds, type TcPreset } from "@repo/game-core/rules/timeClass";
import { PAIR_RATED_CAP } from "@repo/game-core/rating/rules";
import { legendPlayTarget } from "@/lib/play/legend-play";

// ── URL params (`/play/online?tc=5%2B3&pos=legend`) ─────────────────────────────────────────────────────────────────
// fix-r25 (owner 2026-12-31): Online games are always a random colour. The page takes no colour; a `color=` left in an
// old link or bookmark is ignored, whatever it says.
export type QueuePos = "legend" | "start";
export type QueueParams = { tc: TcPreset; pos: QueuePos };

/** What `queue:join` sends as the colour: older socket servers require the field; newer ones ignore it. */
export const QUEUE_WIRE_COLOR = "random" as const;

const one = (v: string | string[] | null | undefined): string | undefined => (Array.isArray(v) ? v[0] : (v ?? undefined));

/**
 * The page's params, or null (→ `/play?tab=online`). `tc` is required ("5+3"; a `+` that arrived unescaped reads as a
 * space and is accepted); `pos` defaults to legend (the matchmaker falls back to the standard start without a usable
 * legend pool). `color` is not read.
 */
export function parseQueueParams(sp: Readonly<Record<string, string | string[] | undefined>> | URLSearchParams): QueueParams | null {
  const get = (k: string) => (sp instanceof URLSearchParams ? (sp.get(k) ?? undefined) : one(sp[k]));
  const tc = get("tc")?.trim().replace(/\s+/g, "+");
  if (!isTcPreset(tc)) return null;
  const posRaw = get("pos");
  const pos: QueuePos | null = posRaw === undefined || posRaw === "" ? "legend" : posRaw === "legend" || posRaw === "start" ? posRaw : null;
  if (!pos) return null;
  return { tc, pos };
}

/** The queue page for these params (the hub's Online CTA, P2's "Find Another Opponent", Try Again). */
export function queueHref(p: QueueParams): string {
  return `/play/online?${new URLSearchParams({ tc: p.tc, pos: p.pos }).toString()}`;
}

/** Back to the hub's Online tab with the same selections. */
export function hubHref(p: Pick<QueueParams, "tc" | "pos">): string {
  return `/play?${new URLSearchParams({ tab: "online", tc: p.tc, pos: p.pos }).toString()}`;
}

// ── Labels ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const POOL_LABEL: Record<TcGroup, string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };

export function groupOfPreset(tc: TcPreset): TcGroup {
  return presetPool(tc).toLowerCase() as TcGroup;
}

/** "Blitz" */
export function poolLabel(pool: TcGroup): string {
  return POOL_LABEL[pool];
}

/** "Blitz 5+3 · rated": the phone header, the Time row, the match-found line. */
export function tcLine(tc: TcPreset, rated = true): string {
  return `${poolLabel(groupOfPreset(tc))} ${tc} · ${rated ? "rated" : "casual"}`;
}

/** "0:07", "1:00", "12:05" (floor of the seconds; negative reads 0:00). */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The player bars' clock: the preset's initial time ("5:00", "15:00"). */
export function presetClock(tc: TcPreset): string {
  return clockText(presetSeconds(tc).initialSeconds * 1000);
}

/** "1084–1284 · ±100" (en dash); "Any rating" once the server says the range is unlimited (fix-r25). */
export function rangeText(range: QueueRange): string {
  if (range.any === true) return ANY_RATING;
  return `${range.min}–${range.max} · ±${range.plusMinus}`;
}

export const ANY_RATING = "Any rating";

/** The Position row: "Paris Opera, 1858" (event and year), else the game's name; "Standard start" without a preview. */
export function positionShort(preview: PositionPreview | null): string {
  if (!preview) return "Standard start";
  if (preview.event) return preview.year ? `${preview.event}, ${preview.year}` : preview.event;
  return preview.year ? `${preview.name}, ${preview.year}` : preview.name;
}

/** The match-found block's second line: "Paris Opera, 1858 · White to move after 9…b5". */
export function positionDetail(preview: PositionPreview): string {
  const where = [preview.event, preview.year].filter((x) => x !== null && x !== "").join(", ");
  const side = preview.sideToMove === "w" ? "White" : "Black";
  const after = preview.afterLabel ? ` ${preview.afterLabel.charAt(0).toLowerCase()}${preview.afterLabel.slice(1)}` : "";
  return `${where ? `${where} · ` : ""}${side} to move${after}`;
}

/** The board's accessible name. */
export function boardLabel(preview: PositionPreview | null, waiting: boolean): string {
  const base = preview
    ? `${preview.name}${preview.year ? `, ${preview.year}` : ""}${preview.afterLabel ? `, ${preview.afterLabel.charAt(0).toLowerCase()}${preview.afterLabel.slice(1)}` : ""}. ${preview.sideToMove === "w" ? "White" : "Black"} to move.`
    : "Standard start position.";
  return waiting ? `${base} Waiting for an opponent.` : base;
}

/** The own bar's colour line before a match (Online is always a random colour). */
export const COLOUR_AT_MATCH = "Colour picked at the match";

export const SIDE_WORD = { w: "White", b: "Black" } as const;

/** The rating bucket of `queue_joined` (1184 → 1100). */
export function ratingBucket(rating: number): number {
  return Math.min(4_000, Math.max(0, Math.floor(rating / 100) * 100));
}

// ── The model ────────────────────────────────────────────────────────────────────────────────────────────────────────
export const QUEUE_STATES = ["initializing", "searching", "widened", "cancelling", "error", "offline", "timeout", "creating"] as const;
export type QueueState = (typeof QUEUE_STATES)[number] | "matched";
export const MATCH_STATES = ["countdown", "ready"] as const;
export type MatchState = (typeof MATCH_STATES)[number];

/** `error` variants (§4.2): the default copy, and by code. `paywall` is never shown long: the hook leaves for /pricing. */
export type QueueErrorKind = "default" | "in_game" | "rate_limited" | "moved" | "bot_failed" | "paywall";
export const QUEUE_ERROR_VARIANTS = ["in_game", "rate_limited", "moved"] as const;
/** `queue_error.code` (analytics). */
export type QueueErrorCode = "timeout" | "connect" | "already_in_game" | "rate_limited" | "moved" | "internal";

export type QueueError = {
  kind: QueueErrorKind;
  code: QueueErrorCode;
  /** `already_in_game`: the game to return to. */
  gameRef?: string;
  /** `rate_limited`: when Try Again enables (client clock, ms). */
  retryAt?: number;
  /** `bot_failed`: the API error code (shown as `data-detail` for support and the specs, never as copy). */
  detail?: string;
};

/** What the last `queue:join` ack said, with the server clock offset (server − client) measured at its arrival. */
export type JoinInfo = Omit<QueueJoinOk, "ok" | "serverNow"> & { offsetMs: number; ackMs: number };

export type MatchInfo = QueueMatchedEvent & { offsetMs: number; receivedAt: number };

export type QueueModel = {
  state: QueueState;
  join: JoinInfo | null;
  /** The server's original `joinedAt` this tab resumes with (`queue:join.since`); null = a new search. */
  since: number | null;
  widened: { range: QueueRange; merged: boolean } | null;
  /**
   * fix-r5 F14 (`queue:held`): the member's only compatible opponent is the one they just played, held back until
   * `until` (server ms); the card says so instead of leaving the widening to explain the wait.
   */
  held: { until: number; /** fix-r6: whole seconds left when the event arrived (the status line's "about N s"). */ seconds?: number | null } | null;
  match: MatchInfo | null;
  error: QueueError | null;
  searchedMs: number | null;
  /** `server:restarting` while searching: "Server update · rejoining in a few seconds" until the next ack. */
  restarting: boolean;
  /** Bumped by every new attempt (Try Again, Search Here Instead, back online): the hook sends `queue:join`. */
  attempt: number;
  /** The state `cancelling` left (analytics `queue_cancelled.state`). */
  cancelledFrom: QueueState | null;
};

export function initialModel(): QueueModel {
  return {
    state: "initializing",
    join: null,
    since: null,
    widened: null,
    held: null,
    match: null,
    error: null,
    searchedMs: null,
    restarting: false,
    attempt: 0,
    cancelledFrom: null,
  };
}

/** Joinable: the hook (re)sends `queue:join` in these states, after every reconnect. */
export function isSearchState(s: QueueState): boolean {
  return s === "initializing" || s === "searching" || s === "widened";
}

/** `queue:join` per user per window (contracts `QUEUE_JOIN_MIN_INTERVAL_MS`; the unit test asserts they agree). */
export const JOIN_SPACING_MS = 2_000;
/** Rate-limit answers this short are the command's own 1-per-2-s window: the hook retries silently. */
export const JOIN_RATE_RETRY_MAX_MS = 2_000;
/** No live socket for this long while initializing → `error` (connect). */
export const CONNECT_GIVE_UP_MS = 10_000;
/** `queue:leave` gets this long before Cancel navigates anyway. */
export const LEAVE_WAIT_MS = 2_000;
/** `ready` → the game route. */
export const READY_NAVIGATE_MS = 1_000;

export type QueueEvent =
  | { type: "ack_ok"; ack: QueueJoinOk; clientNow: number; sentAt: number }
  | { type: "ack_error"; code: string; retryAfterMs?: number; gameRef?: string; clientNow: number }
  | { type: "ack_timeout" }
  | { type: "connect_failed" }
  | { type: "status"; range: QueueRange; merged: boolean }
  | { type: "held"; until: number; clientNow?: number }
  | { type: "matched"; event: QueueMatchedEvent; clientNow: number }
  | { type: "timeout"; searchedMs: number }
  | { type: "moved" }
  | { type: "restarting" }
  | { type: "creation_failed" }
  | { type: "cancel" }
  | { type: "offline" }
  | { type: "online" }
  | { type: "retry" }
  | { type: "bot_start" }
  | { type: "bot_failed"; detail?: string; retryAt?: number };

const errorOf = (code: string, retryAfterMs: number | undefined, gameRef: string | undefined, clientNow: number): QueueError => {
  switch (code) {
    case "already_in_game":
      return { kind: "in_game", code: "already_in_game", ...(gameRef ? { gameRef } : {}) };
    case "rate_limited":
      return { kind: "rate_limited", code: "rate_limited", retryAt: clientNow + (retryAfterMs ?? 0) };
    case "not_member":
    case "paywall":
      return { kind: "paywall", code: "internal" };
    default:
      return { kind: "default", code: "internal" };
  }
};

export function queueReducer(m: QueueModel, e: QueueEvent): QueueModel {
  switch (e.type) {
    case "ack_ok": {
      if (!isSearchState(m.state)) return m;
      const a = e.ack;
      const serverNow = a.serverNow;
      const join: JoinInfo = {
        poolKey: a.poolKey,
        pool: a.pool,
        preset: a.preset,
        joinedAt: a.joinedAt,
        rating: a.rating,
        range: a.range,
        widenAt: a.widenAt,
        mergeAt: a.mergeAt,
        timeoutAt: a.timeoutAt,
        studySeconds: a.studySeconds,
        preview: a.preview,
        offsetMs: serverNow - e.clientNow,
        ackMs: Math.max(0, e.clientNow - e.sentAt),
      };
      // A resumed search (since honoured) may already be past the widen time: the ack's times say so. The ack's range
      // is the server's range of now (fix-r25: it keeps widening), so it replaces an older step shown before the rejoin
      // unless that one was already wider (an older server's ack never is).
      const wide = m.state === "widened" || serverNow >= e.ack.widenAt;
      const shown = m.widened && widerThan(m.widened.range, e.ack.range) ? m.widened.range : e.ack.range;
      return {
        ...m,
        state: wide ? "widened" : "searching",
        join,
        since: e.ack.joinedAt,
        widened: wide ? { range: shown, merged: m.widened?.merged ?? (e.ack.mergeAt !== null && serverNow >= e.ack.mergeAt) } : null,
        restarting: false,
        error: null,
      };
    }
    case "ack_error":
      if (!isSearchState(m.state)) return m;
      return { ...m, state: "error", error: errorOf(e.code, e.retryAfterMs, e.gameRef, e.clientNow), restarting: false };
    case "ack_timeout":
      if (!isSearchState(m.state)) return m;
      return { ...m, state: "error", error: { kind: "default", code: "timeout" }, restarting: false };
    case "connect_failed":
      if (m.state !== "initializing") return m;
      return { ...m, state: "error", error: { kind: "default", code: "connect" } };
    case "status":
      if (m.state !== "searching" && m.state !== "widened") return m;
      return { ...m, state: "widened", widened: { range: e.range, merged: e.merged } };
    case "held":
      if (m.state !== "searching" && m.state !== "widened") return m;
      return {
        ...m,
        held: {
          until: e.until,
          seconds: e.clientNow !== undefined && m.join ? Math.max(0, Math.ceil((e.until - (e.clientNow + m.join.offsetMs)) / 1_000)) : null,
        },
      };
    case "matched":
      // A match made while this tab was cancelling or briefly offline still has to be played (else a no-show). A tab
      // whose search moved to another tab leaves the match to that tab (it toasts "Match found in another tab").
      if (m.state === "matched" || m.state === "creating" || m.state === "timeout") return m;
      if (m.state === "error" && m.error?.kind === "moved") return m;
      return {
        ...m,
        state: "matched",
        match: { ...e.event, offsetMs: e.event.serverNow - e.clientNow, receivedAt: e.clientNow },
        error: null,
        restarting: false,
      };
    case "timeout":
      if (!isSearchState(m.state)) return m;
      return { ...m, state: "timeout", searchedMs: e.searchedMs, since: null, restarting: false };
    case "moved":
      if (!isSearchState(m.state)) return m;
      return { ...m, state: "error", error: { kind: "moved", code: "moved" }, restarting: false };
    case "restarting":
      if (!isSearchState(m.state)) return m;
      return { ...m, restarting: true };
    case "creation_failed":
      if (!isSearchState(m.state)) return m;
      return { ...m, state: "error", error: { kind: "default", code: "internal" }, since: null, restarting: false };
    case "cancel":
      if (!isSearchState(m.state) && m.state !== "error" && m.state !== "offline" && m.state !== "timeout") return m;
      return { ...m, state: "cancelling", cancelledFrom: m.state };
    case "offline":
      if (!isSearchState(m.state) && !(m.state === "error" && m.error?.kind === "default")) return m;
      return { ...m, state: "offline", restarting: false };
    case "online":
      if (m.state !== "offline") return m;
      // Back online: rejoin with `since`, so the wait (and the widening) carries over.
      return { ...m, state: "initializing", attempt: m.attempt + 1, error: null };
    case "retry":
      if (m.state !== "error" && m.state !== "timeout") return m;
      if (m.error?.kind === "bot_failed") return { ...m, state: "creating", error: null };
      return {
        ...m,
        state: "initializing",
        attempt: m.attempt + 1,
        error: null,
        widened: null,
        held: null,
        // After a timeout Try Again is a new search; after an error the server keeps the old wait if it can.
        since: m.state === "timeout" ? null : m.since,
        searchedMs: null,
      };
    case "bot_start":
      if (m.state !== "timeout" && !(m.state === "error" && m.error?.kind === "bot_failed")) return m;
      return { ...m, state: "creating", error: null };
    case "bot_failed":
      if (m.state !== "creating") return m;
      // fix-r11 item 3: a 429 on the bot's create carries its wait (the card counts it down, as for the queue's own).
      return {
        ...m,
        state: "error",
        error: { kind: "bot_failed", code: e.retryAt !== undefined ? "rate_limited" : "internal", ...(e.detail ? { detail: e.detail } : {}), ...(e.retryAt !== undefined ? { retryAt: e.retryAt } : {}) },
      };
  }
}

/** True when `a` is a wider window than `b` (unlimited is the widest). */
function widerThan(a: QueueRange, b: QueueRange): boolean {
  if ((a.any === true) !== (b.any === true)) return a.any === true;
  return a.plusMinus > b.plusMinus;
}

// ── Derived values ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Elapsed search time on the server's clock (the eyebrow's "Searching · 0:07"). */
export function elapsedMs(join: Pick<JoinInfo, "joinedAt" | "offsetMs">, clientNow: number): number {
  return Math.max(0, clientNow + join.offsetMs - join.joinedAt);
}

/** Time left before the match's `startsAt`, on the server's clock. */
export function matchRemainingMs(match: Pick<MatchInfo, "startsAt" | "offsetMs">, clientNow: number): number {
  return Math.max(0, match.startsAt - (clientNow + match.offsetMs));
}

export function matchStateOf(remainingMs: number): MatchState {
  return remainingMs > 0 ? "countdown" : "ready";
}

/** The countdown's total (the event's `startsAt − serverNow`, 3 s in production). */
export function countdownTotalMs(match: Pick<MatchInfo, "startsAt" | "serverNow">): number {
  return Math.max(1, match.startsAt - match.serverNow);
}

/** The ring's `stroke-dashoffset` (circumference 94.25 for r = 15): 0 when full, the circumference when done. */
export const RING_CIRCUMFERENCE = 94.25;
export function ringOffset(remainingMs: number, totalMs: number): number {
  const left = Math.min(1, Math.max(0, remainingMs / Math.max(1, totalMs)));
  return Math.round(RING_CIRCUMFERENCE * (1 - left) * 100) / 100;
}

/** The pool the card names: the ack's once known, else the preset's. */
export function poolOf(m: QueueModel, tc: TcPreset): TcGroup {
  return m.join?.pool ?? groupOfPreset(tc);
}

// ── Copy (from the boards; plan §4.2 / §4.3, D13) ───────────────────────────────────────────────────────────────────
/** A held wait whose end is not known here (an older server's event): no number. */
const QUEUE_COPY_HELD_UNKNOWN = "The only player waiting is the one you just played. You can be paired with them again soon, or with anyone new who joins.";

export const QUEUE_COPY = {
  cancel: "Cancel Search",
  backToPlay: "Back to Play",
  tryAgain: "Try Again",
  returnToGame: "Return to Game",
  searchHere: "Search Here Instead",
  playBot: "Play Against Bot",
  goToBoard: "Go to the Board",
  connecting: "Connecting",
  joining: (pool: TcGroup) => `Joining the ${poolLabel(pool)} pool…`,
  searching: "Searching",
  finding: "Finding an Opponent",
  studyNote: "Study the position while you wait. You’ll get another 30 s once you’re matched.",
  restarting: "Server update · rejoining in a few seconds",
  /** fix-r5 F14: the wait is the 60 s skip of the opponent just played, not the rating range. fix-r7 (staging run 9):
   * "in about N s" on screen too (the pairing runs on the server's tick, so the second is approximate). */
  heldBanner: (secondsLeft: number | null) =>
    secondsLeft === null
      ? QUEUE_COPY_HELD_UNKNOWN
      : secondsLeft > 0
        ? `The only player waiting is the one you just played. You can be paired with them again in about ${secondsLeft} s, or with anyone new who joins.`
        : "The only player waiting is the one you just played. You can be paired with them again now.",
  /** fix-r6 (staging A8: the status line said "in a few seconds" for a 22 s wait): the seconds when the wait began. */
  heldAnnouncement: (seconds: number | null | undefined) =>
    seconds == null
      ? QUEUE_COPY_HELD_UNKNOWN
      : seconds > 0
        ? `The only player waiting is the one you just played. You can be paired with them again in about ${seconds} s, or with anyone new who joins.`
        : "The only player waiting is the one you just played. You can be paired with them again now.",
  /**
   * fix-r25: the range widens step by step (±200, ±300, ±400, ±500), then to any rating; the banner names the range of
   * now, as the last `queue:status` (or a rejoin's ack) gave it.
   */
  widenedBanner: (range: Pick<QueueRange, "plusMinus" | "any">, merged: boolean, pool: TcGroup) =>
    `${
      range.any === true
        ? "Still looking. You can now be matched with a player of any rating."
        : `Still looking. We widened the range to ±${range.plusMinus} so you get a game sooner.`
    }${merged ? ` Other ${poolLabel(pool)} time controls can match you now.` : ""}`,
  cancellingEyebrow: "Cancelling…",
  cancellingTitle: "Leaving the Queue",
  errorEyebrow: "Error",
  errorTitle: "Couldn’t Join Matchmaking",
  errorBody: "The game server didn’t answer. No game was started.",
  inGameTitle: "You Have a Game in Progress",
  inGameBody: "Finish that game first. You can search again once it ends.",
  rateLimitedBody: (left: string) => `You aborted several games. You can queue again in ${left}.`,
  movedTitle: "Searching in Another Tab",
  movedBody: "You started a search in another tab. Only one tab can search at a time.",
  botFailedTitle: "Couldn’t Start the Bot Game",
  botFailedBody: "Couldn’t start the bot game. No game was started.",
  offlineEyebrow: "Offline",
  offlineTitle: "You’re Offline",
  offlineBody: "Matchmaking needs a connection. We’ll rejoin the queue when you’re back.",
  timeoutEyebrow: (searched: string) => `Searched for ${searched}`,
  timeoutTitle: "No Opponent Found",
  /** fix-r25: by the timeout the search accepted any rating, so the copy no longer says "near your rating". */
  timeoutBody: (pool: TcGroup, tc: TcPreset, merged: boolean) =>
    `Nobody else is queuing for ${poolLabel(pool)}${merged ? "" : ` ${tc}`} right now. Play the same position against the engine, or try again.`,
  creatingEyebrow: "Creating game…",
  creatingTitle: "Setting Up the Engine",
  opponent: "Opponent",
  oppSearching: "Searching",
  oppNobody: "Nobody found",
  matchEyebrow: "Match Found",
  mergedNote: "Matched on your opponent’s time control",
  pairCapNote: `Casual: you’ve played ${PAIR_RATED_CAP} rated games with them today.`,
  studyStartsIn: "Study Phase Starts In",
  gameStartsIn: "Game Starts In",
  opensItself: "Opens the board by itself a second after the countdown.",
  starting: "Starting",
  readyStudy: (s: number) => `${s} s to study. Clocks start once both sides have moved.`,
  readyStart: "White moves first. Clocks start once both sides have moved.",
  announceMatch: (seconds: number, study: boolean) =>
    `Match found. ${study ? "Study phase" : "The game"} starts in ${seconds} second${seconds === 1 ? "" : "s"}.`,
} as const;

/** The Time row: "Blitz 5+3 · rated", or "Blitz · 5+3 or similar" once presets of the group may merge. */
export function timeRow(m: QueueModel, tc: TcPreset): string {
  const pool = poolOf(m, tc);
  if (m.state === "widened" && m.widened?.merged) return `${poolLabel(pool)} · ${tc} or similar`;
  return tcLine(tc);
}

/** What the polite status line announces: the state, never the seconds (§4.2 Interactions). */
export function announcement(m: QueueModel, tc: TcPreset): string {
  const pool = poolOf(m, tc);
  switch (m.state) {
    case "initializing":
      return QUEUE_COPY.joining(pool);
    case "searching":
      // fix-r5 F14: the reason of the wait, once (the banner counts down; the announcement does not repeat each second).
      return m.held ? QUEUE_COPY.heldAnnouncement(m.held.seconds) : QUEUE_COPY.finding;
    case "widened":
      if (m.held) return QUEUE_COPY.heldAnnouncement(m.held.seconds);
      return QUEUE_COPY.widenedBanner(m.widened?.range ?? { plusMinus: 200 }, m.widened?.merged ?? false, pool);
    case "cancelling":
      return QUEUE_COPY.cancellingTitle;
    case "error":
      return errorTitle(m.error);
    case "offline":
      return QUEUE_COPY.offlineTitle;
    case "timeout":
      return QUEUE_COPY.timeoutTitle;
    case "creating":
      return QUEUE_COPY.creatingTitle;
    case "matched":
      return m.match ? QUEUE_COPY.announceMatch(Math.ceil(countdownTotalMs(m.match) / 1000), (m.join?.studySeconds ?? 0) > 0) : "";
  }
}

export function errorTitle(err: QueueError | null): string {
  switch (err?.kind) {
    case "in_game":
      return QUEUE_COPY.inGameTitle;
    case "moved":
      return QUEUE_COPY.movedTitle;
    case "bot_failed":
      return QUEUE_COPY.botFailedTitle;
    default:
      return QUEUE_COPY.errorTitle;
  }
}

// ── The bot fallback (§8.11) ─────────────────────────────────────────────────────────────────────────────────────────
export type FallbackTarget = { bot: FallbackBot } & ({ kind: "create"; body: GameCreateInput } | { kind: "navigate"; href: string });

/**
 * Play Against Bot after a timeout: the same position (the legend position of the day through the P8 seam, else the
 * standard start), the same clock, a random colour (as Online), and the hub ladder step nearest the member's rating.
 */
export function fallbackTarget(input: { params: QueueParams; rating: number; legendSlug: string | null; random?: () => number }): FallbackTarget {
  const random = input.random ?? Math.random;
  const bot = fallbackBot({ rating: input.rating, color: "random", preset: input.params.tc, legendSlug: input.legendSlug, random });
  const tc = presetSeconds(input.params.tc);
  if (bot.start.kind === "legend") {
    const target = legendPlayTarget(bot.start.slug, { color: bot.color, tc, from: "queue", botElo: bot.botElo }, random);
    return target.kind === "navigate" ? { bot, kind: "navigate", href: target.href } : { bot, kind: "create", body: target.body };
  }
  return { bot, kind: "create", body: { mode: "BOT", start: { kind: "initial" }, color: bot.color, tc, botElo: bot.botElo, reason: "new" } };
}

// ── Demo models (/dev/ui/play/queue, /dev/ui/play/match) ────────────────────────────────────────────────────────────
export type DemoInput = {
  state: QueueState;
  variant?: (typeof QUEUE_ERROR_VARIANTS)[number] | null;
  ack: QueueJoinOk;
  status?: { range: QueueRange; merged: boolean };
  matched?: QueueMatchedEvent;
  /** The demo's clock (client = server). */
  now: number;
  /** Searched time of the timeout state. */
  searchedMs?: number;
};

/** A model in `state`, built through the reducer from the contract fixtures (so the demo shows what the hook would). */
export function demoModel(input: DemoInput): QueueModel {
  const { ack, now } = input;
  let m = initialModel();
  if (input.state === "initializing") return m;
  if (input.state === "offline") return queueReducer(queueReducer(m, { type: "ack_ok", ack, clientNow: now, sentAt: now - 40 }), { type: "offline" });
  if (input.state === "error") {
    if (input.variant === "moved") return queueReducer(queueReducer(m, { type: "ack_ok", ack, clientNow: now, sentAt: now - 40 }), { type: "moved" });
    if (input.variant === "in_game") return queueReducer(m, { type: "ack_error", code: "already_in_game", gameRef: input.matched?.gameRef, clientNow: now });
    if (input.variant === "rate_limited") return queueReducer(m, { type: "ack_error", code: "rate_limited", retryAfterMs: 272_000, clientNow: now });
    return queueReducer(m, { type: "ack_timeout" });
  }
  m = queueReducer(m, { type: "ack_ok", ack, clientNow: now, sentAt: now - 40 });
  if (input.state === "searching") return m;
  if (input.state === "widened" || input.state === "timeout" || input.state === "creating") {
    m = queueReducer(m, { type: "status", range: input.status?.range ?? { min: ack.range.min - 100, max: ack.range.max + 100, plusMinus: 200 }, merged: input.status?.merged ?? false });
    if (input.state === "widened") return m;
    m = queueReducer(m, { type: "timeout", searchedMs: input.searchedMs ?? 120_000 });
    if (input.state === "timeout") return m;
    return queueReducer(m, { type: "bot_start" });
  }
  if (input.state === "cancelling") return queueReducer(m, { type: "cancel" });
  if (input.state === "matched" && input.matched) return queueReducer(m, { type: "matched", event: input.matched, clientNow: now });
  return m;
}
