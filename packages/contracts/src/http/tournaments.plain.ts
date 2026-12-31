// The zod-free half of the Phase 12 tournament contracts (phase-12 plan §4.0, §7.2, §7.10, §8.4, §8.8, §9.4; api-perf
// AP-12). Client code imports these values directly: a value import from ./tournaments.ts would keep that module, and
// zod with it, in the production client bundle. ./tournaments.ts and ./admin.ts build their schemas from these lists
// and re-export them, so server code may import from either. This module imports nothing.

// ── Enums on the wire (lower snake, plan §7) ────────────────────────────────────────────────────────────────────────
/** The derived display phase (`DOM/tournaments/phase.ts derivePhase`, plan §8.4). No DB enum. */
export const TOURNAMENT_PHASES = ["upcoming", "lobby", "live", "finishing", "finished", "cancelled"] as const;
export type TournamentPhaseName = (typeof TOURNAMENT_PHASES)[number];

/** The admin list's phase column (`adminPhase`, plan §8.4). */
export const ADMIN_TOURNAMENT_PHASES = ["scheduled", "lobby", "live", "completed", "cancelled"] as const;
export type AdminTournamentPhaseName = (typeof ADMIN_TOURNAMENT_PHASES)[number];

/** `/tournaments?tab=` (TOU-1). Default: `live` when any tournament is live, else `upcoming` (plan §4.0). */
export const TOURNAMENT_LIST_TABS = ["live", "upcoming", "finished"] as const;
export type TournamentListTab = (typeof TOURNAMENT_LIST_TABS)[number];

/** `joinStateOf(t, now)` (plan §8.4) as TOU-12 answers it. */
export const TOURNAMENT_JOIN_STATES = ["open", "starting_soon", "late_entry", "closed", "full", "cancelled"] as const;
export type TournamentJoinState = (typeof TOURNAMENT_JOIN_STATES)[number];

/** TOU-7 `state`; "searching" is socket-only (the watch ack's `me.searching`). */
export const MY_TOURNAMENT_STATES = ["not_participant", "idle", "in_game"] as const;
export type MyTournamentStateName = (typeof MY_TOURNAMENT_STATES)[number];

/** "Who can join" (D12-8): invite-only tournaments are unlisted, never hidden from a reader who has the slug. */
export const TOURNAMENT_VISIBILITIES = ["public", "invite"] as const;
export type TournamentVisibilityName = (typeof TOURNAMENT_VISIBILITIES)[number];

/** The arena clocks an admin can pick (plan §4.14). */
export const TOURNAMENT_CLOCKS = ["3+2", "5+3", "10+0"] as const;
export type TournamentClockName = (typeof TOURNAMENT_CLOCKS)[number];

/** Arena length in minutes (plan §4.14). */
export const TOURNAMENT_DURATIONS = [30, 60, 90] as const;
export type TournamentDuration = (typeof TOURNAMENT_DURATIONS)[number];

/** The rating pool of a clock (`ratingPoolOf(timeClassOf(...))` of game-core, plan §8.11). */
export const TOURNAMENT_POOLS = ["bullet", "blitz", "rapid", "classical"] as const;
export type TournamentPoolName = (typeof TOURNAMENT_POOLS)[number];

/** TOU-13 `?status=` values (comma list), as the participant row's tournament status. */
export const MY_TOURNAMENT_STATUSES = ["lobby", "active", "completed"] as const;
export type MyTournamentStatus = (typeof MY_TOURNAMENT_STATUSES)[number];

/** Result of one of my tournament games (TOU-11m rows). */
export const TOURNAMENT_GAME_RESULTS = ["win", "loss", "draw"] as const;

/** ParticipantRow tags (TOU-3). */
export const PARTICIPANT_TAGS = ["host", "you"] as const;

// ── Scoring (plan §8.1, D12-13) ─────────────────────────────────────────────────────────────────────────────────────
/** Points per result; `fire` doubles a win after two wins in a row. */
export const TOURNAMENT_SCORING = { win: 2, draw: 1, fire: true } as const;

// ── Limits (plan §7.2, §7.10, D12-18) ───────────────────────────────────────────────────────────────────────────────
/** `TOURNAMENT_MAX_PLAYERS` default: the arena cap until the 256-player k6 run passes on the dev socket box. */
export const TOURNAMENT_MAX_PLAYERS_DEFAULT = 64;
/** The hard ceiling `TOURNAMENT_MAX_PLAYERS` may be raised to (and the schema maximum of `maxParticipants`). */
export const TOURNAMENT_MAX_PLAYERS_CEILING = 256;
export const TOURNAMENT_MIN_PLAYERS = 2;
/** Positions per tournament, played in order one per time slice (plan §8.6). */
export const TOURNAMENT_POSITIONS_MAX = 10;
export const TOURNAMENT_NAME_MAX = 100;
export const TOURNAMENT_DESCRIPTION_MAX = 280;
/** A new start must be at least this far ahead (ADM-8b; the server re-checks with its own clock). */
export const TOURNAMENT_START_MIN_LEAD_MS = 10 * 60 * 1000;
/** … and at most this far ahead. */
export const TOURNAMENT_START_MAX_LEAD_MS = 60 * 24 * 60 * 60 * 1000;
/** The lobby opens this long before the start (plan §8.7). */
export const TOURNAMENT_LOBBY_LEAD_MS = 60 * 60 * 1000;
/** Late entries close this long before the end (plan §8.7). */
export const TOURNAMENT_LATE_JOIN_CLOSE_MS = 10 * 60 * 1000;
/** `joinStateOf` answers `starting_soon` inside this window before the start (plan §8.4). */
export const TOURNAMENT_STARTING_SOON_MS = 10 * 60 * 1000;

/** Page sizes (plan §7.2). */
export const TOURNAMENT_LIST_PAGE_MAX = 20;
export const TOURNAMENT_PARTICIPANTS_PAGE_MAX = 50;
export const TOURNAMENT_STANDINGS_PAGE_MAX = 50;
export const MY_TOURNAMENTS_MAX = 50;
/** The frozen results hold every participant (≤ the ceiling). */
export const TOURNAMENT_RESULTS_MAX = TOURNAMENT_MAX_PLAYERS_CEILING;
/** TOU-3 `q`: 2–32 characters (`%`/`_` are escaped by the handler, AA F-24). */
export const PARTICIPANT_QUERY_MIN = 2;
export const PARTICIPANT_QUERY_MAX = 32;

// ── Invite codes and the inviter tag (plan §8.8, D12-2) ─────────────────────────────────────────────────────────────
/** Crockford base32 (no I, L, O, U). */
export const INVITE_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const INVITE_CODE_LENGTH = 8;
/** An invite code as stored and as links carry it (upper case). */
export const INVITE_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
/** The `i=` inviter tag `<sqid>.<hmac6>`; anything else is ignored by TOU-12 (a bad tag never 404s). */
export const INVITER_TAG_MAX = 64;

/** Upper-cases a pasted code and strips the spaces and dashes people type; the result may still be invalid. */
export function normalizeInviteCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase();
}

/** True for a well-formed code (after `normalizeInviteCode`). */
export function isInviteCode(value: string): boolean {
  return INVITE_CODE_RE.test(value);
}

// ── Rate limits (plan §7.2 RL column; P1 fixed windows, burst store) ────────────────────────────────────────────────
/** TOU-4a and TOU-4b share one bucket per user. */
export const TOURNAMENT_JOIN_LIMIT = { bucket: "tournament-join", limit: 10, windowSec: 60, by: "user" } as const;
/** TOU-3 with `q` set (the route's `rateLimitWhen`): a public search, by IP. */
export const TOURNAMENT_SEARCH_LIMIT = { bucket: "tournament-search", limit: 30, windowSec: 60, by: "ip" } as const;

// ── CDN windows (plan §7.2 Cache column, D12-17). Every public read is `public-static` with these exact values, so the
// handler's per-tournament tags (below) purge it on change; TOU-1 is P1's `public-short` (15 s + swr 60 s). ──────────
export const TOURNAMENT_CDN = {
  list: { sMaxAge: 15, swr: 60 },
  snapshot: { sMaxAge: 5, swr: 30 },
  participants: { sMaxAge: 10, swr: 60 },
  standings: { sMaxAge: 5, swr: 30 },
  results: { sMaxAge: 86_400, swr: 604_800 },
  invite: { sMaxAge: 30, swr: 60 },
} as const;

// ── Cache tags (plan §7.2, §7.3, §9.3). Handlers add the per-slug tags with `ctx.cacheTags()`. ───────────────────────
/** Every public tournament read (a manual purge-all). */
export const TOURNAMENTS_TAG = "tournaments";
/** TOU-1 pages and the Data Cache of `listTournaments`. */
export const TOURNAMENTS_LIST_TAG = "tournaments:list";
/** INT-9's Data Cache (`unstable_cache(['tournaments-schedule'])`): every tournament write revalidates it (D12-10). */
export const TOURNAMENTS_SCHEDULE_TAG = "tournaments:schedule";

/** TOU-2, TOU-3, TOU-11, TOU-12 of one tournament. */
export function tournamentTag(slug: string): string {
  return `tournament:${slug}`;
}
/** TOU-6 of one tournament. */
export function tournamentStandingsTag(slug: string): string {
  return `tournament:${slug}:standings`;
}

// ── Paths (plan §4.0, D12-7) ────────────────────────────────────────────────────────────────────────────────────────
export function tournamentPath(slug: string): string {
  return `/t/${slug}`;
}
export function tournamentJoinPath(slug: string, code?: string | null, tag?: string | null): string {
  const q = new URLSearchParams();
  if (code) q.set("c", code);
  if (tag) q.set("i", tag);
  const s = q.toString();
  return s ? `/t/${slug}/join?${s}` : `/t/${slug}/join`;
}
export function tournamentResultsPath(slug: string): string {
  return `/t/${slug}/results`;
}
/** The short share link (`/join-tournament/<code>?i=<tag>`), resolved to the join page by the legacy page (D-A). */
export function tournamentShareLinkPath(code: string, tag?: string | null): string {
  return tag ? `/join-tournament/${code}?i=${encodeURIComponent(tag)}` : `/join-tournament/${code}`;
}

// ── Maintenance (P11 D10; plan §7 "Maintenance area") ───────────────────────────────────────────────────────────────
/**
 * The P12 route ids in P11's `online` area: they start or join play. Their paths also serve reads (TOU-4a shares
 * TOU-3's path), so WEB/lib/api/maintenance.ts must decide them by id, not by path prefix. INT-10 is `online` too but
 * internal routes are never gated by the wrapper (the socket stops pairing during a window instead, plan §8.13).
 */
export const TOURNAMENT_ONLINE_ROUTE_IDS = ["tournaments.join", "tournaments.start"] as const;
