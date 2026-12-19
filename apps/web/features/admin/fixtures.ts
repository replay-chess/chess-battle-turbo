// Design-state fixtures for `/dev/ui/admin` (phase-12 plan §4.16; boards V4Admin, V4AdminPositions, V4AdminLegends):
// the boards' numbers and rows as typed data. Demo routes only; every real state is reached from Postgres rows in the
// e2e specs. Client-safe.
import type { ActivityRow, AdminHealth, AdminLegendRow, AdminMetrics, AdminPositionRow, AdminTournamentRow, ReportRow } from "@repo/contracts/http/admin";

const AT = "2026-11-02T12:41:00.000Z";
const ref = (n: number) => `cdemo${String(n).padStart(20, "0")}`;

export const DEMO_METRICS: AdminMetrics = {
  users: { total: 104, week: 6 },
  games: { total: 378, today: 41 },
  members: { active: 23, pastDue: 2 },
  positions: { total: 3641, drafts: 12 },
  legends: { total: 51, needPortraits: 3 },
  tournaments: { total: 18, live: 1, upcoming: 3 },
  asOf: AT,
};

export const DEMO_HEALTH: AdminHealth = {
  socket: { status: "healthy", gamesLive: 9, sockets: 31, loopLagP99Ms: 12, outboxOldestMs: 0, tournamentsActive: 1, checkedAt: AT },
  analysis: { status: "normal", medianWaitSec: 8, queued: 2, oldestJobAgeSec: 11, checkedAt: AT },
};

const at = (hhmm: string) => `2026-11-02T${hhmm}:00.000Z`;
export const DEMO_ACTIVITY: ActivityRow[] = [
  { at: at("12:41"), kind: "tournament", message: "Friday Opera Arena started · 24 players", href: "/t/friday-opera-arena-k3m" },
  { at: at("12:30"), kind: "billing", message: "Payment failed for knightowl_88 · retrying", href: null },
  { at: at("11:58"), kind: "positions", message: "“Topalov vs Shirov, move 47” published", href: "/admin/positions" },
  { at: at("11:20"), kind: "users", message: "New sign-up from /legends/positions/kasparov-topalov-1999", href: null },
  { at: at("10:05"), kind: "legends", message: "Mikhail Tal bio edited", href: "/admin/legends" },
  { at: at("09:12"), kind: "system", message: "Analysis queue back to normal (median 8 s)", href: null },
];

export const DEMO_KASPAROV_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
/** The board's `fen_invalid` FEN: rank 2 has 9 squares. */
export const DEMO_BROKEN_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4PP/1K1RR3 w - - 1 24";

const legend = (n: number, name: string, side: "w" | "b") => ({ ref: ref(n), slug: null, name, side });
export const DEMO_POSITIONS: AdminPositionRow[] = [
  { ref: ref(1), slug: "kasparov-topalov-1999", title: "Kasparov vs Topalov", event: "Wijk aan Zee", legend: legend(101, "Garry Kasparov", "w"), year: 1999, status: "published", fen: DEMO_KASPAROV_FEN, sideToMove: "w", blurb: "White to move. Find what the legend found.", version: 1 },
  { ref: ref(2), slug: "byrne-fischer-1956", title: "D. Byrne vs Fischer", event: "Rosenwald Memorial", legend: legend(102, "Bobby Fischer", "b"), year: 1956, status: "published", fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 0 17", sideToMove: "b", blurb: null, version: 1 },
  { ref: ref(3), slug: "opera-game", title: "Morphy vs Brunswick & Isouard", event: "Paris Opera", legend: legend(103, "Paul Morphy", "w"), year: 1858, status: "published", fen: "rn2kb1r/p3qppp/2p2n2/1N2p1B1/2B1P3/1Q6/PPP2PPP/R3K2R w KQkq - 0 10", sideToMove: "w", blurb: null, version: 1 },
  { ref: ref(4), slug: null, title: "Topalov vs Shirov, move 47", event: "Linares", legend: legend(104, "Alexei Shirov", "b"), year: 1998, status: "draft", fen: "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47", sideToMove: "b", blurb: null, version: 1 },
];

export const DEMO_LEGENDS: AdminLegendRow[] = [
  { ref: ref(101), slug: "garry-kasparov", name: "Garry Kasparov", era: "Modern Era", style: "Dynamic, deeply prepared attacking play", bio: "World champion 1985–2000.", positions: 12, profilePhotoUrl: null, portraitSource: null, portraitLicence: null, living: true, isVisible: true, version: 1 },
  { ref: ref(105), slug: "mikhail-tal", name: "Mikhail Tal", era: "Soviet Era", style: "Sacrificial attack", bio: "The Magician from Riga.", positions: 9, profilePhotoUrl: null, portraitSource: "https://commons.wikimedia.org/wiki/File:Mikhail_Tal_1982.jpg", portraitLicence: "public_domain", living: false, isVisible: true, version: 1 },
  { ref: ref(103), slug: "paul-morphy", name: "Paul Morphy", era: "Romantic Era", style: "Fast development and open lines", bio: "The pride and sorrow of chess.", positions: 7, profilePhotoUrl: null, portraitSource: null, portraitLicence: null, living: false, isVisible: true, version: 1 },
];

export const DEMO_REPORTS: ReportRow[] = [
  {
    ref: ref(201),
    targetType: "user",
    targetRef: ref(301),
    targetLabel: "spammer_1",
    reason: "abuse",
    note: "Sent insults in the post-game chat after every loss.",
    reporter: { ref: ref(302), username: "vera_b", displayName: "Vera B", initials: "VB", avatarUrl: null, rating: null },
    status: "open",
    createdAt: "2026-11-02T10:00:00.000Z",
  },
  {
    ref: ref(202),
    targetType: "position",
    targetRef: ref(4),
    targetLabel: "Topalov vs Shirov, move 47",
    reason: "wrong_solution",
    note: null,
    reporter: null,
    status: "open",
    createdAt: "2026-11-01T09:00:00.000Z",
  },
];

/** The demo route's screens and their states (`/dev/ui/admin?screen=&state=`). */
export const ADMIN_DEMO_STATES = {
  dashboard: ["default", "forbidden"],
  positions: ["default", "loading", "fen_invalid", "saving", "error"],
  legends: ["default", "loading", "saving", "error"],
  reports: ["default", "empty"],
  tournaments: ["default", "empty"],
  // V4AdminTournamentCreate (QA, visual baselines §12.3): the form from the plan's defaults; `validation` starts with the
  // four required fields empty, so Create shows the four errors with no request (client-side validation).
  create: ["default", "validation"],
} as const;

/** Board V4AdminTournaments `default` (P12-G2): the board's six rows, relative to the demo's fixed clock. */
export const DEMO_TOURNAMENTS_NOW = Date.parse("2026-10-31T12:00:00.000Z");
const demoTournament = (n: number, name: string, slug: string, phase: AdminTournamentRow["phase"], startsAt: string, players: number, cap: number, clockLabel: string): AdminTournamentRow => ({
  ref: ref(400 + n),
  slug,
  name,
  phase,
  startsAt,
  players,
  cap,
  clockLabel,
  visibility: "public",
  inviteUrl: `https://replay.example/t/${slug}`,
  version: 1_793_000_000_000,
});
export const DEMO_TOURNAMENTS: AdminTournamentRow[] = [
  demoTournament(1, "Friday Opera Arena", "friday-opera-arena", "live", "2026-10-31T19:00:00.000Z", 24, 64, "Blitz 5+3"),
  demoTournament(2, "Sunday Fischer Cup", "sunday-fischer-cup", "lobby", "2026-11-02T19:00:00.000Z", 18, 32, "Blitz 5+3"),
  demoTournament(3, "Tal Attack Night", "tal-attack-night", "scheduled", "2026-11-01T20:00:00.000Z", 9, 48, "Blitz 3+2"),
  demoTournament(4, "Endgame Evening: …Bh3!!", "endgame-evening", "scheduled", "2026-11-04T19:30:00.000Z", 4, 24, "Rapid 10+0"),
  demoTournament(5, "October Kasparov Open", "october-kasparov-open", "completed", "2026-10-25T18:00:00.000Z", 31, 64, "Blitz 5+3"),
  demoTournament(6, "Morphy Blitz #12", "morphy-blitz-12", "completed", "2026-10-18T18:00:00.000Z", 22, 32, "Blitz 3+0"),
];
