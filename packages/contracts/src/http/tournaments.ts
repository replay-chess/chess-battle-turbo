// Phase 12 tournament contracts (phase-12 plan §7.2 TOU-1…13, D12-8, D12-9, D12-11, D12-13, §9.4). Registry entries:
// registry/tournaments.ts. Handlers: WEB/app/api/tournaments/**, WEB/app/api/tournament-invites/[code], WEB/app/api/me/
// tournaments (P12-C2). The zod-free constants (phases, limits, tags, paths) live in ./tournaments.plain.ts and are
// re-exported here; client code imports those directly and only types from this module.
//
// Wire rules: ids are refs, slugs and codes only (never a numeric id); enums are lower snake; times are ISO-8601 UTC
// (`IsoDateTime`) except `serverNow` (epoch ms, for the countdown offset). No public payload carries the invite code
// (D12-8). Every person is a `PersonLite`, whose `ref` is null for a deleted account (P10 C3: participant and host rows
// survive as SET NULL; the name is the participant's `displayName` snapshot or "Deleted player").
import { z } from "zod";
import { Username } from "./challenges";
import { Color, CursorParam, IsoDateTime, Limit, Ref, Slug } from "./common";
import {
  ADMIN_TOURNAMENT_PHASES,
  INVITE_CODE_RE,
  INVITER_TAG_MAX,
  MY_TOURNAMENT_STATES,
  MY_TOURNAMENT_STATUSES,
  MY_TOURNAMENTS_MAX,
  PARTICIPANT_QUERY_MAX,
  PARTICIPANT_QUERY_MIN,
  PARTICIPANT_TAGS,
  TOURNAMENT_GAME_RESULTS,
  TOURNAMENT_JOIN_STATES,
  TOURNAMENT_LIST_PAGE_MAX,
  TOURNAMENT_LIST_TABS,
  TOURNAMENT_PARTICIPANTS_PAGE_MAX,
  TOURNAMENT_PHASES,
  TOURNAMENT_POOLS,
  TOURNAMENT_POSITIONS_MAX,
  TOURNAMENT_RESULTS_MAX,
  TOURNAMENT_STANDINGS_PAGE_MAX,
  TOURNAMENT_VISIBILITIES,
  normalizeInviteCode,
} from "./tournaments.plain";

export * from "./tournaments.plain";
export { Username };

const int = () => z.number().int();
const nonNeg = () => z.number().int().min(0);
const EpochMs = z.number().int().min(0);

// ── Shared pieces ────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * An 8-character Crockford invite code (D12-2). Input is normalised first (case, spaces, dashes), so a pasted
 * "7q2k-x9md" is the code 7Q2KX9MD; the output is always the stored upper-case form.
 */
export const InviteCode = z
  .string()
  .max(32)
  .transform((s) => normalizeInviteCode(s))
  .pipe(z.string().regex(INVITE_CODE_RE, "Invite codes are 8 letters and digits."));
export type InviteCode = z.output<typeof InviteCode>;

/** The `i=` inviter tag as it arrives; verified by the handler (a bad tag only drops the inviter line, plan §7.2). */
export const InviterTag = z.string().max(INVITER_TAG_MAX);

export const TournamentPhase = z.enum(TOURNAMENT_PHASES);
export type TournamentPhase = z.infer<typeof TournamentPhase>;
export const AdminPhase = z.enum(ADMIN_TOURNAMENT_PHASES);
export type AdminPhase = z.infer<typeof AdminPhase>;
export const TournamentVisibility = z.enum(TOURNAMENT_VISIBILITIES);
export type TournamentVisibility = z.infer<typeof TournamentVisibility>;

export const ClockSpec = z.strictObject({
  initialSeconds: nonNeg(),
  incrementSeconds: nonNeg(),
  /** "Blitz 5+3" (the time class derives from the clock, plan §8.11). */
  label: z.string().max(16),
  pool: z.enum(TOURNAMENT_POOLS),
});
export type ClockSpec = z.infer<typeof ClockSpec>;

export const PersonLite = z.strictObject({
  /** null for a deleted account. */
  ref: Ref.nullable(),
  /** null until the member picks a username (P10), and for a deleted account. */
  username: Username.nullable(),
  displayName: z.string().max(40),
  initials: z.string().max(3),
  avatarUrl: z.string().url().max(500).nullable(),
  /** The pool rating used for the seed (TOU-3) or the live pool rating; null when unknown. */
  rating: int().nullable(),
});
export type PersonLite = z.infer<typeof PersonLite>;

export const PositionView = z.strictObject({
  order: int().min(0).max(TOURNAMENT_POSITIONS_MAX - 1),
  label: z.string().max(80),
  fen: z.string().max(100),
  sideToMove: Color,
  note: z.string().max(200).nullable(),
});
export type PositionView = z.infer<typeof PositionView>;

export const ScoringView = z.strictObject({ win: z.literal(2), draw: z.literal(1), fire: z.boolean() });
export type ScoringView = z.infer<typeof ScoringView>;

/**
 * One tournament as every list and the invite page show it. The same bytes for every viewer (CA AP-03): no
 * viewer-dependent field and no formatted time label; the client re-derives `phase` from the times (plan §8.4).
 */
export const TournamentCard = z.strictObject({
  ref: Ref,
  slug: Slug,
  name: z.string().max(100),
  description: z.string().max(280),
  clock: ClockSpec,
  durationMinutes: int().min(1),
  /** Position 0 (list rows, the aside, the join page). */
  source: PositionView,
  positionsCount: int().min(1).max(TOURNAMENT_POSITIONS_MAX),
  players: nonNeg(),
  cap: int().nullable(),
  liveGames: nonNeg(),
  phase: TournamentPhase,
  startsAt: IsoDateTime,
  lobbyOpensAt: IsoDateTime,
  endsAt: IsoDateTime.nullable(),
  lateJoinUntil: IsoDateTime.nullable(),
  finishedAt: IsoDateTime.nullable(),
  scoring: ScoringView,
  topAvatars: z.array(PersonLite).max(5),
  visibility: TournamentVisibility,
});
export type TournamentCard = z.infer<typeof TournamentCard>;

export const TournamentSlugParams = z.object({ slug: Slug });
export type TournamentSlugParams = z.infer<typeof TournamentSlugParams>;

// ── TOU-1 `GET /api/tournaments` ─────────────────────────────────────────────────────────────────────────────────────
export const ListTournamentsQuery = z.object({
  tab: z.enum(TOURNAMENT_LIST_TABS),
  cursor: CursorParam,
  limit: Limit(TOURNAMENT_LIST_PAGE_MAX, TOURNAMENT_LIST_PAGE_MAX),
});
export type ListTournamentsQuery = z.infer<typeof ListTournamentsQuery>;

/** `counts` on page 1 only (CA AP-38); `meta.nextCursor` pages. Invite-only and cancelled tournaments are not listed. */
export const ListTournamentsData = z.strictObject({
  counts: z.strictObject({ live: nonNeg(), upcoming: nonNeg(), finished: nonNeg() }).optional(),
  items: z.array(TournamentCard).max(TOURNAMENT_LIST_PAGE_MAX),
});
export type ListTournamentsData = z.infer<typeof ListTournamentsData>;

// ── TOU-2 `GET /api/tournaments/{slug}` ──────────────────────────────────────────────────────────────────────────────
const RankedSide = PersonLite.extend({ rank: int().nullable(), score: int(), fire: z.boolean() });

/** The top board (plan §8.12): the live game of the best-ranked player. `clocks` is P2's `Clocks` shape. */
export const TopBoardView = z.strictObject({
  gameRef: Ref,
  moveNo: nonNeg(),
  fen: z.string().max(100),
  lastMove: z.tuple([z.string().length(2), z.string().length(2)]).nullable(),
  clocks: z.strictObject({ w: nonNeg(), b: nonNeg(), run: Color.nullable(), at: EpochMs }).nullable(),
  white: RankedSide,
  black: RankedSide,
  gamesPlayed: z.strictObject({ w: nonNeg(), b: nonNeg() }),
});
export type TopBoardView = z.infer<typeof TopBoardView>;

export const TournamentDetail = TournamentCard.extend({
  host: PersonLite.nullable(),
  positions: z.array(PositionView).min(1).max(TOURNAMENT_POSITIONS_MAX),
  startedAt: IsoDateTime.nullable(),
  cancelledReason: z.string().max(200).nullable(),
});
export type TournamentDetail = z.infer<typeof TournamentDetail>;

/** The snapshot never contains the invite code (D12-8). `topBoardHint` comes from the last checkpoint. */
export const TournamentSnapshot = z.strictObject({
  tournament: TournamentDetail,
  standingsVersion: nonNeg(),
  topBoardHint: TopBoardView.nullable(),
  serverNow: EpochMs,
});
export type TournamentSnapshot = z.infer<typeof TournamentSnapshot>;

// ── TOU-6 standings ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Ranks are computed on the server only: `score DESC, gamesPlayed ASC, joinOrder ASC` (D12-13). */
export const StandingRow = z.strictObject({
  rank: int().min(1),
  /** null in snapshots; the socket mirror's previous rank in deltas. */
  prevRank: int().min(1).nullable(),
  player: PersonLite,
  games: nonNeg(),
  score: nonNeg(),
  w: nonNeg(),
  d: nonNeg(),
  l: nonNeg(),
  streak: nonNeg(),
  fire: z.boolean(),
});
export type StandingRow = z.infer<typeof StandingRow>;

export const StandingsQuery = z.object({
  /** The last rank of the previous page (`meta.nextCursor`). */
  after: z.coerce.number().int().min(0).max(TOURNAMENT_RESULTS_MAX).optional(),
  limit: Limit(TOURNAMENT_STANDINGS_PAGE_MAX, TOURNAMENT_STANDINGS_PAGE_MAX),
  /** Above the cached version, the DAL bypasses the Data Cache (§9.3); part of the URL, so one CDN entry per version. */
  minVersion: z.coerce.number().int().min(0).optional(),
});
export type StandingsQuery = z.infer<typeof StandingsQuery>;

export const StandingsData = z.strictObject({
  version: nonNeg(),
  total: nonNeg(),
  rows: z.array(StandingRow).max(TOURNAMENT_STANDINGS_PAGE_MAX),
});
export type StandingsData = z.infer<typeof StandingsData>;

// ── TOU-3 participants ───────────────────────────────────────────────────────────────────────────────────────────────
export const ParticipantsQuery = z.object({
  q: z.string().trim().min(PARTICIPANT_QUERY_MIN).max(PARTICIPANT_QUERY_MAX).optional(),
  cursor: CursorParam,
  limit: Limit(TOURNAMENT_PARTICIPANTS_PAGE_MAX, TOURNAMENT_PARTICIPANTS_PAGE_MAX),
});
export type ParticipantsQuery = z.infer<typeof ParticipantsQuery>;

/** `you` is never set by the public route (the same bytes for everyone); the client adds it from TOU-7. */
export const ParticipantRow = z.strictObject({
  player: PersonLite,
  seed: int().min(1),
  joinedAt: IsoDateTime,
  tags: z.array(z.enum(PARTICIPANT_TAGS)).max(2),
});
export type ParticipantRow = z.infer<typeof ParticipantRow>;

/** `Paged<ParticipantRow>`: the rows, `meta.nextCursor` (ordered by seed). */
export const ParticipantsData = z.array(ParticipantRow).max(TOURNAMENT_PARTICIPANTS_PAGE_MAX);
export type ParticipantsData = z.infer<typeof ParticipantsData>;

// ── TOU-7 my state, TOU-4a join, TOU-4b leave ────────────────────────────────────────────────────────────────────────
export const MyTournamentState = z.strictObject({
  participant: z.boolean(),
  isHost: z.boolean(),
  canLeave: z.boolean(),
  seed: int().min(1).nullable(),
  of: nonNeg(),
  /** Live: rank, score, streak, fire. */
  row: StandingRow.nullable(),
  state: z.enum(MY_TOURNAMENT_STATES),
  currentGameRef: Ref.nullable(),
  /** Participants and admins: `NEXT_PUBLIC_SITE_URL/join-tournament/<code>?i=<tag>` (plan §8.8). */
  inviteUrl: z.string().url().nullable(),
  /**
   * An invite-only arena's code for a participant, the host or an admin: the `c` its public reads need (the web page
   * hands the same code to its client). Null for a public arena and for anyone else.
   */
  accessCode: z.string().regex(INVITE_CODE_RE).nullable(),
  entitled: z.boolean(),
});
export type MyTournamentState = z.infer<typeof MyTournamentState>;

export const JoinBody = z.strictObject({ inviteCode: InviteCode.optional() });
export type JoinBody = z.infer<typeof JoinBody>;

/** 201 on a new join, 200 with the same body when the viewer was already in. */
export const JoinData = z.strictObject({ me: MyTournamentState, lobbyUrl: z.string().max(200) });
export type JoinData = z.infer<typeof JoinData>;

// ── TOU-9a start, TOU-9b end (host or admin) ─────────────────────────────────────────────────────────────────────────
export const EmptyBody = z.strictObject({});
export type EmptyBody = z.infer<typeof EmptyBody>;

export const StartTournamentData = z.strictObject({
  phase: z.literal("live"),
  startedAt: IsoDateTime,
  endsAt: IsoDateTime,
  lateJoinUntil: IsoDateTime,
});
export type StartTournamentData = z.infer<typeof StartTournamentData>;

/** Pairing stops now; running games finish and count. */
export const EndTournamentData = z.strictObject({ endsAt: IsoDateTime });
export type EndTournamentData = z.infer<typeof EndTournamentData>;

// ── TOU-12 invite preview ────────────────────────────────────────────────────────────────────────────────────────────
export const InviteParams = z.object({ code: InviteCode });
export type InviteParams = z.infer<typeof InviteParams>;
export const InviteQuery = z.object({ i: InviterTag.optional() });
export type InviteQuery = z.infer<typeof InviteQuery>;

export const InviteData = z.strictObject({
  tournament: TournamentCard,
  format: z.literal("arena"),
  /** From the verified `i` tag only; null for a missing, bad or foreign tag, a deleted or a blocked user. */
  inviter: PersonLite.nullable(),
  joinState: z.enum(TOURNAMENT_JOIN_STATES),
  serverNow: EpochMs,
});
export type InviteData = z.infer<typeof InviteData>;

// ── TOU-11 results (frozen), TOU-11m my results ──────────────────────────────────────────────────────────────────────
export const ResultsData = z.strictObject({
  tournament: z.strictObject({
    slug: Slug,
    name: z.string().max(100),
    finishedAt: IsoDateTime,
    clock: ClockSpec,
    players: nonNeg(),
  }),
  podium: z.array(StandingRow).max(3),
  /** Frozen at finalize; `prevRank` is null, `fire` as at the end. */
  standings: z.array(StandingRow).max(TOURNAMENT_RESULTS_MAX),
});
export type ResultsData = z.infer<typeof ResultsData>;

export const MyResultRow = z.strictObject({
  gameRef: Ref,
  result: z.enum(TOURNAMENT_GAME_RESULTS),
  opponent: PersonLite,
  note: z.string().max(80).nullable(),
  points: nonNeg(),
  fire: z.boolean(),
  /** `game_players."endedAt"` (the wire name is kept, CS R-01). */
  playedAt: IsoDateTime,
});
export type MyResultRow = z.infer<typeof MyResultRow>;

export const MyResults = z.strictObject({
  played: z.boolean(),
  /** null: the viewer never joined this tournament (a watcher; the results page shows the watcher view, E2 R2). */
  rank: int().min(1).nullable(),
  of: nonNeg(),
  score: nonNeg(),
  games: nonNeg(),
  w: nonNeg(),
  d: nonNeg(),
  l: nonNeg(),
  /** Σ `game_players."ratingDelta"` of my tournament games (P9). */
  ratingDelta: int().nullable(),
  bestGame: z.strictObject({ gameRef: Ref, headline: z.string().max(80), opponent: PersonLite }).nullable(),
  /** Σ `momentsCount` of the reviewed games once every game is analysed and at least one was reviewed, else null (see `pendingAnalyses`). */
  coachMoments: nonNeg().nullable(),
  pendingAnalyses: nonNeg(),
  rows: z.array(MyResultRow).max(200),
});
export type MyResults = z.infer<typeof MyResults>;

// ── TOU-13 `GET /api/me/tournaments` ─────────────────────────────────────────────────────────────────────────────────
/** `?status=lobby,active,completed` (a comma list; default: all three). */
export const MyTournamentsQuery = z.object({
  status: z
    .string()
    .max(40)
    .optional()
    .transform((s) => (s ? s.split(",").map((p) => p.trim()).filter(Boolean) : [...MY_TOURNAMENT_STATUSES]))
    .pipe(z.array(z.enum(MY_TOURNAMENT_STATUSES)).min(1).max(MY_TOURNAMENT_STATUSES.length)),
  limit: Limit(MY_TOURNAMENTS_MAX, MY_TOURNAMENTS_MAX),
});
export type MyTournamentsQuery = z.infer<typeof MyTournamentsQuery>;

export const MyTournamentItem = z.strictObject({
  slug: Slug,
  phase: TournamentPhase,
  rank: int().min(1).nullable(),
  score: nonNeg(),
  /** Only for invite-only tournaments (unlisted, D12-8), so the aside can show them; null otherwise. */
  card: TournamentCard.nullable(),
});
export type MyTournamentItem = z.infer<typeof MyTournamentItem>;

export const MyTournamentsData = z.strictObject({ items: z.array(MyTournamentItem).max(MY_TOURNAMENTS_MAX) });
export type MyTournamentsData = z.infer<typeof MyTournamentsData>;
