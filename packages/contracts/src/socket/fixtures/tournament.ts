// Typed P12 arena payloads (phase-12 plan §7.6, §7.7, §9.4) for the arena's demo states, the socket server's tests and
// the size tests. Realistic values, as P2 and P9 measure them: 25-character cuid refs, 13-digit epoch-ms times, the
// boards' 22-character slug ("Sunday Fischer Cup" + its 3-character suffix), 20-character display names, real FENs
// (the Opera Game start, a middlegame from it) and 4-digit ratings. `worst` fills every field to its longest realistic
// value: a 40-character name, a 176-character Clerk avatar URL (P9's measure) and a 60-character slug; the size tests'
// named exceptions are measured against it.
import type { CommandOk } from "../commands";
import type { PersonLite, StandingRow, TopBoardView } from "../../http/tournaments";
import type { AnyTournamentEventName, TournamentEventPayload } from "../tournament";
import { QUEUE_AVATAR_URL, QUEUE_LONG_NAME } from "./queue";

export const TOURNAMENT_T0 = 1_793_563_200_000;
export const TOURNAMENT_SLUG = "sunday-fischer-cup-7q2";
/** A 60-character slug (a long tournament name, slugified, plus the suffix). */
export const TOURNAMENT_LONG_SLUG = "spring-legends-weekend-arena-for-club-members-and-guests-k7m";
export const TOURNAMENT_NAME = "Sunday Fischer Cup";
export const TOURNAMENT_GAME_REF = "cm3p9q7m10005slzparena7kq";
export const WHITE_REF = "cm1a7s3c10003ls8dh2m7q5yt";
export const BLACK_REF = "cm2b8t4d20004mt9ei3n8r6zu";
export const TOURNAMENT_POSITION_LABEL = "Morphy vs Duke Karl, Paris 1858";
/** A middlegame of the Opera Game start (the top board's FEN). */
export const TOURNAMENT_TOP_FEN = "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17";

type Opts = { worst?: boolean };

export function personFixture(ref: string, opts: Opts = {}, rating = 1_847): PersonLite {
  return {
    ref,
    username: opts.worst ? "alexandra_konstantin" : "vera_bogdanova",
    displayName: opts.worst ? QUEUE_LONG_NAME : "Vera Bogdanova Smith",
    initials: "VB",
    avatarUrl: opts.worst ? QUEUE_AVATAR_URL : null,
    rating,
  };
}

export function standingRowFixture(rank: number, opts: Opts = {}): StandingRow {
  return {
    rank,
    prevRank: rank + 3,
    player: personFixture(rank % 2 ? WHITE_REF : BLACK_REF, opts, 2_013),
    games: 14,
    score: 23,
    w: 9,
    d: 3,
    l: 2,
    streak: 3,
    fire: true,
  };
}

export function topBoardFixture(opts: Opts = {}): TopBoardView {
  return {
    gameRef: TOURNAMENT_GAME_REF,
    moveNo: 17,
    fen: TOURNAMENT_TOP_FEN,
    lastMove: ["d1", "d8"],
    clocks: { w: 143_210, b: 98_402, run: "b", at: TOURNAMENT_T0 + 1_812_345 },
    white: { ...personFixture(WHITE_REF, opts, 2_013), rank: 1, score: 23, fire: true },
    black: { ...personFixture(BLACK_REF, opts, 1_958), rank: 12, score: 14, fire: false },
    gamesPlayed: { w: 14, b: 11 },
  };
}

/** One payload per event (the `worst` variant for the size tests' named exceptions). */
export function tournamentEventFixtures(opts: Opts = {}): { [N in AnyTournamentEventName]: TournamentEventPayload<N> } {
  const slug = opts.worst ? TOURNAMENT_LONG_SLUG : TOURNAMENT_SLUG;
  const at = TOURNAMENT_T0 + 1_812_345;
  return {
    "tournament:paired": {
      slug,
      gameRef: TOURNAMENT_GAME_REF,
      color: "w",
      opponent: personFixture(BLACK_REF, opts, 1_958),
      positionLabel: TOURNAMENT_POSITION_LABEL,
      studyStartsAt: at + 5_000,
      at,
    },
    "tournament:search_ended": { slug, reason: "maintenance", at },
    "tournament:starting_soon": { slug, name: opts.worst ? "Spring Legends Weekend Arena for Club Members and Guests" : TOURNAMENT_NAME, startsAt: at + 300_000, at },
    "tournament:player_joined": { slug, player: personFixture(WHITE_REF, opts), count: 31, seed: 31, joinOrder: 34, at },
    "tournament:player_left": { slug, playerRef: WHITE_REF, count: 30, at },
    "tournament:started": { slug, startedAt: at, endsAt: at + 3_600_000, lateJoinUntil: at + 3_000_000, at },
    "tournament:updated": { slug, fields: ["startsAt"], startsAt: at + 600_000, delayed: true, at },
    "tournament:game_started": { slug, gameRef: TOURNAMENT_GAME_REF, whiteRef: WHITE_REF, blackRef: BLACK_REF, liveCount: 12, at },
    "tournament:game_ended": { slug, gameRef: TOURNAMENT_GAME_REF, liveCount: 11, at },
    "tournament:standings_delta": { slug, version: 117, of: 31, rows: [standingRowFixture(1, opts), standingRowFixture(12, opts)], at },
    "tournament:top_board": { ...topBoardFixture(opts), slug, liveCount: 12, at },
    "tournament:ending_soon": { slug, endsAt: at + 120_000, at },
    "tournament:ended": { slug, finalVersion: 214, at },
    "tournament:cancelled": { slug, reason: "not_enough_players", at },
  };
}

/** The `tournament:watch` ack of a searching participant while a top game runs. */
export function tournamentWatchAckFixture(opts: Opts = {}): CommandOk<"tournament:watch"> {
  return {
    ok: true,
    standingsVersion: 117,
    liveCount: 12,
    topBoard: topBoardFixture(opts),
    me: { searching: { since: TOURNAMENT_T0 + 1_800_000 }, inGameRef: null },
  };
}
