// Every user-visible string of the tournament screens (phase-12 plan §4.0 "Copy rules", §4.1–4.5, §4.8, §5.3–5.4, §5.8).
// Button labels are Title Case (P1 copy rules, SPEC §3.11; lib/shell/copy.test.ts checks `TOURNAMENT_BUTTONS`), no
// exclamation marks, and the boards' placeholder domain never appears (acct Q32; copy.test.ts scans for it): links are built
// from `NEXT_PUBLIC_SITE_URL` (playchess.tech in production). Pure data and pure formatters: no React, no zod, no I/O,
// so server components, client components and node:test import it alike.
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";

const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);

/** Every button and link label (Title Case). */
export const TOURNAMENT_BUTTONS = {
  findMatch: "Find Match",
  cancelSearch: "Cancel",
  enterArena: "Enter Arena",
  backToArena: "Back to Arena",
  goToGame: "Go to Game",
  returnToGame: "Return to Game",
  joinTournament: "Join Tournament",
  joinArena: "Join the Arena",
  join: "Join",
  openLobby: "Open Lobby",
  seeResults: "See Results",
  seePastResults: "See Past Results",
  startNow: "Start Now",
  leave: "Leave",
  leaveArena: "Leave Arena",
  watch: "Watch",
  watchTopBoard: "Watch the Top Board",
  watchThisGame: "Watch This Game",
  copy: "Copy",
  copied: "Copied",
  tryAgain: "Try Again",
  reload: "Reload",
  reviewMyGames: "Review My Games",
  nextTournament: "Next Tournament",
  findNextTournament: "Find the Next Tournament",
  browseTournaments: "Browse Tournaments",
  findAnother: "Find Another",
  goToLobby: "Go to the Lobby",
  goToArena: "Go to the Arena",
  allTournaments: "All Tournaments",
  haveInvite: "Have an Invite Link?",
  joinWithInvite: "Join With an Invite Link",
  openInvite: "Open Invite",
  signInToJoin: "Sign In to Join",
  renewToJoin: `Renew to Join · ${MONTHLY} a Month`,
  renewAndJoin: `Renew and Join · ${MONTHLY} a Month`,
  trialAndJoin: `Start ${TRIAL_DAYS}-Day Free Trial and Join`,
  joining: "Joining…",
  standings: "Standings",
  topBoard: "Top Board",
  yourGames: "Your Games",
  back: "Back",
  showMore: "Show More",
} as const;
export type TournamentButton = keyof typeof TOURNAMENT_BUTTONS;

/** Headings, eyebrows and section labels (the boards' `.lbl` text is upper-cased by CSS, written here as read). */
export const TOURNAMENT_HEADINGS = {
  play: "Play",
  tournaments: "Tournaments",
  listLabel: "Tournaments",
  tabsLabel: "Tournament status",
  selected: "Selected tournament",
  invite: "Tournament invite",
  joinTitle: "Join the tournament",
  notFoundTitle: "Tournament not found",
  lobby: "Tournament lobby",
  startsIn: "Starts in",
  format: "Format",
  clock: "Clock",
  scoring: "Scoring",
  inviteLink: "Invite link",
  round1: "Round 1 position",
  players: "Players",
  podium: "Podium",
  yourResult: "Your result",
  yourGames: "Your games",
  pairing: "Pairing",
  pairingDetails: "Pairing details",
  nextPairing: "Your next pairing",
  yourGame: "Your game",
  spectating: "Spectating",
  endsIn: "Ends in",
  endsInLast: "Ends in · last games",
  view: "View",
  resultsView: "Results view",
  live: "LIVE",
  final: "FINAL",
  you: "(you)",
  pickTournament: "Pick a tournament to see its position and rules.",
  invitePaste: "Join with an invite link",
  invitePasteField: "Paste the link or code",
  invitePasteHint: "A full link, a /t/…/join link, or the 8-character code.",
  invitePasteError: "That isn't an invite link or code. Codes are 8 letters and digits.",
} as const;

/** The list tabs (TOU-1 `tab`). */
export const TAB_LABEL = { live: "Live", upcoming: "Upcoming", finished: "Finished" } as const;

/** Pill text and tone per displayed phase (§4.1 "Row content"). */
export const PHASE_PILL = {
  upcoming: { text: "UPCOMING", tone: "neutral" },
  lobby: { text: "LOBBY", tone: "warn" },
  live: { text: "LIVE", tone: "good" },
  finishing: { text: "LIVE", tone: "good" },
  finished: { text: "FINISHED", tone: "neutral" },
  cancelled: { text: "CANCELLED", tone: "bad" },
} as const;

/** Empty tabs (§4.1 `empty`; the board's alert sentence and button are not built: D12-19). */
export const EMPTY_TAB = {
  live: "No tournaments right now",
  upcoming: "Nothing scheduled yet",
  finished: "No finished tournaments",
} as const;
export const EMPTY_TAB_BODY = "New arenas open most evenings.";

/** Status lines, banners, toasts and live-region text. */
export const TOURNAMENT_COPY = {
  listError: "Failed to fetch tournaments. Check your connection and try again.",
  freeGate: "Your membership has ended. Your free trial has been used, so renew to join; watching and results stay open.",
  rules: [
    "Win 2 points, draw 1. Two wins in a row double the next.",
    "Pairing is automatic; leave any time between games.",
    "Every game gets a coach review.",
  ],
  youreIn: "YOU’RE IN",
  // join (§4.2)
  invitedBy: (name: string) => `You’re invited by ${name}`,
  startingSoon: "Starting soon. Join now and you go straight to the lobby.",
  joined: "You’re in. We will notify you five minutes before the start.",
  closed: (minutesAgo: number) =>
    minutesAgo <= 0 ? "Registration Closed. The arena has started." : `Registration Closed. The arena started ${minutesAgo} ${minutesAgo === 1 ? "minute" : "minutes"} ago.`,
  closedLate: "Registration Closed. Late entries are over.",
  full: (cap: number) => `Tournament Full. All ${cap} places are taken.`,
  paywalled: "Your membership has ended. Your free trial has been used, so renew and you come back to this invite after checkout.",
  joinError: "Couldn’t join. Your place is not reserved yet; try again.",
  joinPaused: "Joining is paused for maintenance.",
  notFoundTitle: "This invite doesn’t lead anywhere",
  notFoundBody: (inviter: string | null) =>
    inviter
      ? `The tournament may have been cancelled, or the link was cut short. Ask ${inviter} for a fresh one.`
      : "The tournament may have been cancelled, or the link was cut short. Ask the person who sent it for a fresh one.",
  started: "Started",
  startingSoonLive: "Starting soon",
  // lobby (§4.3)
  notJoinedFooter: "You haven’t joined yet",
  hosting: "You are hosting. Start now to begin early, or let the clock run.",
  startedLobby: "Started · round 1 is pairing now",
  delayed: (time: string) => `Not enough players yet. We moved the start to ${time}.`,
  joinedToast: (name: string) => `You’re in the ${name}`,
  joinedLive: (name: string) => `${name} joined`,
  studyLine: "You get 30 seconds to study before the first move.",
  startsOn: (label: string) => `Starts ${label}`,
  scoringLine: (win: number, draw: number) => `Win ${win} · draw ${draw}`,
  leftToast: "You left the tournament",
  startingToast: "Starting the arena…",
  copiedToast: "Invite link copied",
  cancelledToast: "This tournament was cancelled: not enough players joined.",
  cancelledAdminToast: "This tournament was cancelled.",
  /** fix-r16 item 4: the list's notice after a cancelled tournament's URL sent the viewer here. */
  cancelledNotice: "This tournament was cancelled. Pick another one below.",
  notHostToast: "Only the host can start this tournament.",
  notEnoughToast: "At least 2 players must join before you start.",
  alreadyStartedToast: "The arena has started. You can stop searching, but your score stays.",
  joinFailedToast: "Failed to join the tournament",
  justJoined: "JUST JOINED",
  tagHost: "HOST",
  tagYou: "YOU",
  // live arena (§4.4)
  searching: (rating: number | null, elapsed: string) =>
    rating ? `Finding an opponent near ${rating} · ${elapsed}` : `Finding an opponent · ${elapsed}`,
  searchingSlow: "Few players are searching. Keep waiting or come back later.",
  reconnectingSearch: "Reconnecting… your search resumes",
  matchedVs: (name: string) => `vs ${name}`,
  matchedLine: (color: "w" | "b", countdown: string) => `You play ${color === "w" ? "White" : "Black"} · study starts in ${countdown}`,
  matchedToast: "Your tournament game is ready",
  inGameTitle: (name: string) => `You’re playing ${name}`,
  inGameLine: (move: number | null, clock: string | null) =>
    [move ? `Move ${move}` : null, clock ? `your clock ${clock}` : null, "it keeps running"].filter(Boolean).join(" · "),
  maintenance: "Arena pairing is paused for maintenance. Games in progress continue.",
  // Find Match refusals without a screen of their own (verify-2 plan-completeness N3): each says what happened.
  findRateLimited: "You searched a moment ago. Try again in a few seconds.",
  findNotConnected: "Reconnecting to the arena. Try Find Match again in a moment.",
  findInGame: "You have a game in progress. Finish it first.",
  findFailed: "Couldn’t start the search. Try again.",
  endingSoon: "Under 2 minutes left. Games that start now still count; the arena closes when they finish.",
  arenaClosed: "Arena closed. Games in progress still count.",
  watchingLate: (until: string) => `You’re watching. Late entries are open until ${until}.`,
  watchingClosed: "You’re watching. Registration is closed.",
  reconnecting: "Reconnecting to the arena",
  needsConnection: "Needs a connection",
  signInToFollow: "Sign in to follow the arena live",
  noTopGame: "No games in play right now. The top board shows the highest-ranked game.",
  standingsRefreshFailed: "Couldn’t refresh standings",
  arenaFinished: "The arena has finished. See the results.",
  fireTitle: "Two wins in a row: the next win counts double",
  fireBadge: "2×",
  streakOnFire: (name: string) => `${name} is on a streak: a win here counts double.`,
  // search ended (§5.4)
  searchEnded: {
    ended: (score: number | null) => (score === null ? "The arena has closed." : `The arena has closed. Your final score: ${score}.`),
    moved: "You started a quick-match search, so this search stopped.",
    removed: "You can’t search in this arena right now.",
  },
  // results (§4.8)
  noGames: "You joined but didn’t play a game, so there is nothing to review.",
  pendingCoach: "Coach notes arrive when your reviews finish.",
  tieBreak: "Ties are broken by fewer games played, then by who joined first.",
} as const;

/** The idle pairing card's streak line (§4.4 `idle`). */
export function streakLine(streak: number, fire: boolean): string {
  if (fire || streak >= 2) return "You’re on a streak: your next win counts double.";
  if (streak === 1) return "Win 2, draw 1. You’re on a win, so another makes it 2× next game.";
  return "Win 2, draw 1. Two wins in a row double the next.";
}

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 11 → "11th", 22 → "22nd". */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** "m:ss" (negative clamps to 0). */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The join countdown (§4.2): "2h 14m" over an hour, "mm:ss" under one, "Started" at 0. */
export function startsInLabel(ms: number): string {
  if (ms <= 0) return TOURNAMENT_COPY.started;
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  if (h > 0) return `${h}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return mmss(s * 1000);
}

/** "18 of 32 players · 14 places left" (no cap: "18 players"). */
export function placesLine(players: number, cap: number | null): string {
  if (cap === null) return `${players} ${players === 1 ? "player" : "players"}`;
  const left = Math.max(0, cap - players);
  return `${players} of ${cap} players · ${left === 0 ? "no places left" : `${left} ${left === 1 ? "place" : "places"} left`}`;
}

/** The lobby footer (§4.3): "You’re in · seed 9 of 18". */
export function seedLine(seed: number | null, of: number): string {
  return seed ? `You’re in · seed ${seed} of ${of}` : "You’re in";
}

/** The arena meta line (§4.4): "YOU: 3RD · 14 PTS · 6 GAMES" (rank unknown: "YOU: 14 PTS · 6 GAMES"). */
export function arenaMeLine(rank: number | null, score: number, games: number): string {
  const parts = [rank ? `YOU: ${ordinal(rank).toUpperCase()}` : "YOU:", `${score} PTS`, `${games} ${games === 1 ? "GAME" : "GAMES"}`];
  return rank ? parts.join(" · ") : `${parts[0]} ${parts.slice(1).join(" · ")}`;
}

/** The spectator meta line (§4.4 `not_participant`): "24 PLAYERS · 9 GAMES LIVE". */
export function spectatorLine(players: number, liveGames: number): string {
  return `${players} ${players === 1 ? "PLAYER" : "PLAYERS"} · ${liveGames} ${liveGames === 1 ? "GAME" : "GAMES"} LIVE`;
}

/** "Your rank: 3rd" (the polite line that announces the viewer's own changes only). */
export function rankAnnouncement(rank: number | null): string {
  return rank ? `Your rank: ${ordinal(rank)}` : "";
}

/** The results headline (§4.8): "3rd of 31". */
export function resultHeadline(rank: number | null, of: number): string {
  return rank ? `${ordinal(rank)} of ${of}` : `${of} players`;
}

/** "14 PTS · 6 GAMES · 4W 1D 1L · BLITZ +11" (no rating change: the last part is dropped). */
export function resultStatsLine(r: { score: number; games: number; w: number; d: number; l: number; ratingDelta: number | null }, pool: string): string {
  const parts = [`${r.score} PTS`, `${r.games} ${r.games === 1 ? "GAME" : "GAMES"}`, `${r.w}W ${r.d}D ${r.l}L`];
  if (r.ratingDelta !== null) parts.push(`${pool.toUpperCase()} ${r.ratingDelta >= 0 ? "+" : "−"}${Math.abs(r.ratingDelta)}`);
  return parts.join(" · ");
}

/** "Your best game: {headline} against {opponent}. The coach flagged {n} moments across your {k} games." */
export function bestGameLine(best: { headline: string; opponent: string } | null, moments: number | null, games: number): string {
  const parts: string[] = [];
  if (best) parts.push(`Your best game: ${best.headline} against ${best.opponent}.`);
  if (moments !== null) {
    const count = moments === 0 ? "no moments" : `${moments} ${moments === 1 ? "moment" : "moments"}`;
    parts.push(`The coach flagged ${count} across your ${games === 1 ? "game" : `${games} games`}.`);
  }
  return parts.join(" ");
}

/** "+2" / "0" / "+4" per game (server values, §4.8). */
export function pointsLabel(points: number): string {
  return points > 0 ? `+${points}` : "0";
}

/** The podium place's accessible name (§4.8): "1st, vera_b, 21 points". */
export function podiumLabel(rank: number, name: string, score: number): string {
  return `${ordinal(rank)}, ${name}, ${score} ${score === 1 ? "point" : "points"}`;
}

/** The top board's accessible name (§4.4): "Top board, vera_b against hypermodern_g, move 10, last move e4 to e5". */
export function topBoardLabel(white: string, black: string, moveNo: number, lastMove: readonly [string, string] | null): string {
  const last = lastMove ? `, last move ${lastMove[0]} to ${lastMove[1]}` : "";
  return `Top board, ${white} against ${black}, move ${moveNo}${last}`;
}

/** The mini board's accessible name: the source title, "Black to move" when Black moves. */
export function positionLabel(label: string, sideToMove: "w" | "b"): string {
  return `${label}. ${sideToMove === "w" ? "White" : "Black"} to move.`;
}

/** "BYRNE VS FISCHER · 1956 · BLACK TO MOVE" (the join board caption). */
export function positionCaption(label: string, sideToMove: "w" | "b"): string {
  return `${label.replace(/\bvs\b/gi, "VS").toUpperCase()} · ${sideToMove === "w" ? "WHITE" : "BLACK"} TO MOVE`;
}

/** "Arena · 60 min". */
export function formatLine(durationMinutes: number): string {
  return `Arena · ${durationMinutes} min`;
}

/** "24 PLAYERS · LIVE · ENDS 20:00" (row meta; `when` is the time label). */
export function rowMeta(players: number, when: string): string {
  return `${players} ${players === 1 ? "PLAYER" : "PLAYERS"} · ${when.toUpperCase()}`;
}

/** The phone list's players bar label: "18 of 32 places taken". */
export function placesTakenLabel(players: number, cap: number | null): string {
  return cap === null ? `${players} players` : `${players} of ${cap} places taken`;
}

/** The arena's standings heading: "Standings · 24 players". */
export function standingsHeading(players: number, final = false): string {
  return `${final ? "Final standings" : "Standings"} · ${players} ${players === 1 ? "player" : "players"}`;
}

/** The lobby list heading: "Players · 18 of 32". */
export function playersHeading(players: number, cap: number | null): string {
  return cap === null ? `Players · ${players}` : `Players · ${players} of ${cap}`;
}

/** The live eyebrow: "Live arena · Blitz 5+3 · Opera Game". */
export function liveEyebrow(clockLabel: string, slotLabel: string | null): string {
  return slotLabel ? `Live arena · ${clockLabel} · ${slotLabel}` : `Live arena · ${clockLabel}`;
}

/** The results eyebrow: "Finished · 25 Oct · Blitz 5+3". */
export function resultsEyebrow(finishedLabel: string, clockLabel: string): string {
  return `Finished · ${finishedLabel} · ${clockLabel}`;
}

/** The "Top board · move 10" heading. */
export function topBoardHeading(moveNo: number | null): string {
  return moveNo ? `Top board · move ${moveNo}` : "Top board";
}

/** "vera_b · 1st · 19 pts" (the pairing-details rows). */
export function sideDetail(name: string, rank: number | null, score: number): string {
  return [name, rank ? ordinal(rank) : null, `${score} pts`].filter(Boolean).join(" · ");
}

// ── Time labels (§4.1 "Time labels"): ISO in, the viewer's zone out ──────────────────────────────────────────────────

const DAY_MS = 86_400_000;

function parts(ms: number, timeZone: string | undefined): { day: string; date: string; month: string; hm: string; ymd: string } {
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone }).format(new Date(ms));
  return {
    day: f({ weekday: "short" }),
    date: f({ day: "numeric" }),
    month: f({ month: "short" }),
    hm: f({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    ymd: f({ year: "numeric", month: "2-digit", day: "2-digit" }),
  };
}

/** "19:00" in the viewer's zone. */
export function clockTime(iso: string | number, timeZone?: string): string {
  return parts(typeof iso === "number" ? iso : Date.parse(iso), timeZone).hm;
}

/** "Today 19:00", "Tomorrow 19:00", "Sat 1 Nov · 20:00". */
export function startLabel(iso: string, nowMs: number, timeZone?: string): string {
  const at = Date.parse(iso);
  const p = parts(at, timeZone);
  if (p.ymd === parts(nowMs, timeZone).ymd) return `Today ${p.hm}`;
  if (p.ymd === parts(nowMs + DAY_MS, timeZone).ymd) return `Tomorrow ${p.hm}`;
  return `${p.day} ${p.date} ${p.month} · ${p.hm}`;
}

/** "25 Oct". */
export function dayLabel(iso: string, timeZone?: string): string {
  const p = parts(Date.parse(iso), timeZone);
  return `${p.date} ${p.month}`;
}

/** The row/aside "when" per phase (§4.1): "Live · ends 20:00", "Today 19:00", "Finished 25 Oct". */
export function whenLabel(
  card: { phase: string; startsAt: string; endsAt: string | null; finishedAt: string | null },
  nowMs: number,
  timeZone?: string,
): string {
  switch (card.phase) {
    case "live":
    case "finishing":
      return card.endsAt ? `Live · ends ${clockTime(card.endsAt, timeZone)}` : "Live";
    case "finished":
      return `Finished ${dayLabel(card.finishedAt ?? card.endsAt ?? card.startsAt, timeZone)}`;
    case "cancelled":
      return "Cancelled";
    default:
      return startLabel(card.startsAt, nowMs, timeZone);
  }
}
