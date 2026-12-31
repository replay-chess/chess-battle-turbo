// Design fixtures for the hub (board V3PlayHub `L`: the five practice positions, and a legend pool for the position of
// the day). Used by `/dev/ui/play/hub` and the unit tests only; the real page reads Postgres through the P8 seam.
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import type { PositionCard } from "@/lib/play/legend-play";

const card = (slug: string, white: string, black: string, event: string, year: number, fen: string, theme: string): PositionCard => {
  const sideToMove = fen.split(" ")[1] === "b" ? "b" : "w";
  return {
    slug,
    white,
    black,
    event,
    year,
    fen,
    sideToMove,
    heroSide: sideToMove,
    themes: [theme],
    blurb: null,
    tc: { initialSeconds: 300, incrementSeconds: 3 },
    label: `${white} vs ${black}, ${event} ${year}. ${sideToMove === "w" ? "White" : "Black"} to move.`,
    availableFrom: null,
  };
};

export const HUB_DEMO_POSITIONS: PositionCard[] = [
  card("opera-game-1858", "Paul Morphy", "Brunswick & Isouard", "Paris", 1858, "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", "attack"),
  card("kasparov-topalov-1999", "Garry Kasparov", "Veselin Topalov", "Wijk aan Zee", 1999, "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24", "sacrifice"),
  card("byrne-fischer-1956", "Donald Byrne", "Bobby Fischer", "New York", 1956, "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17", "sacrifice"),
  card("immortal-game-1851", "Adolf Anderssen", "Lionel Kieseritzky", "London", 1851, "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18", "attack"),
  card("topalov-shirov-1998", "Veselin Topalov", "Alexei Shirov", "Linares", 1998, "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47", "endgame"),
];

/** A worst-case row for the stress variant (the longest names the list must ellipsise). */
export const HUB_STRESS_POSITION: PositionCard = card(
  "stress-longest-names",
  "Maximiliana Kowalska-Wiśniewska",
  "Bartholomew Featherstonehaugh-Cholmondeley",
  "Reykjavík International Open",
  2024,
  "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
  "positional-squeeze",
);

/** Three balanced positions (the minimum pool): the position of the day is one of them. */
export const HUB_DEMO_POOL: LegendPoolEntry[] = HUB_DEMO_POSITIONS.slice(0, 3).map((p, i) => ({
  slug: p.slug,
  fen: p.fen,
  name: `${p.white} vs ${p.black}`,
  event: p.event,
  year: p.year,
  sideToMove: p.sideToMove,
  afterLabel: null,
  startPly: 19 + i * 10,
  header: `${p.white} vs ${p.black}, ${p.event} ${p.year}`,
  prefixSan: [],
  prefixStartMoveNo: 1,
  legendSide: p.heroSide,
  balanceCp: [40, -90, 120][i]!,
}));
