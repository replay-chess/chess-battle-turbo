// Every string of the game screen (P2 plan 4.3, 4.8). game-core's viewState returns codes and params; this module
// turns them into text. Rules (P1 lib/shell/copy.test.ts): Title Case on buttons, sentence case for toasts,
// statuses and descriptions, no emoji, uppercase only through CSS. Typographic apostrophes as in the boards.
// Deliberate differences from the mocks are listed in plan 4.8 (unrated header, resign copy without stakes,
// "Analyse game" instead of the coach CTA, disconnect copy without a paused clock, named insufficient material).
// P9 (phase-09 plan 4.9, 8.8) lights up the stakes in the resign confirm, the result card's rating line, the
// provisional "1184?" and the game-over New Game targets of the v3 Play hub.

import type { BarView, ResultView, StatusCode, SubCode } from "@repo/game-core/client/viewState";
import type { Toast } from "@repo/game-core/client/reducer";
import type { GameStakes, GameState, RatingChange, Side } from "@repo/game-core/machine/types";
import { describeMaterial, selectionHint } from "@repo/game-core/rules/describe";
import { parsePlacement, peekChess, sanLine, splitMoves } from "@repo/game-core/rules/chess";
import type { Square } from "@repo/game-core/rules/chess";
import { GRACE_FLAPPING_MS, GRACE_MS } from "@repo/game-core/constants";
import { PAIR_RATED_CAP } from "@repo/game-core/rating/rules";

export const colorName = (side: Side): string => (side === "w" ? "White" : "Black");
const other = (side: Side): Side => (side === "w" ? "b" : "w");

/** Who is who, from the viewer's seat. Spectators sit as White. */
export interface CopyCtx {
  me: Side;
  spectator: boolean;
  bot: boolean;
  /** Display names by colour. */
  names: { w: string; b: string };
}

export function copyCtx(state: GameState): CopyCtx {
  const spectator = state.you.role !== "player";
  return {
    me: !spectator && state.you.color ? state.you.color : "w",
    spectator,
    bot: state.mode === "BOT",
    names: { w: state.players.w.displayName, b: state.players.b.displayName },
  };
}

const oppName = (c: CopyCtx) => c.names[other(c.me)];

/**
 * fix-r8 (A6): in a legend game the opponent is named by the part the engine plays ("Topalov"), not by the engine's
 * account ("Engine 2200"); the member keeps their own name. A spectator's view and other games are unchanged.
 */
export function withLegendNames(c: CopyCtx, playsAs: { me: string; opp: string } | null): CopyCtx {
  if (!playsAs || c.spectator || !playsAs.opp) return c;
  return { ...c, names: { ...c.names, [other(c.me)]: playsAs.opp } as CopyCtx["names"] };
}

/** fix-r6: the line under "New Challenge with <name>" when CHL-1 failed (sentence case: not a button). */
export const NEW_CHALLENGE_FAILED = "Couldn’t create the challenge. Try again.";

// ── buttons and labels (Title Case) ──

export const BUTTONS = {
  moreBelow: "More Below",
  offerDraw: "Offer Draw",
  offerSent: "Offer Sent",
  hint: "Hint",
  undo: "Undo",
  abort: "Abort Game",
  abortShort: "Abort",
  flip: "Flip Board",
  flipShort: "Flip",
  movesLocked: "Moves Locked",
  more: "More",
  back: "Back",
  result: "Result",
  next: "Next",
  previousMove: "Previous Move",
  nextMove: "Next Move",
  /** The ⋯ button names the items its menu really has (a spectator's has no Resign: D9). */
  moreActions: (items: readonly string[]) => `More: ${items.join(", ")}`,
  resignItem: "Resign…",
  abortItem: "Abort Game",
  sound: (on: boolean) => `Sound · ${on ? "On" : "Off"}`,
  soundItem: "Sound",
  /** The move list's windowed slice past 200 plies (plan 4.6.3). */
  earlierMoves: "Show Earlier Moves",
  keepPlaying: "Keep Playing",
  resign: "Resign",
  decline: "Decline",
  accept: "Accept",
  cancel: "Cancel",
  copy: "Copy",
  copied: "Copied",
  cancelChallenge: "Cancel Challenge",
  ready: "I’m Ready · Start When Both Are",
  backToLive: "Back to Live",
  reloadGame: "Reload Game",
  analyse: "Analyse Game",
  backToPlay: "Back to Play",
  /** fix-r15: the Cancelled card of a friend game the friend never connected to. */
  newLink: "New Link",
  rematch: "Rematch",
  rematchBot: (side: Side) => `Rematch · as ${colorName(side)}`,
  /** fix-r6: after the rematch window (or once the opponent left the game) Rematch becomes a new friend challenge. */
  newChallengeWith: (name: string) => `New Challenge with ${name}`,
  creatingChallenge: "Creating Challenge…",
  restart: "Restart",
  /** A Rematch / Restart create in flight (fix-b, staging m13). */
  starting: "Starting…",
  newGame: "New Game",
  /** A queued game the opponent did not join (P9 plan §4.3): back to the queue with the same clock. */
  findAnotherOpponent: "Find Another Opponent",
  watchAnother: "Watch Another Game",
  backToTournament: "Back to Tournament",
  share: "Share or Download This Game",
  copyLink: "Copy Link",
  linkCopied: "Link Copied",
  downloadPgn: "Download PGN",
  moves: "Moves",
  tryAgain: "Try Again",
  useThisTab: "Use This Tab",
} as const;

// ── header ──

export function headerRight(state: GameState, spectator: boolean): string {
  if (spectator) {
    const tc = state.tc ? state.tc.label : "untimed";
    const cls = state.timeClass === "untimed" ? "" : `${state.timeClass[0]!.toUpperCase()}${state.timeClass.slice(1)} `;
    return `Watching · ${cls}${tc}`.trim();
  }
  // fix-r27: a game aborted before its first move changed no rating, and its result line says "· not rated". The
  // header agreed with the pairing ("· rated") and contradicted it. Display only: the stored game is untouched.
  if (abortedUnplayed(state)) return state.header.right.replace(/ · rated$/, " · not rated");
  return state.header.right;
}

/** An ended game that was aborted with no move played. */
export function abortedUnplayed(state: Pick<GameState, "phase" | "result" | "startPly">): boolean {
  return state.phase === "ended" && state.result?.method === "aborted" && state.result.ply <= state.startPly;
}

// ── player bars ──

export function subText(bar: BarView, c: CopyCtx): string {
  const material = bar.material > 0 ? `+${bar.material} material` : "";
  switch (bar.state) {
    case "skel":
      return "";
    case "thinking":
      return "Thinking";
    case "waiting":
      return bar.sub === "joined_not_connected" ? SUB_TEXT.joined_not_connected(c, bar.side) : "Not joined yet";
    case "disconnected":
      return "Disconnected";
    case "reconnecting":
      return "Reconnecting…";
    case "ready":
      return "Ready";
    default:
      break;
  }
  const sub = bar.sub ? SUB_TEXT[bar.sub](c, bar.side) : "";
  if (sub && material && (bar.sub === "your_move" || bar.sub === null)) return `${sub} · ${material}`;
  return sub || material;
}

const SUB_TEXT: Record<SubCode, (c: CopyCtx, side: Side) => string> = {
  your_move: () => "Your move",
  your_move_clock_not_started: () => "Your move · clock not started",
  clock_not_started: () => "Clock not started",
  clock_starts_after_your_move: () => "Clock starts after your move",
  study_locked: () => "Study · moves locked",
  study: () => "Study",
  rematch_study_locked: (_c, side) => `${colorName(side)} · moves locked`,
  rematch_study: (_c, side) => `${colorName(side)} · study`,
  premove_queued: () => "Premove queued",
  check: () => "Check",
  promote: () => "Promote",
  low_time: () => "Low time",
  not_joined: () => "Not joined yet",
  joined_not_connected: () => "Joined · not connected yet",
  disconnected: () => "Disconnected",
  ready: () => "Ready",
  thinking: () => "Thinking",
};

// ── status line ──

const PIECE_NAMES = { k: "King", q: "Queen", r: "Rook", b: "Bishop", n: "Knight", p: "Pawn" } as const;

export function statusText(
  status: { code: StatusCode; params?: Record<string, string | number> },
  c: CopyCtx,
  state: GameState,
): string {
  const p = status.params ?? {};
  switch (status.code) {
    case "selection_hint": {
      const sq = String(p.square) as Square;
      const chess = peekChess(state.fen, []);
      const hint = selectionHint(chess, sq);
      if (hint) return hint;
      const piece = chess.get(sq);
      return piece ? `${PIECE_NAMES[piece.type]} selected` : "";
    }
    case "first_move_note":
      return "Clocks start once both sides have made a first move.";
    case "rematch_your_note":
      return `Your first move as ${colorName(c.me)} starts both clocks.`;
    case "check":
      return "Check · block, capture or move the king";
    case "choose_piece":
      return "Choose a piece · Esc puts the pawn back";
    case "promotion_cancelled":
      return `Promotion cancelled · the pawn is back on ${String(p.square)}`;
    case "hint":
      // game-core's hintView text already reads "Hint n of 2: …".
      return /^Hint \d of 2:/.test(String(p.text)) ? String(p.text) : `Hint ${String(p.level)} of 2: ${String(p.text)}`;
  }
}

/** Status lines drawn in red (check, illegal), as in the template (`statusC`). */
export const STATUS_ALERT: ReadonlySet<StatusCode> = new Set<StatusCode>(["check"]);

// ── toasts (sentence case) ──

function movesWord(n: number): string {
  return n === 1 ? "1 move" : `${n} moves`;
}

/** Own moves until the draw cooldown ends (plies → the player's moves). */
export function movesUntil(canOfferAtPly: number, absPly: number): number {
  return Math.max(1, Math.ceil((canOfferAtPly - absPly) / 2));
}

/**
 * "Rxd7" for a premove (the move is not legal yet, so this is the piece letter, an x for a capture and the square).
 * A king going two files is castling: "O-O" / "O-O-O", as the move list writes it (it read "Kg1": dev recheck
 * 2026-11-12).
 */
export function premoveLabel(fen: string, uci: string): string {
  const board = parsePlacement(fen);
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const piece = board.get(from);
  const capture = board.has(to);
  if (!piece) return to;
  if (piece.type === "k" && from[1] === to[1] && Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) === 2)
    return to[0]! > from[0]! ? "O-O" : "O-O-O";
  if (piece.type === "p") return capture ? `${from[0]}x${to}` : to;
  return `${piece.type.toUpperCase()}${capture ? "x" : ""}${to}`;
}

/**
 * `offsetMs` = serverNow − Date.now() (toasts are stamped with the client clock). `opts.touch`: a coarse pointer
 * (fix-r5 F12, staging 2026-12-16: phones read "Right-click or Esc to cancel"); a tap on the premoved piece cancels
 * it (components/board/logic.ts decideClick → cancel-premove).
 */
export function toastText(t: Toast, c: CopyCtx, state: GameState, absPly: number, offsetMs = 0, opts: { touch?: boolean } = {}): string {
  const p = t.params ?? {};
  switch (t.code) {
    case "illegal":
      return typeof p.text === "string" && p.text ? p.text : "That move isn’t legal. The piece went back.";
    case "rejected":
      return "Move not accepted. The board is back in sync with the server.";
    case "premove_set":
      return `Premove set: ${premoveLabel(state.fen, String(p.uci ?? ""))}. ${opts.touch ? "Tap the piece again to cancel." : "Right-click or Esc to cancel."}`;
    case "premove_cancelled":
      return "Premove cancelled.";
    case "draw_declined_self":
      return "You declined the draw.";
    case "draw_declined":
      return `${oppName(c)} declined the draw. You can offer again in ${movesWord(movesUntil(Number(p.canOfferAtPly ?? 0), absPly))}.`;
    case "draw_cooldown":
      return `You can offer again in ${movesWord(movesUntil(Number(p.canOfferAtPly ?? 0), absPly))}.`;
    case "rematch_declined":
      return `${oppName(c)} declined the rematch.`;
    case "rematch_expired":
      // fix-r6: an offer the server refused (late, or the opponent already gone) says so; it was never sent.
      if (p.reason === "closed") return `The rematch window has closed. Start a new challenge with ${oppName(c)} instead.`;
      if (p.reason === "unavailable") return `${oppName(c)} has left the game, so a rematch can’t be offered. Start a new challenge instead.`;
      return p.reason === "left" ? `Rematch offer expired: ${oppName(c)} left.` : "Rematch offer expired.";
    case "rematch_accepted":
      return `${oppName(c)} accepted. Colours swapped: you play ${colorName(c.me)}.`;
    case "rematch_paywall":
      return `${oppName(c)} can’t play a rematch right now.`;
    case "opp_disconnected": {
      const secs = graceSecondsOf(typeof p.graceEndsAt === "number" ? p.graceEndsAt : null, t.at + offsetMs);
      return `${oppName(c)} disconnected. They have ${secs} seconds to reconnect.`;
    }
    case "opp_reconnected":
      return `${oppName(c)} reconnected.`;
    case "reconnected":
      return p.san ? `Back online. ${String(p.san)} was sent.` : "Back online.";
    case "outbox_full":
      return "One move is already queued.";
    case "server_error":
      return "Something went wrong on the game server.";
    case "rate_limited":
      return "Slow down a little.";
    case "draining":
      return "The server is restarting. Try again in a minute.";
    case "took_back":
      return typeof p.text === "string" && p.text ? p.text : "Took back your last move.";
    case "engine_declined_draw":
      // fix-r3 (staging 2026-12-04 minor 9): the same shape as a member's decline, with the cooldown.
      return p.canOfferAtPly !== undefined
        ? `The engine declined the draw. You can offer again in ${movesWord(movesUntil(Number(p.canOfferAtPly), absPly))}.`
        : "The engine declined the draw.";
    case "engine_draw_offered":
      return "Draw offered. The engine is thinking it over.";
    case "pair_cap":
      // fix-r3 follow-up: the queue's match-found note, inside the game (features/play/challenge PAIR_CAP_NOTE).
      return `Casual: you’ve played ${PAIR_RATED_CAP} rated games with them today.`;
    case "hint":
      return typeof p.text === "string" ? p.text : "";
    case "already_ended":
      return "This game has already ended.";
    case "study_reconnect":
      return "Reconnecting… the study timer keeps running.";
  }
}

/** Grace seconds the toast names: 30, or 10 for a player who dropped three times in two minutes (plan 8.6). */
export function graceSecondsOf(graceEndsAt: number | null | undefined, serverNow: number): number {
  if (!graceEndsAt) return GRACE_MS / 1000;
  const left = graceEndsAt - serverNow;
  return left <= GRACE_FLAPPING_MS + 1_000 ? GRACE_FLAPPING_MS / 1000 : GRACE_MS / 1000;
}

// ── zones ──

export const ZONE = {
  loading: "Loading game",
  waitingLabel: "Waiting for opponent",
  /**
   * fix-r13 item 3 / fix-r14 item 2b: the friend joined through the link but has not connected (the challenge can't be
   * cancelled now). `cancelAt` is the server's automatic cancel time as the viewer's clock shows it ("14:52"); null
   * until the page has the friend's seat.
   */
  friendJoinedLabel: (name: string | null) => `Waiting for ${name ?? "your friend"} to connect`,
  friendJoined: (name: string | null, cancelAt: string | null) =>
    `${name ?? "Your friend"} has joined. The game starts when they connect. ${
      cancelAt ? `If they haven't connected by ${cancelAt}, it is cancelled automatically.` : "If they never do, it is cancelled automatically 30 minutes after they joined."
    }`,
  cancelFailed: "Couldn't cancel the challenge. Try again.",
  waitingBody: (study: boolean) =>
    study
      ? "Send this link. The game starts with a 30 s study phase when they join."
      : "Send this link. The game starts when they join.",
  challengeLink: "Challenge link",
  studyLabel: "Study the position",
  rematchStudyLabel: (c: CopyCtx) => `Rematch · study as ${colorName(c.me)}`,
  studyBody:
    "Moves are locked. Draw arrows with right-drag to plan. Then each side gets 30 s for a first move; clocks start once both have moved.",
  /** fix-r5 F12: a touch screen cannot right-drag arrows. */
  studyBodyTouch: "Moves are locked while you plan. Then each side gets 30 s for a first move; clocks start once both have moved.",
  /** The legend study card's plan line (fine pointer / touch). */
  legendStudyPlan: (touch: boolean) =>
    touch ? "Moves are locked: plan your first move." : "Moves are locked: draw arrows with right-drag to plan your first move.",
  waitingForOpp: (c: CopyCtx) => `Waiting for ${oppName(c)}…`,
  firstMoveMine: "Make your first move",
  firstMoveTheirs: (c: CopyCtx) => `${oppName(c)}’s first move`,
  abortNote: "No move by then and the game is aborted, unrated.",
  reconnecting: "Reconnecting…",
  reconnectWithin: (t: string) => `Reconnect within ${t}`,
  reconnectBody: (san: string | null, myClock: boolean) => {
    const clock = myClock ? "Your clock is running." : "";
    const queued = san ? `${san} is queued and will be sent when you’re back.` : "";
    return [clock, queued].filter(Boolean).join(" ");
  },
  restartLabel: "Server update",
  restartBody: "Back in a few seconds · clocks are paused",
  discLabel: "Opponent disconnected",
  discLine: (c: CopyCtx, t: string) => `${oppName(c)} has ${t} to return`,
  discBody: (oppToMove: boolean) =>
    oppToMove
      ? "If they don’t come back in time, you win. Their clock keeps running."
      : "Your clock is running. If they don’t come back, you win.",
  errorLabel: "Server error",
  errorTitle: "Lost sync with the game server",
  errorBody: "Your last move is safe. Reload to fetch the current position.",
  endedTitle: "This game has already ended",
  watching: (n: number) => `${n} watching`,
  spectBody: "Moves only · sound quiet",
  viewing: (label: string) => `Viewing ${label} · clock running`,
  engineError: "The engine couldn’t start on this device. This browser may block WebAssembly.",
  /** The engine files are still downloading (a slow network, a cold cache): not a failure. */
  engineLoading: (percent: number | null) => (percent === null ? "Loading the engine…" : `Loading the engine… ${percent}%`),
  otherTab: "This game is open in another tab",
  lockedAttempt: "Moves are locked during the study phase",
} as const;

// ── offer bars ──

export const BARS = {
  drawOffer: (c: CopyCtx) => ({ who: oppName(c), rest: " offers a draw" }),
  rematchIn: (c: CopyCtx) => ({ who: oppName(c), rest: ` wants a rematch · you’d play ${colorName(other(c.me))}` }),
  rematchOut: (c: CopyCtx) => `Rematch offered · colours swap, you’ll play ${colorName(other(c.me))}`,
};

// ── resign ──

/**
 * The resign confirm's body. `stakes` is `GameState.stakes` (P9): absent on games from before P9 (today's copy),
 * null on a casual P9 game, the viewer's rating changes on a rated one. The loss is the exact delta the finish
 * applies (plan 8.8: the socket computes both with the same function), shown as a positive number of points.
 */
export function resignBody(c: CopyCtx, stakes?: GameStakes | null): string {
  if (c.bot) return "Resign this game? The engine wins.";
  if (stakes === undefined) return `Resign this game? ${oppName(c)} wins.`;
  if (stakes === null) return `Resign this game? This game isn’t rated. ${REVIEW_STILL}`;
  const points = Math.abs(stakes.loss);
  if (points === 0) return `Resign this game? ${oppName(c)} wins and your rating stays the same. ${REVIEW_STILL}`;
  return `Resign this game? ${oppName(c)} wins and you lose about ${points} rating ${points === 1 ? "point" : "points"}. ${REVIEW_STILL}`;
}
const REVIEW_STILL = "The coach will still review it.";
export const RESIGN_TITLE = "Resign this game?";

/** fix-r7 (staging run 9: the button swapped with no word of why): the one line under "New Challenge with <name>". */
export const REMATCH_CLOSED = {
  window: "The rematch window has closed",
  left: (name: string) => `${name} has left the game`,
} as const;

// ── result card ──

export const KIND_LABEL: Record<ResultView["kind"], string> = {
  win: "Victory",
  loss: "Defeat",
  draw: "Draw",
  neutral: "Result",
};

export interface ResultCopy {
  kindLabel: string;
  title: string;
  method: string;
}

/** The side whose clock ran out at the end (timeout methods). */
function flaggedSide(state: GameState): Side {
  const { w, b } = state.clocks;
  if (w <= 0 && b > 0) return "w";
  if (b <= 0 && w > 0) return "b";
  return state.turn;
}

function lastSan(state: GameState): string {
  const moves = splitMoves(state.moves);
  if (!moves.length) return "";
  const sans = sanLine(state.startFen, moves);
  const n = state.startPly + moves.length; // absolute ply of the last move
  const no = Math.floor((n - 1) / 2) + 1;
  return `${no}${n % 2 === 1 ? "." : "…"}${sans[sans.length - 1] ?? ""}`;
}

export function resultCopy(r: ResultView, c: CopyCtx, state: GameState): ResultCopy {
  const move = r.beforeFirstMove ? "before the first move" : `move ${r.moveNo}`;
  const opp = oppName(c);
  if (r.spectator) {
    const vs = `${c.names.w} vs ${c.names.b}`;
    const last = lastSan(state);
    const method = last ? `${vs} · ${last}` : vs;
    return { kindLabel: "Spectating · result", title: spectatorTitle(r, c), method };
  }
  const kindLabel = KIND_LABEL[r.kind];
  const won = r.kind === "win";
  switch (r.method) {
    case "checkmate":
      return { kindLabel, title: won ? "You won by checkmate" : `${opp} won by checkmate`, method: `Checkmate · ${move}` };
    case "resignation":
      return { kindLabel, title: won ? `${opp} resigned` : "You resigned", method: `Resignation · ${move}` };
    case "timeout":
      return won
        ? { kindLabel, title: "You won on time", method: `${opp} ran out of time · ${move}` }
        : { kindLabel, title: "You lost on time", method: `Your clock ran out · ${move}` };
    case "timeout_vs_insufficient":
      return {
        kindLabel,
        title: "Draw · timeout vs insufficient material",
        method: flaggedSide(state) === c.me ? `Your clock ran out · ${move}` : `${opp} ran out of time · ${move}`,
      };
    case "stalemate":
      return { kindLabel, title: "Draw by stalemate", method: `Stalemate · ${move}` };
    case "threefold":
      return { kindLabel, title: "Draw by repetition", method: `Threefold repetition · ${move}` };
    case "fifty_move":
      return { kindLabel, title: "Draw by 50-move rule", method: `50 moves without a capture or pawn move · ${move}` };
    case "insufficient_material":
      return { kindLabel, title: "Draw · insufficient material", method: `${describeMaterial(state.fen)} · ${move}` };
    case "agreement":
      return { kindLabel, title: "Draw agreed", method: `Draw by agreement · ${move}` };
    case "abandoned":
      return won
        ? { kindLabel, title: `You won · ${opp} left the game`, method: "Opponent did not reconnect within 30 s" }
        : { kindLabel, title: "You left the game", method: "You did not reconnect within 30 s" };
    case "aborted": {
      // fix-r15 (staging 179a75a8: a friend game cancelled because the friend never connected read "Game aborted · No
      // first move within 30 s · not rated"): the stale rule's cancel says what happened, from each side.
      if (r.abortedBy === "stale") return staleCancelCopy(c, state);
      const why =
        r.abortedBy === "you"
          ? "You aborted the game"
          : r.abortedBy === "opponent"
            ? `Aborted by ${opp}`
            : r.abortedBy === "no_show"
              ? "Opponent didn't join"
              : "No first move within 30 s";
      return { kindLabel, title: "Game aborted", method: `${why} · not rated` };
    }
  }
}

/** True for a friend game cancelled by the stale rule: the designed Cancelled card (New Link, Back to Play). */
export function isStaleFriendCancel(r: Pick<ResultView, "method" | "abortedBy" | "spectator">, state: Pick<GameState, "mode">): boolean {
  return r.method === "aborted" && r.abortedBy === "stale" && state.mode === "FRIEND" && !r.spectator;
}

/** The stale rule's cancel, from the viewer's side (the friend is the side that joined through the link). */
export function staleCancelCopy(c: CopyCtx, state: GameState): ResultCopy {
  const opp = oppName(c);
  if (state.mode !== "FRIEND") return { kindLabel: "Cancelled", title: "Game cancelled", method: "The game never started · not rated" };
  const friend = state.friendSide;
  const method =
    friend === undefined
      ? "Your friend joined but never connected, so it was cancelled after 30 minutes · not rated"
      : friend === c.me
        ? "You joined but never connected, so it was cancelled after 30 minutes · not rated"
        : `${opp} joined but never connected, so it was cancelled after 30 minutes · not rated`;
  return { kindLabel: "Cancelled", title: "Challenge cancelled", method };
}

function spectatorTitle(r: ResultView, c: CopyCtx): string {
  const w = r.winner ? colorName(r.winner) : null;
  switch (r.method) {
    case "checkmate":
      return `${w} wins by checkmate`;
    case "resignation":
      return `${w} wins by resignation`;
    case "timeout":
      return `${w} wins on time`;
    case "abandoned":
      return `${w} wins · ${r.winner ? c.names[other(r.winner)] : ""} left`;
    case "aborted":
      return "Game aborted";
    case "timeout_vs_insufficient":
      return "Draw · timeout vs insufficient material";
    case "stalemate":
      return "Draw by stalemate";
    case "threefold":
      return "Draw by repetition";
    case "fifty_move":
      return "Draw by 50-move rule";
    case "insufficient_material":
      return "Draw · insufficient material";
    case "agreement":
      return "Draw agreed";
  }
}

/** The `already_ended` zone line: "knightowl_88 won by checkmate on move 17." */
export function alreadyEndedLine(r: ResultView | null, c: CopyCtx): string {
  if (!r) return "";
  const on = r.beforeFirstMove ? "before the first move" : `on move ${r.moveNo}`;
  if (r.method === "aborted") return "The game was aborted before both sides moved.";
  if (!r.winner) {
    const how: Record<string, string> = {
      stalemate: "stalemate",
      threefold: "repetition",
      fifty_move: "the 50-move rule",
      insufficient_material: "insufficient material",
      agreement: "agreement",
      timeout_vs_insufficient: "timeout vs insufficient material",
    };
    return `Drawn by ${how[r.method] ?? "agreement"} ${on}.`;
  }
  const name = c.names[r.winner];
  const how: Record<string, string> = {
    checkmate: "by checkmate",
    resignation: "by resignation",
    timeout: "on time",
    abandoned: "after the opponent left",
  };
  return `${name} won ${how[r.method] ?? ""} ${on}.`.replace(/\s+/g, " ");
}

// ── chips (V3SessionExpired in-game variants, V3Maintenance in_game) ──

export const CHIPS = {
  restarting: (t: string) => `Server restarting in ${t} · Games in progress will resume. Keep playing.`,
  /** The restart time has come (or the drain was not announced in advance): no countdown. */
  restartingNow: "Server restarting · Games in progress will resume.",
  authRefreshing: (t: string) => `Auth… refreshing sign-in · retry in ${t}`,
  authOk: "Signed in · game continues",
  upgrade: "Update ready · installs after this game",
} as const;

// ── board ──

export function boardLabel(c: CopyCtx): string {
  return c.spectator ? "Board. You are watching." : `Board. You are ${colorName(c.me)}.`;
}

/** "11.Bxb5+" for a viewed absolute ply. */
export function plyLabel(state: GameState, absPly: number, sans: readonly string[]): string {
  const idx = absPly - state.startPly - 1;
  const san = sans[idx];
  if (!san) return "start";
  const no = Math.floor((absPly - 1) / 2) + 1;
  return `${no}${absPly % 2 === 1 ? "." : "…"}${san}`;
}

// ── ratings (P9, plan 8.8) ──

const POOL_LABEL: Record<RatingChange["pool"], string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };

/** "1184", or "1184?" while the rating is provisional (fewer than 5 rated games in the pool). */
export function ratingValue(rating: number, provisional = false): string {
  return `${Math.round(rating)}${provisional ? "?" : ""}`;
}

/** "(+8)", "(−8)" with U+2212, "(0)". */
export function ratingDeltaText(delta: number): string {
  if (delta > 0) return `(+${delta})`;
  if (delta < 0) return `(−${Math.abs(delta)})`;
  return "(0)";
}

/**
 * The result card's rating line: "Blitz 1184 → 1192 (+8)". `provisional` is the state after the game, so a
 * provisional result reads "Blitz 1500 → 1662? (+162)".
 */
export function ratingChangeLine(r: RatingChange): string {
  return `${POOL_LABEL[r.pool]} ${r.before} → ${ratingValue(r.after, r.provisional)} ${ratingDeltaText(r.delta)}`;
}

/** The time controls the v3 Play hub accepts in `tc` (phase-09 plan 4.1). */
const HUB_TIME_CONTROLS: ReadonlySet<string> = new Set(["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"]);

/** "5+3" for a hub time control, else null (untimed, or a control the hub does not offer). */
export function hubTimeControl(tc: GameState["tc"]): string | null {
  if (!tc) return null;
  const label = `${tc.initialMs / 60_000}+${tc.incrementMs / 1_000}`;
  return HUB_TIME_CONTROLS.has(label) ? label : null;
}

/**
 * The game-over New Game target. With `play-hub-v3` off: today's `/play?again=<ref>`. On (plan 4.9): an online game
 * goes straight back to the queue with the same time control and start (`/play/online?tc=5%2B3&pos=start`), a friend
 * game to the hub's Friend tab, a bot game to the Bot tab (the Legend tab when it was a legend position).
 */
export function newGameHref(state: Pick<GameState, "ref" | "mode" | "tc" | "position">, playHubV3: boolean): string {
  if (!playHubV3) return `/play?again=${state.ref}`;
  if (state.mode === "ONLINE") {
    const tc = hubTimeControl(state.tc);
    const pos = state.position ? "legend" : "start";
    // The queue's own URL shape (queueHref: tc, pos); a control the queue does not offer → the hub's Online tab.
    if (!tc) return `/play?${new URLSearchParams({ tab: "online", pos, src: "game_over" }).toString()}`;
    return `/play/online?${new URLSearchParams({ tc, pos }).toString()}`;
  }
  // `src=game_over` tells the hub's play_hub_viewed.source where the member came from (the hub strips it from the URL).
  if (state.mode === "FRIEND") return "/play?tab=friend&src=game_over";
  if (state.mode === "BOT") return state.position?.legendSide ? "/play?tab=legend&src=game_over" : "/play?tab=bot&src=game_over";
  return "/play?src=game_over";
}
