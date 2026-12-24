// Typed fixtures of the P12 player boards (phase-12 plan §4.16): the boards' TT (tournaments) and PL (players) arrays,
// the join list, the results games, and the top board, as contract DTOs. Used by the demo route
// (`/dev/ui/tournaments`) for states real data reaches only briefly, and by the unit tests of pure functions. Every
// user-visible state is also reachable from rows in Postgres (P12-A2's seed through C2's API); these never replace
// that. Times are relative to `DEMO_NOW` (a fixed instant, so screenshots never move); labels are formatted in UTC.
import type {
  InviteData,
  MyResultRow,
  MyResults,
  MyTournamentState,
  MyTournamentsData,
  ParticipantRow,
  PersonLite,
  PositionView,
  ResultsData,
  StandingRow,
  TopBoardView,
  TournamentCard,
  TournamentDetail,
  TournamentSnapshot,
} from "@repo/contracts/http/tournaments";

/** Friday 30 Oct 2026, 18:41:18 UTC: the live arena has 18:42 left, the Fischer Cup's lobby is open. */
export const DEMO_NOW = Date.UTC(2026, 9, 30, 18, 41, 18);
export const DEMO_TZ = "UTC";
const MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString();

// ── People (board PL: initials, name, rating, points, games, fire) ─────────────────────────────────────────────────

const PL: [string, string, number, number, number, boolean][] = [
  ["VB", "vera_b", 1250, 19, 8, true],
  ["HG", "hypermodern_g", 1230, 16, 7, false],
  ["KO", "knightowl_88", 1184, 14, 6, false],
  ["MK", "martin_k", 1212, 13, 7, false],
  ["LN", "lucena_now", 1192, 12, 6, true],
  ["OS", "opposite_sq", 1198, 10, 6, false],
  ["TF", "tal_fan_77", 1203, 9, 5, false],
  ["EE", "e4_enjoyer", 1166, 8, 6, false],
  ["BB", "bishop_pair_bob", 1178, 7, 5, false],
  ["PS", "pawnstorm22", 1221, 6, 4, false],
  ["KR", "knightrider", 1150, 5, 5, false],
  ["GW", "gm_wannabe", 1240, 4, 3, false],
];
/** More club names for the bigger fields (24 live, 31 finished, the 230-row virtualisation stress). */
const EXTRA = [
  "rook_lift", "zugzwang_z", "caro_kann_kim", "fianchetto_f", "outpost_olga", "pinned_pete", "skewer_sam", "luft_lars",
  "hanging_pawn", "sicilian_sue", "berlin_wall", "king_walk_ken", "open_file_ola", "two_bishops", "smothered_sid",
  "en_passant_eve", "x_ray_xavi", "minority_max", "isolani_ida",
];

export const ME_NAME = "knightowl_88";

/** A deterministic 25-character cuid-shaped ref for a fixture name. */
export function fixtureRef(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
  const base = (h.toString(36) + name.replace(/[^a-z0-9]/g, "")).padEnd(22, "0").slice(0, 22);
  return `cm${base}x`.slice(0, 25);
}

export function fixturePerson(name: string, rating: number | null = 1200, opts: { deleted?: boolean } = {}): PersonLite {
  if (opts.deleted) return { ref: null, username: null, displayName: "Deleted player", initials: "DP", avatarUrl: null, rating: null };
  const parts = name.split(/[_\d]+/).filter(Boolean);
  const initials = (parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : name.slice(0, 2)).toUpperCase();
  return { ref: fixtureRef(name), username: name, displayName: name, initials, avatarUrl: null, rating };
}

export const ME = fixturePerson(ME_NAME, 1184);

// ── Positions and tournaments (board TT) ───────────────────────────────────────────────────────────────────────────

const pos = (order: number, label: string, fen: string, note: string | null = null): PositionView => ({
  order,
  label,
  fen,
  sideToMove: fen.split(" ")[1] === "b" ? "b" : "w",
  note,
});

export const DEMO_POSITIONS = {
  opera: pos(0, "Opera Game, Paris 1858", "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", "Morphy’s position after 9…b5."),
  fischer: pos(
    0,
    "Byrne vs Fischer, New York 1956",
    "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17",
    "Black to move after 16.Bc5. Fischer played 17…Be6!!, giving up his queen.",
  ),
  tal: pos(0, "Tal’s sacrifices, 1957–1961", "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18"),
  shirov: pos(0, "Topalov vs Shirov, 1998", "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47", "The most famous bishop move: 47…Bh3!!"),
  kasparov: pos(0, "Kasparov vs Topalov, 1999", "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24", "White to move: 24.Rxd4!!"),
} as const;

const blitz53 = { initialSeconds: 300, incrementSeconds: 3, label: "Blitz 5+3", pool: "blitz" } as const;
const blitz32 = { initialSeconds: 180, incrementSeconds: 2, label: "Blitz 3+2", pool: "blitz" } as const;
const blitz30 = { initialSeconds: 180, incrementSeconds: 0, label: "Blitz 3+0", pool: "blitz" } as const;
const rapid100 = { initialSeconds: 600, incrementSeconds: 0, label: "Rapid 10+0", pool: "rapid" } as const;
const SCORING = { win: 2, draw: 1, fire: true } as const;

function avatars(names: string[]): PersonLite[] {
  return names.map((n) => fixturePerson(n, PL.find((p) => p[1] === n)?.[2] ?? 1200));
}

type CardSeed = Omit<TournamentCard, "ref" | "scoring" | "topAvatars" | "positionsCount" | "liveGames"> & {
  positionsCount?: number;
  liveGames?: number;
};
function card(c: CardSeed): TournamentCard {
  return {
    ref: fixtureRef(`t-${c.slug}`),
    scoring: SCORING,
    topAvatars: avatars(["vera_b", "hypermodern_g", "martin_k", "lucena_now", "opposite_sq"]).slice(0, Math.min(5, c.players)),
    positionsCount: c.positionsCount ?? 1,
    liveGames: c.liveGames ?? 0,
    ...c,
  };
}

/** The live arena started at 18:00 and ends at 19:00: 18:42 left at DEMO_NOW. */
const operaStart = Date.UTC(2026, 9, 30, 18, 0);
export const DEMO_CARDS = {
  opera: card({
    slug: "friday-opera-arena-k7m",
    name: "Friday Opera Arena",
    description: "Arena: play as many games as you can in 60 minutes. Every game starts from Morphy’s position after 9…b5.",
    clock: blitz53,
    durationMinutes: 60,
    source: DEMO_POSITIONS.opera,
    players: 24,
    cap: 64,
    liveGames: 9,
    phase: "live",
    startsAt: at(operaStart),
    lobbyOpensAt: at(operaStart - 60 * MIN),
    endsAt: at(operaStart + 60 * MIN),
    lateJoinUntil: at(operaStart + 50 * MIN),
    finishedAt: null,
    visibility: "public",
  }),
  fischer: card({
    slug: "sunday-fischer-cup-7q2",
    name: "Sunday Fischer Cup",
    description: "Five Fischer positions, one per round of the arena. Black to move in the Game of the Century.",
    clock: blitz53,
    durationMinutes: 60,
    source: DEMO_POSITIONS.fischer,
    positionsCount: 5,
    players: 18,
    cap: 32,
    phase: "lobby",
    startsAt: at(DEMO_NOW + 18 * MIN + 42_000),
    lobbyOpensAt: at(DEMO_NOW - 41 * MIN - 18_000),
    endsAt: null,
    lateJoinUntil: null,
    finishedAt: null,
    visibility: "public",
  }),
  tal: card({
    slug: "tal-attack-night-x4p",
    name: "Tal Attack Night",
    description: "Sharp attacking positions from Tal’s best years. A 30-minute arena.",
    clock: blitz32,
    durationMinutes: 30,
    source: DEMO_POSITIONS.tal,
    positionsCount: 3,
    players: 9,
    cap: 48,
    phase: "upcoming",
    startsAt: at(Date.UTC(2026, 10, 7, 20, 0)),
    lobbyOpensAt: at(Date.UTC(2026, 10, 7, 19, 0)),
    endsAt: null,
    lateJoinUntil: null,
    finishedAt: null,
    visibility: "public",
  }),
  shirov: card({
    slug: "endgame-evening-bh3-r2d",
    name: "Endgame Evening: …Bh3!!",
    description: "One endgame, many tries. Can you hold or convert the most famous bishop move?",
    clock: rapid100,
    durationMinutes: 60,
    source: DEMO_POSITIONS.shirov,
    players: 4,
    cap: 24,
    phase: "upcoming",
    startsAt: at(Date.UTC(2026, 10, 10, 19, 30)),
    lobbyOpensAt: at(Date.UTC(2026, 10, 10, 18, 30)),
    endsAt: null,
    lateJoinUntil: null,
    finishedAt: null,
    visibility: "public",
  }),
  kasparov: card({
    slug: "october-kasparov-open-9fw",
    name: "October Kasparov Open",
    description: "You finished 3rd of 31 with 11 points.",
    clock: blitz53,
    durationMinutes: 60,
    source: DEMO_POSITIONS.kasparov,
    players: 31,
    cap: 64,
    phase: "finished",
    startsAt: at(Date.UTC(2026, 9, 25, 18, 0)),
    lobbyOpensAt: at(Date.UTC(2026, 9, 25, 17, 0)),
    endsAt: at(Date.UTC(2026, 9, 25, 19, 0)),
    lateJoinUntil: at(Date.UTC(2026, 9, 25, 18, 50)),
    finishedAt: at(Date.UTC(2026, 9, 25, 19, 9)),
    visibility: "public",
  }),
  morphy: card({
    slug: "morphy-blitz-12-h3n",
    name: "Morphy Blitz #12",
    description: "You did not play in this one.",
    clock: blitz30,
    durationMinutes: 30,
    source: DEMO_POSITIONS.opera,
    players: 22,
    cap: 32,
    phase: "finished",
    startsAt: at(Date.UTC(2026, 9, 18, 18, 0)),
    lobbyOpensAt: at(Date.UTC(2026, 9, 18, 17, 0)),
    endsAt: at(Date.UTC(2026, 9, 18, 18, 30)),
    lateJoinUntil: at(Date.UTC(2026, 9, 18, 18, 20)),
    finishedAt: at(Date.UTC(2026, 9, 18, 18, 36)),
    visibility: "public",
  }),
} as const;

/** TOU-1 pages per tab, as the server orders them (live and upcoming by start, finished newest first). */
export function demoList(tab: "live" | "upcoming" | "finished"): TournamentCard[] {
  const all = Object.values(DEMO_CARDS);
  const byTab = all.filter((c) => (tab === "live" ? c.phase === "live" : tab === "finished" ? c.phase === "finished" : c.phase === "upcoming" || c.phase === "lobby"));
  return byTab.sort((a, b) => (tab === "finished" ? Date.parse(b.startsAt) - Date.parse(a.startsAt) : Date.parse(a.startsAt) - Date.parse(b.startsAt)));
}

export const DEMO_COUNTS = { live: demoList("live").length, upcoming: demoList("upcoming").length, finished: demoList("finished").length };

/** TOU-13: the viewer is in the live arena, the Fischer Cup and the Kasparov Open. */
export const DEMO_MINE: MyTournamentsData = {
  items: [
    { slug: DEMO_CARDS.opera.slug, phase: "live", rank: 3, score: 14, card: null },
    { slug: DEMO_CARDS.fischer.slug, phase: "lobby", rank: null, score: 0, card: null },
    { slug: DEMO_CARDS.kasparov.slug, phase: "finished", rank: 3, score: 11, card: null },
  ],
};

// ── Snapshots (TOU-2) ──────────────────────────────────────────────────────────────────────────────────────────────

function detail(c: TournamentCard, extra: Partial<TournamentDetail>): TournamentDetail {
  return {
    ...c,
    host: fixturePerson("vera_b", 1250),
    positions: [c.source],
    startedAt: null,
    cancelledReason: null,
    ...extra,
  };
}

export const FISCHER_POSITIONS: PositionView[] = [
  DEMO_POSITIONS.fischer,
  pos(1, "Fischer vs Spassky, Reykjavik 1972", "r1bq1rk1/pp2bppp/2n1pn2/2pp4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 8"),
  pos(2, "Fischer vs Taimanov, Vancouver 1971", "8/8/2b5/1p6/1P1kB3/8/5K2/8 w - - 0 60"),
  pos(3, "Fischer vs Myagmarsuren, Sousse 1967", "r1bq1rk1/1p1nbppp/p2p1n2/4p3/4P3/2NB1N1P/PPP2PP1/R1BQR1K1 w - - 0 11"),
  pos(4, "Fischer vs Benko, New York 1963", "r1b2rk1/pp2ppbp/1qnp1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 0 9"),
];

export function snapshotFixture(phase: "lobby" | "upcoming" | "live" | "finishing" = "live"): TournamentSnapshot {
  if (phase === "lobby" || phase === "upcoming") {
    const c = DEMO_CARDS.fischer;
    return {
      tournament: detail({ ...c, phase }, { positions: FISCHER_POSITIONS }),
      standingsVersion: 0,
      topBoardHint: null,
      serverNow: DEMO_NOW,
    };
  }
  const c = DEMO_CARDS.opera;
  const t = detail({ ...c, phase }, { startedAt: c.startsAt });
  return { tournament: t, standingsVersion: 117, topBoardHint: demoTopBoard(), serverNow: DEMO_NOW };
}

// ── Standings (TOU-6) and the top board ────────────────────────────────────────────────────────────────────────────

function standingRow(rank: number, name: string, rating: number, score: number, games: number, fire: boolean): StandingRow {
  const d = score % 2;
  const w = Math.min(Math.max(0, games - d), (score - d) / 2);
  const l = Math.max(0, games - w - d);
  return { rank, prevRank: null, player: fixturePerson(name, rating), games, score, w, d, l, streak: fire ? 2 : name === ME_NAME ? 1 : 0, fire };
}

/** The live field: the board's 12 plus club players down to 24 (or `n` for the stress fixture). */
export function demoStandings(n = 24): StandingRow[] {
  const field: [string, number, number, number, boolean][] = PL.map(([, name, rating, pts, games, fire]) => [name, rating, pts, games, fire]);
  for (let i = 0; field.length < n; i++) {
    const name = i < EXTRA.length ? EXTRA[i]! : `club_player_${i - EXTRA.length + 1}`;
    field.push([name, 1100 + ((i * 37) % 160), Math.max(0, 3 - Math.floor(i / 6)), 2 + (i % 4), false]);
  }
  field.sort((a, b) => b[2] - a[2] || a[3] - b[3]);
  return field.slice(0, n).map(([name, rating, pts, games, fire], i) => standingRow(i + 1, name, rating, pts, games, fire));
}

export function demoTopBoard(): TopBoardView {
  return {
    gameRef: fixtureRef("game-top-board"),
    moveNo: 10,
    fen: "r1b2rk1/pp1nqppp/2p1p3/3pP3/2PP4/2N2N2/PP3PPP/R2QKB1R b KQ - 0 10",
    lastMove: ["e4", "e5"],
    clocks: { w: 221_000, b: 222_000, run: "b", at: DEMO_NOW },
    white: { ...fixturePerson("vera_b", 1250), rank: 1, score: 19, fire: true },
    black: { ...fixturePerson("hypermodern_g", 1230), rank: 2, score: 16, fire: false },
    gamesPlayed: { w: 8, b: 7 },
  };
}

// ── The viewer (TOU-7) ─────────────────────────────────────────────────────────────────────────────────────────────

const myLiveRow = (): StandingRow => demoStandings().find((r) => r.player.username === ME_NAME)!;

export function demoMe(kind: "participant" | "host" | "not_participant" | "in_game", phase: "lobby" | "live" = "live"): MyTournamentState {
  const inviteUrl = "https://playchess.tech/join-tournament/7Q2KX9MD";
  if (kind === "not_participant") {
    return { participant: false, isHost: false, canLeave: false, seed: null, of: phase === "lobby" ? 18 : 24, row: null, state: "not_participant", currentGameRef: null, inviteUrl: null, accessCode: null, entitled: true };
  }
  return {
    participant: true,
    isHost: kind === "host",
    canLeave: phase === "lobby",
    seed: phase === "lobby" ? 9 : 4,
    of: phase === "lobby" ? 18 : 24,
    row: phase === "live" ? myLiveRow() : null,
    state: kind === "in_game" ? "in_game" : "idle",
    currentGameRef: kind === "in_game" ? fixtureRef("game-opposite-sq") : null,
    inviteUrl,
    accessCode: null,
    entitled: true,
  };
}

// ── Lobby participants (TOU-3), with the board's "just joined" stream ──────────────────────────────────────────────

export const JUST_JOINED = ["tal_fan_77", "pawnstorm22", "e4_enjoyer"] as const;

export function demoParticipants(opts: { withMe: boolean; n?: number } = { withMe: true }): ParticipantRow[] {
  const names = PL.map((p) => p[1]).filter((n) => n !== ME_NAME);
  const all = [...names, ...EXTRA];
  for (let i = 1; all.length < (opts.n ?? 17); i++) all.push(`club_player_${i}`);
  const people = all.slice(0, opts.n ?? 17).map((n, i) => ({ n, rating: PL.find((p) => p[1] === n)?.[2] ?? 1100 + ((i * 41) % 180) }));
  if (opts.withMe) people.push({ n: ME_NAME, rating: 1184 });
  people.sort((a, b) => b.rating - a.rating);
  return people.map((p, i) => ({
    player: fixturePerson(p.n, p.rating),
    seed: i + 1,
    joinedAt: at(DEMO_NOW - (people.length - i) * 3 * MIN),
    tags: p.n === "vera_b" ? ["host"] : [],
  }));
}

// ── Results (TOU-11, TOU-11m) ──────────────────────────────────────────────────────────────────────────────────────

/** The Kasparov Open's final standings: vera_b 21, lucena_now 17, the viewer 11 (31 players). */
export function demoFinalStandings(): StandingRow[] {
  const top: [string, number, number, number][] = [
    ["vera_b", 1250, 21, 9],
    ["lucena_now", 1192, 17, 8],
    [ME_NAME, 1184, 11, 6],
  ];
  const rest = demoStandings(31)
    .filter((r) => !top.some((t) => t[0] === r.player.username))
    .map((r) => [r.player.username!, r.player.rating ?? 1200, Math.min(10, r.score), r.games] as [string, number, number, number])
    .sort((a, b) => b[2] - a[2] || a[3] - b[3]);
  return [...top, ...rest].map(([name, rating, score, games], i) => standingRow(i + 1, name, rating, score, games, false));
}

export function demoResults(): ResultsData {
  const standings = demoFinalStandings();
  const c = DEMO_CARDS.kasparov;
  return {
    tournament: { slug: c.slug, name: c.name, finishedAt: c.finishedAt!, clock: c.clock, players: standings.length },
    podium: standings.slice(0, 3),
    standings,
  };
}

/** The viewer's six games: W W W(on fire, +4) L D W = 11 points (the server's scoring, not the board's sample). */
const MINE: ["win" | "loss" | "draw", string, string, number, boolean][] = [
  ["win", "tal_fan_77", "Found Rxd4 like Kasparov", 2, false],
  ["win", "e4_enjoyer", "Won the queen on move 31", 2, false],
  ["win", "knightrider", "Mate on move 29", 4, true],
  ["loss", "vera_b", "Missed …Qd6 defence", 0, false],
  ["draw", "martin_k", "Repetition, move 34", 1, false],
  ["win", "pawnstorm22", "Clean game", 2, false],
];

export function demoMyResults(state: "default" | "no_games" | "pending" = "default"): MyResults {
  if (state === "no_games") {
    return { played: false, rank: 31, of: 31, score: 0, games: 0, w: 0, d: 0, l: 0, ratingDelta: null, bestGame: null, coachMoments: null, pendingAnalyses: 0, rows: [] };
  }
  const rows: MyResultRow[] = MINE.map(([result, opp, note, points, fire], i) => ({
    gameRef: fixtureRef(`kasparov-game-${i}`),
    result,
    opponent: fixturePerson(opp, PL.find((p) => p[1] === opp)?.[2] ?? 1200),
    note,
    points,
    fire,
    playedAt: at(Date.UTC(2026, 9, 25, 18, 4 + i * 9)),
  }));
  return {
    played: true,
    rank: 3,
    of: 31,
    score: 11,
    games: 6,
    w: 4,
    d: 1,
    l: 1,
    ratingDelta: 11,
    bestGame: { gameRef: rows[0]!.gameRef, headline: "Rxd4", opponent: rows[0]!.opponent },
    coachMoments: state === "pending" ? null : 3,
    pendingAnalyses: state === "pending" ? 2 : 0,
    rows,
  };
}

// ── The invite (TOU-12) ────────────────────────────────────────────────────────────────────────────────────────────

export function demoInvite(opts: { joinState?: InviteData["joinState"]; startsInMs?: number; players?: number } = {}): InviteData {
  const c = DEMO_CARDS.fischer;
  const startsAt = DEMO_NOW + (opts.startsInMs ?? 2 * 3_600_000 + 14 * MIN + 5_000);
  const phase = opts.joinState === "closed" || opts.joinState === "late_entry" ? "live" : startsAt - DEMO_NOW <= 60 * MIN ? "lobby" : "upcoming";
  const live = phase === "live";
  const started = DEMO_NOW - 12 * MIN;
  return {
    tournament: {
      ...c,
      phase,
      players: opts.players ?? c.players,
      startsAt: at(live ? started : startsAt),
      lobbyOpensAt: at((live ? started : startsAt) - 60 * MIN),
      endsAt: live ? at(started + 60 * MIN) : null,
      lateJoinUntil: live ? at(opts.joinState === "closed" ? DEMO_NOW - MIN : started + 50 * MIN) : null,
    },
    format: "arena",
    inviter: fixturePerson("vera_b", 1250),
    joinState: opts.joinState ?? "open",
    serverNow: DEMO_NOW,
  };
}
