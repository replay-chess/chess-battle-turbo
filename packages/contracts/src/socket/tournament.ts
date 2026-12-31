// Arena tournaments over the socket (phase-12 plan §7.6, §7.7, §5.4, §5.5, §8.5, §8.12, §8.13; D12-6, D12-16). The four
// commands are rows of the single command table (./commands.ts `COMMANDS`); the fourteen server → client events are
// routed by ./registry.ts (`TOURNAMENT_EVENT_SPECS`, and `tournament:player_joined` / `player_left` in `EMIT_EVENTS`:
// the web emits those through `/internal/emit` after a join or leave commits, TOU-4a/4b). Every other tournament event
// is emitted by the socket server itself.
//
// Rooms: `tournament:{slug}` (watchers; ROOM.tournament) and `user:{ref}` (P2). Every payload carries `slug` and `at`
// (server epoch ms). Identity is the token's `sub` only: no command payload carries a user ref (P2 rule).
// Backward compatible: server → client objects are not strict (readers ignore fields they do not know), and nothing
// here is sent to a client that never watches a tournament.
import { z } from "zod";
import { Color, Ref, Slug } from "../http/common";
import { PersonLite, StandingRow, TopBoardView, TOURNAMENT_MAX_PLAYERS_CEILING } from "../http/tournaments";

const EpochMs = z.number().int().min(0);
const nonNeg = () => z.number().int().min(0);
const at = EpochMs;

// ── Commands (client → server, all acked) ───────────────────────────────────────────────────────────────────────────
export const TournamentSlugCommand = z.object({ slug: Slug });
export type TournamentSlugCommand = z.infer<typeof TournamentSlugCommand>;

/** The viewer's arena state in the watch ack: `searching` (with the pool entry's original `since`) or a live game. */
export const WatchMe = z.object({
  searching: z.object({ since: EpochMs }).nullable(),
  inGameRef: Ref.nullable(),
});
export type WatchMe = z.infer<typeof WatchMe>;

/** `tournament:watch` ok (≤ TOURNAMENT_WATCH_ACK_BUDGET). `me` is null for a viewer who is not a participant. */
export const TournamentWatchOk = z.object({
  ok: z.literal(true),
  standingsVersion: nonNeg(),
  liveCount: nonNeg(),
  topBoard: TopBoardView.nullable(),
  me: WatchMe.nullable(),
});
export type TournamentWatchOk = z.infer<typeof TournamentWatchOk>;

export const TournamentEmptyOk = z.object({ ok: z.literal(true) });
export type TournamentEmptyOk = z.infer<typeof TournamentEmptyOk>;

/** `tournament:find_match` ok: the pool entry's `since` (a second tab gets the same value). */
export const TournamentFindMatchOk = z.object({ ok: z.literal(true), since: EpochMs });
export type TournamentFindMatchOk = z.infer<typeof TournamentFindMatchOk>;

/** Per-command limits on top of P2's shared bucket (§7.6): watch 10 / 10 s, find_match 1 / 2 s. */
export const TOURNAMENT_WATCH_RATE = { limit: 10, windowMs: 10_000 } as const;
export const TOURNAMENT_FIND_MATCH_RATE = { limit: 1, windowMs: 2_000 } as const;
/** When the last socket of a searcher leaves, the pool keeps the entry this long (§7.6; `TOURNAMENT_POOL_GRACE_MS`). */
export const TOURNAMENT_POOL_GRACE_MS_DEFAULT = 10_000;
/** The match card counts down this long before the client navigates to the game (§5.4 `autoNavAt`). */
export const TOURNAMENT_MATCHED_NAV_MS = 5_000;

// ── Events (server → client) ────────────────────────────────────────────────────────────────────────────────────────
/** Both players' user rooms after INT-10 created the game. */
export const TournamentPairedEvent = z.object({
  slug: Slug,
  gameRef: Ref,
  color: Color,
  opponent: PersonLite,
  positionLabel: z.string().max(80),
  /** Server time the study phase may begin (the match card's countdown). */
  studyStartsAt: EpochMs,
  at,
});
export type TournamentPairedEvent = z.infer<typeof TournamentPairedEvent>;

export const SEARCH_ENDED_REASONS = ["ended", "cancelled", "removed", "moved", "maintenance"] as const;
export type SearchEndedReason = (typeof SEARCH_ENDED_REASONS)[number];

/** The searcher's user room: the search stopped (arena closed or cancelled, a failed check, a newer search, maintenance). */
export const TournamentSearchEndedEvent = z.object({ slug: Slug, reason: z.enum(SEARCH_ENDED_REASONS), at });
export type TournamentSearchEndedEvent = z.infer<typeof TournamentSearchEndedEvent>;

/** Every participant's user room at T−5 min (the socket's timer, D12-10). `name` is the tournament's public name. */
export const TournamentStartingSoonEvent = z.object({
  slug: Slug,
  name: z.string().max(100),
  startsAt: EpochMs,
  at,
});
export type TournamentStartingSoonEvent = z.infer<typeof TournamentStartingSoonEvent>;

/** Room; from the web after TOU-4a commits (WS-3). `joinOrder` lets the socket mirror order its buffer (§8.5). */
export const TournamentPlayerJoinedEvent = z.object({
  slug: Slug,
  player: PersonLite,
  count: nonNeg().max(TOURNAMENT_MAX_PLAYERS_CEILING),
  seed: z.number().int().min(1),
  joinOrder: z.number().int().min(1),
  at,
});
export type TournamentPlayerJoinedEvent = z.infer<typeof TournamentPlayerJoinedEvent>;

/** Room; from the web after TOU-4b commits. */
export const TournamentPlayerLeftEvent = z.object({
  slug: Slug,
  playerRef: Ref,
  count: nonNeg().max(TOURNAMENT_MAX_PLAYERS_CEILING),
  at,
});
export type TournamentPlayerLeftEvent = z.infer<typeof TournamentPlayerLeftEvent>;

export const TournamentStartedEvent = z.object({
  slug: Slug,
  startedAt: EpochMs,
  endsAt: EpochMs,
  lateJoinUntil: EpochMs,
  at,
});
export type TournamentStartedEvent = z.infer<typeof TournamentStartedEvent>;

export const TOURNAMENT_UPDATED_FIELDS = ["name", "startsAt", "cap", "positions", "visibility"] as const;

/** Room; an admin edit (WS-7) or a scheduler delay (`delayed: true`, the start moved by 10 min). */
export const TournamentUpdatedEvent = z.object({
  slug: Slug,
  fields: z.array(z.enum(TOURNAMENT_UPDATED_FIELDS)).max(TOURNAMENT_UPDATED_FIELDS.length),
  startsAt: EpochMs.optional(),
  delayed: z.boolean().optional(),
  at,
});
export type TournamentUpdatedEvent = z.infer<typeof TournamentUpdatedEvent>;

export const TournamentGameStartedEvent = z.object({
  slug: Slug,
  gameRef: Ref,
  whiteRef: Ref,
  blackRef: Ref,
  liveCount: nonNeg(),
  at,
});
export type TournamentGameStartedEvent = z.infer<typeof TournamentGameStartedEvent>;

export const TournamentGameEndedEvent = z.object({ slug: Slug, gameRef: Ref, liveCount: nonNeg(), at });
export type TournamentGameEndedEvent = z.infer<typeof TournamentGameEndedEvent>;

/**
 * Room; after each scoring finish, in `version` order (§8.5). `rows` are the ≤ 2 changed players with the mirror's
 * ranks (`prevRank` set); the client's versioned reducer applies N+1 after N and refetches with `minVersion` on a gap.
 */
export const TournamentStandingsDeltaEvent = z.object({
  slug: Slug,
  version: z.number().int().min(1),
  of: nonNeg(),
  rows: z.array(StandingRow).min(1).max(2),
  at,
});
export type TournamentStandingsDeltaEvent = z.infer<typeof TournamentStandingsDeltaEvent>;

/** Room; ≤ 1 per second per tournament with a trailing emit (§8.12). */
export const TournamentTopBoardEvent = z.object({ ...TopBoardView.shape, slug: Slug, liveCount: nonNeg(), at });
export type TournamentTopBoardEvent = z.infer<typeof TournamentTopBoardEvent>;

/** Room; at `endsAt − 120 s`, or at once after a host or admin ends the arena (TOU-9b). */
export const TournamentEndingSoonEvent = z.object({ slug: Slug, endsAt: EpochMs, at });
export type TournamentEndingSoonEvent = z.infer<typeof TournamentEndingSoonEvent>;

/** Room; after INT-11b finalized (navigate to the results). */
export const TournamentEndedEvent = z.object({ slug: Slug, finalVersion: nonNeg(), at });
export type TournamentEndedEvent = z.infer<typeof TournamentEndedEvent>;

export const TOURNAMENT_CANCEL_REASONS = ["not_enough_players", "admin", "stale"] as const;
export type TournamentCancelReason = (typeof TOURNAMENT_CANCEL_REASONS)[number];

/**
 * Room + the searchers' user rooms. `reason` is a code, never the admin's free text (that stays in
 * `tournaments."cancelledReason"`, which the snapshot shows).
 */
export const TournamentCancelledEvent = z.object({ slug: Slug, reason: z.enum(TOURNAMENT_CANCEL_REASONS), at });
export type TournamentCancelledEvent = z.infer<typeof TournamentCancelledEvent>;

/** The events the socket server emits itself (registry.ts `TOURNAMENT_EVENT_SPECS`). */
export const TOURNAMENT_EVENTS = {
  "tournament:paired": TournamentPairedEvent,
  "tournament:search_ended": TournamentSearchEndedEvent,
  "tournament:starting_soon": TournamentStartingSoonEvent,
  "tournament:started": TournamentStartedEvent,
  "tournament:updated": TournamentUpdatedEvent,
  "tournament:game_started": TournamentGameStartedEvent,
  "tournament:game_ended": TournamentGameEndedEvent,
  "tournament:standings_delta": TournamentStandingsDeltaEvent,
  "tournament:top_board": TournamentTopBoardEvent,
  "tournament:ending_soon": TournamentEndingSoonEvent,
  "tournament:ended": TournamentEndedEvent,
  "tournament:cancelled": TournamentCancelledEvent,
} as const;
export type TournamentEventName = keyof typeof TOURNAMENT_EVENTS;

/** The two events the web emits through `/internal/emit` (registry.ts `EMIT_EVENTS`; kid `web` only). */
export const TOURNAMENT_EMIT_EVENTS = {
  "tournament:player_joined": TournamentPlayerJoinedEvent,
  "tournament:player_left": TournamentPlayerLeftEvent,
} as const;
export type TournamentEmitEventName = keyof typeof TOURNAMENT_EMIT_EVENTS;

/** All fourteen, by wire name. */
export const ALL_TOURNAMENT_EVENTS = { ...TOURNAMENT_EVENTS, ...TOURNAMENT_EMIT_EVENTS } as const;
export type AnyTournamentEventName = keyof typeof ALL_TOURNAMENT_EVENTS;
export type TournamentEventPayload<N extends AnyTournamentEventName> = z.output<(typeof ALL_TOURNAMENT_EVENTS)[N]>;

/**
 * Serialised size budgets in bytes (§7.7 budget column; asserted by test/size.test.ts). Measured, not guessed, with the
 * worst realistic fixtures (fixtures/tournament.ts `worst`: 25-character refs, 13-digit epoch ms, a 60-character slug,
 * 40-character names, P9's 176-character Clerk avatar URL) and kept tight (≥ 90 % used), so a payload that grows
 * fails. The plan's numbers did not count the `at` every payload carries (§7.7) nor avatar URLs: with the boards'
 * typical values (22-character slug, 20-character names, no avatar) ten events still fit them (see
 * TOURNAMENT_EVENT_PLAN_BUDGETS); `paired`, `game_started`, `standings_delta` and `top_board` do not (plan
 * clarification, P12-B hand-back). User-room events gain `useq` on delivery (not counted, as for P3-P10).
 */
export const TOURNAMENT_EVENT_BUDGETS: Readonly<Record<AnyTournamentEventName, number>> = {
  "tournament:paired": 640,
  "tournament:search_ended": 120,
  "tournament:starting_soon": 192,
  "tournament:player_joined": 512,
  "tournament:player_left": 152,
  "tournament:started": 176,
  "tournament:updated": 160,
  "tournament:game_started": 240,
  "tournament:game_ended": 152,
  "tournament:standings_delta": 1_024,
  "tournament:top_board": 1_152,
  "tournament:ending_soon": 120,
  "tournament:ended": 120,
  "tournament:cancelled": 128,
};

/** The plan's §7.7 budgets, which the typical fixtures meet except for the four events named above. */
export const TOURNAMENT_EVENT_PLAN_BUDGETS: Readonly<Record<AnyTournamentEventName, number>> = {
  "tournament:paired": 300,
  "tournament:search_ended": 120,
  "tournament:starting_soon": 160,
  "tournament:player_joined": 260,
  "tournament:player_left": 120,
  "tournament:started": 140,
  "tournament:updated": 160,
  "tournament:game_started": 160,
  "tournament:game_ended": 120,
  "tournament:standings_delta": 450,
  "tournament:top_board": 350,
  "tournament:ending_soon": 100,
  "tournament:ended": 100,
  "tournament:cancelled": 140,
};

/**
 * The `tournament:watch` ack (a command ack, named exception like P9's `queue:join`). §9.4 says ≤ 600 B; the ack holds
 * a whole TopBoardView (two people), so a typical one is ≈ 730 B and the worst (two avatar URLs) ≈ 1.1 KB.
 */
export const TOURNAMENT_WATCH_ACK_BUDGET = 1_152;

/**
 * P2's `game:result` carries the tournament block only on tournament games (`tournament: null` elsewhere, so P2's and
 * P9's 288 B hold for every other game). A rated tournament result with both sides' points, fire and rank is measured
 * against this named exception.
 */
export const TOURNAMENT_GAME_RESULT_BUDGET = 448;
