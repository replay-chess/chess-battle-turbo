// Phase 12 tournament endpoints (phase-12 plan §7.2 TOU-1…13, §7.4 INT-9/10/11, §11.1; D12-9, D12-17). Handlers:
// WEB/app/api/tournaments/**, WEB/app/api/tournament-invites/[code], WEB/app/api/me/tournaments and
// WEB/app/api/internal/tournaments/** (P12-C2); each is a thin route() over `DOM/tournaments/*` or `WEB/lib/data/*`.
//
// Auth (§11.1): every read of a tournament is public (D12-9: lists, snapshots, standings, participants, results and the
// invite preview never read a session and give every viewer the same bytes); joining needs membership (402 with the P1
// reason); leaving, my state and my results need a session; Start / End are any signed-in user and the handler answers
// 403 `not_host` unless the viewer is the host or an admin. INT-9/10/11 are internal (socket-signed, kid `ws`).
//
// Cache (D12-17): TOU-1 is P1's `public-short` (15 s + swr 60 s, the plan's numbers). The other public reads are
// `public-static` with the plan's exact CDN windows (TOURNAMENT_CDN): P1's `public-short` has fixed 15 / 60 s values,
// and these need 5, 10 or 30 s, or a day for the frozen results. Handlers add the per-tournament tags
// (`tournamentTag(slug)`, `tournamentStandingsTag(slug)`) with `ctx.cacheTags()`; the static `tournaments` tag purges
// every public tournament read at once.
//
// Maintenance (P11 D10): EndpointDef has no `area` field (WEB/lib/api/maintenance.ts decides by path), so the areas
// are declared below in TOURNAMENT_ENDPOINT_AREAS for that gate: only TOU-4a and TOU-9a start or join play ("online");
// INT-10 is internal (never gated by the wrapper; the socket refuses `find_match` during a window instead).
// Body cap: 16 KB on every entry (P1's default, stated).
import { defineEndpoint } from "../endpoint";
import {
  InternalFinalizeBody,
  InternalFinalizeData,
  InternalStartBody,
  InternalStartData,
  PairingsBody,
  PairingsData,
  ScheduleData,
} from "../../internal/tournaments";
import {
  EmptyBody,
  EndTournamentData,
  InviteData,
  InviteParams,
  InviteQuery,
  JoinBody,
  JoinData,
  ListTournamentsData,
  ListTournamentsQuery,
  MyResults,
  MyTournamentState,
  MyTournamentsData,
  MyTournamentsQuery,
  ParticipantsData,
  ParticipantsQuery,
  ResultsData,
  StandingsData,
  StandingsQuery,
  StartTournamentData,
  TOURNAMENT_CDN,
  TOURNAMENT_JOIN_LIMIT,
  TOURNAMENT_SEARCH_LIMIT,
  TOURNAMENTS_LIST_TAG,
  TOURNAMENTS_TAG,
  TournamentSlugParams,
  TournamentSnapshot,
} from "../tournaments";

/** P1's default body cap, stated on every P12 entry (build plan P12-B). */
export const P12_MAX_BODY_BYTES = 16_384;

const cdn = (window: { sMaxAge: number; swr: number }) => ({ ...window, tags: [TOURNAMENTS_TAG] });

export const tournamentsEndpoints = {
  /** TOU-1. `counts` on page 1; invite-only and cancelled tournaments are not listed (D12-8). */
  list: defineEndpoint({
    id: "tournaments.list",
    method: "GET",
    path: "/api/tournaments",
    auth: "public",
    class: "R1",
    cache: "public-short",
    publicShort: { tags: [TOURNAMENTS_TAG, TOURNAMENTS_LIST_TAG] },
    query: ListTournamentsQuery,
    response: ListTournamentsData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Tournaments of one tab (live, upcoming, finished)",
  }),
  /** TOU-2. `not_found` for an unknown slug or a tournament cancelled more than 24 h ago. The GET never writes. */
  get: defineEndpoint({
    id: "tournaments.get",
    method: "GET",
    path: "/api/tournaments/{slug}",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: cdn(TOURNAMENT_CDN.snapshot),
    params: TournamentSlugParams,
    response: TournamentSnapshot,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "A tournament's snapshot (card, positions, host, top-board hint)",
  }),
  /** TOU-3. Ordered by seed; `q` matches display name or username (the route limits only when `q` is set). */
  participants: defineEndpoint({
    id: "tournaments.participants",
    method: "GET",
    path: "/api/tournaments/{slug}/participants",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: cdn(TOURNAMENT_CDN.participants),
    rateLimit: TOURNAMENT_SEARCH_LIMIT,
    params: TournamentSlugParams,
    query: ParticipantsQuery,
    response: ParticipantsData,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "A tournament's players, by seed",
  }),
  /**
   * TOU-4a. 201 on a new join, 200 with the same body when already in (natural idempotency on (tournament, user)).
   * 409 `tournament_full` / `registration_closed`, 403 `invite_required`, 503 `maintenance` (area online).
   */
  join: defineEndpoint({
    id: "tournaments.join",
    method: "POST",
    path: "/api/tournaments/{slug}/participants",
    auth: "member",
    class: "W2",
    cache: "no-store",
    rateLimit: TOURNAMENT_JOIN_LIMIT,
    params: TournamentSlugParams,
    body: JoinBody,
    response: JoinData,
    status: 201,
    errors: ["conflict", "forbidden", "not_found", "maintenance"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Joins a tournament (lobby or late entry)",
  }),
  /** TOU-4b. Lobby only (409 `already_started` during the arena); deleting twice is 204. */
  leave: defineEndpoint({
    id: "tournaments.leave",
    method: "DELETE",
    path: "/api/tournaments/{slug}/participants/me",
    auth: "user",
    class: "W1",
    cache: "no-store",
    rateLimit: TOURNAMENT_JOIN_LIMIT,
    params: TournamentSlugParams,
    status: 204,
    errors: ["conflict", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Leaves a tournament before it starts",
  }),
  /** TOU-6. Rank cursor (`after`); `minVersion` above the cached version bypasses the Data Cache. */
  standings: defineEndpoint({
    id: "tournaments.standings",
    method: "GET",
    path: "/api/tournaments/{slug}/standings",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: cdn(TOURNAMENT_CDN.standings),
    params: TournamentSlugParams,
    query: StandingsQuery,
    response: StandingsData,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "A page of a tournament's standings",
  }),
  /** TOU-7. The viewer's state: seed, live row, current game, tagged invite URL, entitlement. */
  me: defineEndpoint({
    id: "tournaments.me",
    method: "GET",
    path: "/api/tournaments/{slug}/me",
    auth: "user",
    class: "R2",
    cache: "no-store",
    params: TournamentSlugParams,
    response: MyTournamentState,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "The viewer's state in a tournament",
  }),
  /** TOU-9a. Host or admin (403 `not_host`); 409 `already_started` / `not_enough_players`; 503 `maintenance`. */
  start: defineEndpoint({
    id: "tournaments.start",
    method: "POST",
    path: "/api/tournaments/{slug}/start",
    auth: "user",
    class: "W2",
    cache: "no-store",
    params: TournamentSlugParams,
    body: EmptyBody,
    response: StartTournamentData,
    errors: ["conflict", "forbidden", "not_found", "maintenance"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Starts a tournament now (host or admin)",
  }),
  /** TOU-9b. Host or admin; pairing stops now, running games finish and count. 409 `already_ended`. */
  end: defineEndpoint({
    id: "tournaments.end",
    method: "POST",
    path: "/api/tournaments/{slug}/end",
    auth: "user",
    class: "W2",
    cache: "no-store",
    params: TournamentSlugParams,
    body: EmptyBody,
    response: EndTournamentData,
    errors: ["conflict", "forbidden", "not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Ends a live tournament now (host or admin)",
  }),
  /** TOU-11. The frozen standings (one PK read); 409 `not_finished` before finalize. Purged at finalize and by edits. */
  results: defineEndpoint({
    id: "tournaments.results",
    method: "GET",
    path: "/api/tournaments/{slug}/results",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: cdn(TOURNAMENT_CDN.results),
    params: TournamentSlugParams,
    response: ResultsData,
    errors: ["not_found", "conflict"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "A finished tournament's final standings",
  }),
  /** TOU-11m. The viewer's games, points and analysis progress in a tournament. */
  resultsMe: defineEndpoint({
    id: "tournaments.results.me",
    method: "GET",
    path: "/api/tournaments/{slug}/results/me",
    auth: "user",
    class: "R2",
    cache: "no-store",
    params: TournamentSlugParams,
    response: MyResults,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "The viewer's results in a tournament",
  }),
  /** TOU-12. The invite preview; a bad `i` tag only drops the inviter line, an unknown code is 404. */
  invite: defineEndpoint({
    id: "tournaments.invite",
    method: "GET",
    path: "/api/tournament-invites/{code}",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: cdn(TOURNAMENT_CDN.invite),
    params: InviteParams,
    query: InviteQuery,
    response: InviteData,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "What an invite link shows before joining",
  }),
  /** TOU-13. My registrations (≤ 50); `card` only for invite-only tournaments. */
  mine: defineEndpoint({
    id: "me.tournaments",
    method: "GET",
    path: "/api/me/tournaments",
    auth: "user",
    class: "R2",
    cache: "no-store",
    query: MyTournamentsQuery,
    response: MyTournamentsData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "The viewer's tournaments",
  }),

  // ── Internal (§7.4; socket-signed with kid `ws`, D12-15; every body `v: 1`, idempotent) ──────────────────────────────
  /** INT-9. Every LOBBY tournament starting within 7 days and every ACTIVE one with a slug (Data Cache, D12-10). */
  internalSchedule: defineEndpoint({
    id: "internal.tournaments.schedule",
    method: "GET",
    path: "/api/internal/tournaments/schedule",
    auth: "internal",
    class: "I",
    cache: "no-store",
    response: ScheduleData,
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "The tournament schedule the socket arms its timers from",
  }),
  /** INT-10. One transaction per batch (§8.3); a pair already created < 120 s ago is returned (the retry path). */
  internalPairings: defineEndpoint({
    id: "internal.tournaments.pairings",
    method: "POST",
    path: "/api/internal/tournaments/{slug}/pairings",
    auth: "internal",
    class: "I",
    cache: "no-store",
    params: TournamentSlugParams,
    body: PairingsBody,
    response: PairingsData,
    errors: ["not_found", "conflict"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Creates the games of up to 8 arena pairings",
  }),
  /** INT-11a. started / delayed / cancelled / noop (conditional on LOBBY). */
  internalStart: defineEndpoint({
    id: "internal.tournaments.start",
    method: "POST",
    path: "/api/internal/tournaments/{slug}/start",
    auth: "internal",
    class: "I",
    cache: "no-store",
    params: TournamentSlugParams,
    body: InternalStartBody,
    response: InternalStartData,
    errors: ["not_found"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Starts, delays or cancels a tournament at its start time",
  }),
  /** INT-11b. Guard `finalizedAt IS NULL`; a second call returns the stored result. */
  internalFinalize: defineEndpoint({
    id: "internal.tournaments.finalize",
    method: "POST",
    path: "/api/internal/tournaments/{slug}/finalize",
    auth: "internal",
    class: "I",
    cache: "no-store",
    params: TournamentSlugParams,
    body: InternalFinalizeBody,
    response: InternalFinalizeData,
    errors: ["not_found", "conflict"],
    maxBodyBytes: P12_MAX_BODY_BYTES,
    summary: "Freezes a finished tournament's standings",
  }),
} as const;

/**
 * The P11 maintenance area of each P12 tournament id (plan §7 "Maintenance area"): `online` for the routes that start
 * or join play, `all` for the rest. INT-10 is `online` in the plan but internal routes are never gated by the wrapper
 * (WEB/lib/api/maintenance.ts `isMaintenanceExempt`); the socket refuses `find_match` and pauses the pairer instead
 * (plan §8.13), so no INT-10 call is made during a window.
 */
export const TOURNAMENT_ENDPOINT_AREAS: Readonly<Record<string, "online" | "all">> = {
  "tournaments.list": "all",
  "tournaments.get": "all",
  "tournaments.participants": "all",
  "tournaments.join": "online",
  "tournaments.leave": "all",
  "tournaments.standings": "all",
  "tournaments.me": "all",
  "tournaments.start": "online",
  "tournaments.end": "all",
  "tournaments.results": "all",
  "tournaments.results.me": "all",
  "tournaments.invite": "all",
  "me.tournaments": "all",
  "internal.tournaments.schedule": "all",
  "internal.tournaments.pairings": "online",
  "internal.tournaments.start": "all",
  "internal.tournaments.finalize": "all",
};
