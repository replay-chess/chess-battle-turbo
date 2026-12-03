// Fixture DTOs for the profile's design states on `/dev/ui/account/profile?state=` (phase-10 plan §4.0 "Demo routes")
// and for unit tests of pure functions. Every user-visible state is ALSO reached from Postgres rows in the e2e specs
// (p10-profile / p10-rival personas); these exist for the states real data cannot reach on demand (online presence
// with a spectatable game, the upload phases, a save failure). The names and games mirror the boards
// (DR/V4Profile*.dc.html): knightowl_88 vs martin_k, the Opera Game.
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { MilestonesData, PlayerPublic, PlayerStatsDTO, PlayerViewer } from "@repo/contracts/http/players";
import type { MyProfile } from "@repo/contracts/http/profile";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

const FENS = [
  "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17",
  "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19",
  "r3k2r/1p3p2/1np2pb1/p2p3p/3P1b1P/2NBP1P1/PP1K1P2/R6R w kq - 0 16",
];

function row(i: number, over: Partial<GameRowDTO> = {}): GameRowDTO {
  const results = ["win", "loss", "loss", "win", "draw", "win"] as const;
  const opps = ["martin_k", "tal_fan_77", "pawnstorm22", "e4_enjoyer", "kingside_kate", "rook_lift"];
  return {
    ref: `cdemo${String(i).padStart(20, "0")}`,
    color: i % 2 === 0 ? "w" : "b",
    result: results[i % results.length]!,
    opponent: { name: opps[i % opps.length]!, rating: 1150 + ((i * 37) % 120), kind: "member" },
    headline: i % 3 === 0 ? "Mate like Morphy on move 17" : i % 3 === 1 ? "Missed Rxf5 · move 19" : null,
    opening: { eco: "C41", name: "Philidor Defense" },
    positionTitle: i === 0 ? "Opera Game position · 1858" : null,
    tc: { label: "Blitz 5+3", timeClass: "blitz" },
    playedAt: iso(NOW - i * DAY),
    playedAtLabel: i === 0 ? "Today" : i === 1 ? "Yesterday" : `Nov ${30 - i}`,
    ratingDelta: [8, -6, -7, 5, 0, 4][i % 6]!,
    source: "replay",
    finalFen: FENS[i % FENS.length]!,
    analysisStatus: "done",
    momentsCount: 2,
    accuracy: 78,
    hasComparison: false,
    ...over,
  };
}

export const DEMO_GAMES: GameRowDTO[] = Array.from({ length: 24 }, (_, i) => row(i));

function stress(name: string, on: boolean): string {
  return on ? "Alexandrina Konstantina".slice(0, 24) : name;
}

export function demoPublic(opts: { stress?: boolean; own?: boolean; newUser?: boolean; notLinked?: boolean; privateAccess?: boolean } = {}): PlayerPublic {
  const newUser = opts.newUser === true;
  const points: [number, number][] = Array.from({ length: 40 }, (_, i) => [Math.floor((NOW - (89 - i * 2.2) * DAY) / 1000), 1146 + Math.round(Math.sin(i / 4) * 30 + i * 1.2)]);
  const body: PlayerPublic = {
    player: {
      username: opts.own ? "knightowl_88" : "martin_k",
      displayName: stress(opts.own ? "knightowl_88" : "martin_k", Boolean(opts.stress)),
      initials: opts.own ? "KO" : "MK",
      avatarUrl: null,
      headline: newUser ? null : { label: "Blitz", rating: 1184 },
      bio: "Attacking chess, mostly blitz. Learning the Sicilian.",
      countryCode: "IN",
      joinedAt: iso(Date.UTC(2024, 7, 12)),
      visibility: opts.privateAccess ? "private" : "public",
      ratings: newUser ? {} : { blitz: { rating: 1184, peak: 1231, games: 312, provisional: false }, rapid: { rating: 1320, peak: 1340, games: 64, provisional: false } },
      gamesTotal: newUser ? 0 : opts.stress ? 41_200 : 412,
      linked: opts.notLinked || newUser ? [] : [{ provider: "chesscom", username: "knightowl_88", rating: 1179 }],
      ref: opts.own ? "cdemoownref00000000000000" : "cdemorivalref000000000000",
    },
    access: "full",
    overview: {
      defaultPool: "blitz",
      ratingHistory: newUser
        ? null
        : { pool: "blitz", points, first: points[0]![1], last: points[points.length - 1]![1], peak: 1231, peakAt: iso(NOW - 12 * DAY), delta: 38, aria: "blitz rating over 90 days, from 1146 to 1184, peak 1231" },
      recentGames: newUser ? [] : DEMO_GAMES.slice(0, 6),
      strengths: newUser || !opts.own ? null : { costsMost: "loose pieces in the middlegame", clock: "your blunder rate triples.", strength: "you convert won endgames.", href: "/train/weakness" },
      strengthsProgress: { analysed: newUser ? 0 : 42, needed: 20 },
      milestones: newUser ? [] : DEMO_MILESTONES.achieved.slice(0, 4),
    },
    states: { newUser, notLinked: Boolean(opts.notLinked) || newUser },
  };
  if (opts.privateAccess) return { ...body, access: "limited", player: { ...body.player, bio: null, gamesTotal: null }, overview: null };
  return body;
}

export const DEMO_MILESTONES: MilestonesData = {
  achieved: [
    { kind: "MATE_LIKE_LEGEND", key: "morphy", title: "Mate like Morphy", detail: "Opera Game position, move 17", fen: FENS[0]!, href: null, progress: 1, target: 1, achievedAt: iso(NOW - 2 * DAY) },
    { kind: "RATING_PEAK", key: "blitz", title: "New blitz peak 1231", detail: null, fen: null, href: null, progress: 1, target: 1, achievedAt: iso(NOW - 12 * DAY) },
    { kind: "FIRST_REVIEW", key: "", title: "First review", detail: null, fen: null, href: null, progress: 1, target: 1, achievedAt: iso(NOW - 80 * DAY) },
  ],
  next: [
    { kind: "REVIEWS_100", key: "", title: "100 reviewed games", detail: null, fen: null, href: null, progress: 42, target: 100, achievedAt: null },
    { kind: "STREAK_7", key: "", title: "7-day training streak", detail: null, fen: null, href: null, progress: 4, target: 7, achievedAt: null },
  ],
};

export const DEMO_STATS: PlayerStatsDTO = {
  pool: "blitz",
  window: "90d",
  games: 148,
  wins: 71,
  draws: 12,
  losses: 65,
  statLine: "martin_k is strongest in the endgame (82 vs 76 for similar players).",
  phases: { opening: { you: 84.2, band: 83, analysed: 120 }, middlegame: { you: 71.5, band: 74, analysed: 118 }, endgame: { you: 82, band: 76, analysed: 64 } },
  band: { lo: 1100, hi: 1300, label: "players rated 1100–1300" },
  pendingAnalysis: 3,
  highlights: {
    highest: { rating: 1231, at: iso(NOW - 12 * DAY) },
    bestWin: { opponent: "pawnstorm22", rating: 1302, gameRef: DEMO_GAMES[3]!.ref, title: "Opera Game", at: iso(NOW - 6 * DAY) },
    bestStreak: { n: 6, from: iso(NOW - 20 * DAY), to: iso(NOW - 18 * DAY) },
    avgOpponent: 1191,
  },
  byColour: { whiteScorePct: 58, blackScorePct: 41 },
  enough: true,
};

export function demoViewer(opts: { blocked?: boolean; limited?: boolean } = {}): PlayerViewer {
  return {
    relation: "member",
    access: opts.limited ? "limited" : "full",
    canChallenge: !opts.blocked,
    blocked: Boolean(opts.blocked),
    presenceTicket: null,
    h2h: opts.limited
      ? null
      : {
          w: 3,
          d: 1,
          l: 2,
          recent: DEMO_GAMES.slice(0, 3).map((g) => ({ gameRef: g.ref, playedAt: g.playedAt })),
          last: { gameRef: DEMO_GAMES[0]!.ref, summary: "Last game today: you won the Opera Game position", playedAt: DEMO_GAMES[0]!.playedAt, href: `/review/${DEMO_GAMES[0]!.ref}` },
        },
  };
}

export function demoMyProfile(over: Partial<MyProfile> = {}): MyProfile {
  return {
    username: "knightowl_88",
    displayName: "Knight Owl",
    initials: "KO",
    bio: "Attacking chess, mostly blitz.",
    countryCode: "IN",
    visibility: "public",
    avatarUrl: null,
    headlineRating: "Blitz 1184",
    usernameChangeableAt: null,
    ...over,
  };
}
