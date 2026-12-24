// The member's games: which source game, against whom, when, and how the rating moved. Newest first.
import { replayUci, type Replay } from "@repo/chess-analysis/replay";
import { headerLeft } from "@repo/game-core/rules/describe";
import { timeClassOf } from "@repo/game-core/rules/timeClass";
import { DEFAULT_GAME_RATING, updateAfterGame, type RatingState } from "@repo/game-core/rating";
import { openingOf } from "./openings";
import { ME, PEOPLE, type Person } from "./people";
import { poolGame, type PoolGame } from "./pool";
import { must, refOf, utc } from "./util";

export type Source = "replay" | "chesscom" | "lichess";
export type Mode = "online" | "friend" | "bot" | "legend_bot" | "tournament" | "imported";
export type Pool = "bullet" | "blitz" | "rapid";
export type EndMethod = "checkmate" | "resignation" | "timeout" | "stalemate" | "threefold" | "agreement" | "abandoned";

export type LegendInfo = {
  slug: string;
  /** "<White> vs <Black>", full names. */
  title: string;
  white: string;
  black: string;
  whiteShort: string;
  blackShort: string;
  event: string;
  year: number;
  eco: string | null;
  opening: string | null;
};

export type LibGame = {
  key: string;
  ref: string;
  source: Source;
  mode: Mode;
  pool: PoolGame;
  replay: Replay;
  you: "w" | "b";
  opponent: { name: string; rating: number | null; person: Person | null; botElo: number | null };
  playedAt: string;
  result: "win" | "loss" | "draw";
  method: EndMethod;
  timed: boolean;
  timeClass: "bullet" | "blitz" | "rapid" | "classical" | "untimed";
  opening: { eco: string; name: string } | null;
  legend: LegendInfo | null;
  tournament: string | null;
  rated: boolean;
  rating: { pool: Pool; before: number; after: number; opponentBefore: number; opponentAfter: number; provisional: boolean } | null;
  /** The member's rating shown on the board (provider rating for imported games). */
  yourRating: number | null;
  status: "done" | "running" | "queued" | "failed" | "none" | "skipped";
};

export const LEGENDS: Record<"opera" | "fischer" | "shirov" | "kasparov" | "immortal", LegendInfo> = {
  opera: { slug: "opera-game", title: "Paul Morphy vs Duke Karl of Brunswick and Count Isouard", white: "Paul Morphy", black: "Duke Karl of Brunswick and Count Isouard", whiteShort: "Morphy", blackShort: "Duke Karl", event: "Paris Opera", year: 1858, eco: "C41", opening: "Philidor Defense" },
  fischer: { slug: "byrne-fischer-1956", title: "Donald Byrne vs Bobby Fischer", white: "Donald Byrne", black: "Bobby Fischer", whiteShort: "Byrne", blackShort: "Fischer", event: "Rosenwald Memorial, New York", year: 1956, eco: "D92", opening: "Grünfeld Defense" },
  shirov: { slug: "topalov-shirov-1998", title: "Veselin Topalov vs Alexei Shirov", white: "Veselin Topalov", black: "Alexei Shirov", whiteShort: "Topalov", blackShort: "Shirov", event: "Linares", year: 1998, eco: "D85", opening: "Grünfeld Defense" },
  kasparov: { slug: "kasparov-topalov-1999", title: "Garry Kasparov vs Veselin Topalov", white: "Garry Kasparov", black: "Veselin Topalov", whiteShort: "Kasparov", blackShort: "Topalov", event: "Wijk aan Zee", year: 1999, eco: "B07", opening: "Pirc Defense" },
  immortal: { slug: "anderssen-kieseritzky-1851", title: "Adolf Anderssen vs Lionel Kieseritzky", white: "Adolf Anderssen", black: "Lionel Kieseritzky", whiteShort: "Anderssen", blackShort: "Kieseritzky", event: "London", year: 1851, eco: "C33", opening: "King's Gambit Accepted" },
};

type Row = {
  id: string;
  mode: Mode;
  vs: Person | string | number;
  at: string;
  source?: Source;
  rating?: [yours: number, theirs: number];
  legend?: LegendInfo;
  tournament?: string;
  rated?: boolean;
  untimed?: boolean;
  key?: string;
  status?: LibGame["status"];
};

const P = PEOPLE;

// ReplayChess games. `rated` games move the member's rating (Glicko-2, the server's own function).
const REPLAY: Row[] = [
  { id: "design", mode: "online", vs: P.tal, at: "2026-12-24T16:12", rated: true },
  { id: "1200:RAPID#03", mode: "friend", vs: P.vera, at: "2026-12-23T20:41", rated: false },
  { id: "opera", mode: "legend_bot", vs: 1400, at: "2026-12-23T08:20", legend: LEGENDS.opera },
  { id: "arena-1", mode: "tournament", vs: P.pawn, at: "2026-12-22T19:52", tournament: "midwinter-opera-arena", rated: true },
  { id: "arena-4", mode: "tournament", vs: P.lucena, at: "2026-12-22T19:38", tournament: "midwinter-opera-arena", rated: true },
  { id: "arena-3", mode: "tournament", vs: P.enjoyer, at: "2026-12-22T19:21", tournament: "midwinter-opera-arena", rated: true },
  { id: "arena-2", mode: "tournament", vs: P.martin, at: "2026-12-22T19:06", tournament: "midwinter-opera-arena", rated: true },
  { id: "fischer", mode: "legend_bot", vs: 1600, at: "2026-12-21T21:05", legend: LEGENDS.fischer },
  { id: "1200:BLITZ#04", mode: "online", vs: P.hyper, at: "2026-12-21T18:32", rated: true },
  { id: "opera-left", mode: "legend_bot", vs: 1400, at: "2026-12-20T09:15", legend: LEGENDS.opera, status: "none" },
  { id: "1500:BLITZ#19", mode: "online", vs: P.opposite, at: "2026-12-19T19:44", rated: true },
  { id: "1200:RAPID#01", mode: "friend", vs: P.quiet, at: "2026-12-18T20:03", rated: true },
  { id: "arena-6", mode: "tournament", vs: P.rider, at: "2026-12-15T20:27", tournament: "kasparov-night", rated: true },
  { id: "1200:RAPID#02", mode: "online", vs: P.rook, at: "2026-12-14T17:20", rated: true },
  { id: "1500:BLITZ#27", mode: "friend", vs: P.zug, at: "2026-12-12T21:12", rated: false },
  { id: "1200:RAPID#04", mode: "online", vs: P.wannabe, at: "2026-12-10T19:31", rated: true },
  { id: "1200:BLITZ#03", mode: "online", vs: P.pawn, at: "2026-12-08T18:48", rated: true },
  { id: "arena-5", mode: "tournament", vs: P.bishop, at: "2026-12-06T20:14", tournament: "game-of-the-century-cup", rated: true },
  { id: "arena-7", mode: "legend_bot", vs: 1400, at: "2026-12-05T21:40", legend: LEGENDS.shirov },
  { id: "1200:RAPID#05", mode: "bot", vs: 1200, at: "2026-12-03T08:05", untimed: true },
  { id: "1200:RAPID#06", mode: "bot", vs: 1400, at: "2026-12-01T22:10", untimed: true },
];

const CHESSCOM: Row[] = [
  { id: "1500:RAPID#08", mode: "imported", vs: "caro_kann_carl", at: "2026-12-22T12:40", rating: [1184, 1171] },
  { id: "1500:RAPID#13", mode: "imported", vs: "fried_liver_fan", at: "2026-12-20T14:12", rating: [1176, 1190] },
  { id: "1500:RAPID#09", mode: "imported", vs: "philidor_phil", at: "2026-12-17T21:33", rating: [1184, 1168] },
  { id: "1200:BLITZ#02", mode: "imported", vs: "blunderwagon", at: "2026-12-16T18:09", rating: [1032, 1045] },
  { id: "1500:RAPID#07", mode: "imported", vs: "budapest_gambler", at: "2026-12-13T16:54", rating: [1176, 1153] },
  { id: "1200:BULLET#03", mode: "imported", vs: "taimanov_tina", at: "2026-12-11T23:02", rating: [871, 880] },
  { id: "1500:RAPID#06", mode: "imported", vs: "queens_gambit_kid", at: "2026-12-09T19:27", rating: [1169, 1182] },
  { id: "1500:RAPID#18", mode: "imported", vs: "giuoco_gio", at: "2026-12-07T15:41", rating: [1177, 1160] },
  { id: "1200:BLITZ#05", mode: "imported", vs: "st_george_dragon", at: "2026-12-04T20:55", rating: [1039, 1051] },
  { id: "1200:BULLET#18", mode: "imported", vs: "alapin_al", at: "2026-12-02T22:48", rating: [863, 859] },
  { id: "1500:RAPID#16", mode: "imported", vs: "two_knights_tom", at: "2026-11-29T17:15", rating: [1170, 1186] },
  { id: "1500:RAPID#14", mode: "imported", vs: "pirc_pirate", at: "2026-11-27T21:08", rating: [1178, 1159] },
  { id: "1500:BLITZ#20", mode: "imported", vs: "borg_attacks", at: "2026-11-24T19:36", rating: [1047, 1062] },
  { id: "1500:RAPID#10", mode: "imported", vs: "smith_morra_maya", at: "2026-11-21T18:22", rating: [1171, 1188] },
  { id: "1200:BULLET#09", mode: "imported", vs: "cochrane_kit", at: "2026-11-18T23:17", rating: [856, 842] },
  { id: "1500:RAPID#03", mode: "imported", vs: "slav_sasha", at: "2026-11-14T20:44", rating: [1163, 1174] },
  { id: "1200:BLITZ#09", mode: "imported", vs: "a3_andrea", at: "2026-11-10T18:58", rating: [1054, 1066], status: "none" },
  { id: "1500:RAPID#12", mode: "imported", vs: "zukertort_zed", at: "2026-11-05T17:30", rating: [1171, 1192] },
  { id: "1200:BULLET#07", mode: "imported", vs: "bullet_betty", at: "2026-11-03T23:40", rating: [849, 866] },
];

const LICHESS: Row[] = [
  { id: "1500:BLITZ#31", mode: "imported", vs: "kings_gambit_kim", at: "2026-12-19T22:18", rating: [1402, 1391] },
  { id: "1500:BLITZ#08", mode: "imported", vs: "scandi_sven", at: "2026-12-14T22:51", rating: [1396, 1378] },
  { id: "1500:BLITZ#22", mode: "imported", vs: "evans_eva", at: "2026-12-10T22:07", rating: [1404, 1417] },
  { id: "1500:BLITZ#35", mode: "imported", vs: "short_system", at: "2026-12-04T22:26", rating: [1397, 1385] },
  { id: "1500:BLITZ#11", mode: "imported", vs: "london_larry", at: "2026-11-28T22:39", rating: [1390, 1399] },
  { id: "1500:BLITZ#01", mode: "imported", vs: "caro_cara", at: "2026-11-22T22:14", rating: [1383, 1372] },
  { id: "1500:BLITZ#32", mode: "imported", vs: "exchange_ed", at: "2026-11-16T22:55", rating: [1376, 1380] },
  { id: "1500:BLITZ#14", mode: "imported", vs: "apocalypse_abe", at: "2026-11-08T22:03", rating: [1369, 1361] },
];

/** Games whose review is not there: the newest import is still being graded, one failed, one is too short to grade. */
const PENDING: Row[] = [
  { id: "1500:BLITZ#32", key: "pending-running", mode: "imported", source: "chesscom", vs: "endgame_ellie", at: "2026-12-24T14:52", rating: [1041, 1038], status: "running" },
  { id: "1500:RAPID#16", key: "pending-queued", mode: "imported", source: "chesscom", vs: "hedgehog_hal", at: "2026-12-24T14:20", rating: [1184, 1197], status: "queued" },
  { id: "1200:BULLET#07", key: "pending-failed", mode: "online", vs: P.rider, at: "2026-12-23T22:14", rated: true, status: "failed" },
  { id: "short", key: "short", mode: "online", vs: P.bishop, at: "2026-12-16T19:58", rated: false, status: "skipped" },
];

function resultFor(pool: PoolGame, you: "w" | "b"): LibGame["result"] {
  if (pool.result === "1/2-1/2") return "draw";
  return (pool.result === "1-0") === (you === "w") ? "win" : "loss";
}

function methodOf(pool: PoolGame, replay: Replay): EndMethod {
  if (replay.final.checkmate) return "checkmate";
  if (replay.final.stalemate) return "stalemate";
  if (replay.final.threefold) return "threefold";
  if (pool.term === "Time forfeit") return "timeout";
  return pool.result === "1/2-1/2" ? "agreement" : "resignation";
}

function base(row: Row, source: Source): LibGame {
  const pool = poolGame(row.id);
  const replay = replayUci(pool.startFen, pool.moves);
  const timed = pool.initialSec > 0 && !row.untimed;
  const person = typeof row.vs === "object" ? row.vs : null;
  const botElo = typeof row.vs === "number" ? row.vs : null;
  const you = pool.side;
  const legend = row.legend ?? null;
  const name = person
    ? person.username
    : legend
      ? you === "w"
        ? legend.black
        : legend.white
      : botElo
        ? `Engine ${botElo}`
        : String(row.vs);
  return {
    key: row.key ?? row.id,
    ref: refOf(`game:${row.key ?? row.id}`),
    source,
    mode: row.mode,
    pool,
    replay,
    you,
    opponent: { name, rating: row.rating?.[1] ?? botElo, person, botElo },
    playedAt: utc(row.at),
    result: resultFor(pool, you),
    method: methodOf(pool, replay),
    timed,
    timeClass: timed ? (timeClassOf({ initialSeconds: pool.initialSec, incrementSeconds: pool.incSec }).toLowerCase() as LibGame["timeClass"]) : "untimed",
    opening: legend?.eco && legend.opening ? { eco: legend.eco, name: legend.opening } : pool.startPly === 0 ? openingOf(replay.fens) : arenaOpening(pool),
    legend,
    tournament: row.tournament ?? null,
    rated: row.rated ?? false,
    rating: null,
    yourRating: row.rating?.[0] ?? null,
    status: row.status ?? "done",
  };
}

/** A game from a famous position keeps that game's opening. */
function arenaOpening(pool: PoolGame): { eco: string; name: string } | null {
  const l = pool.startFen.startsWith("rn2kb1r") ? LEGENDS.opera : pool.startFen.startsWith("r3r1k1") ? LEGENDS.fischer : pool.startFen.startsWith("b2r3r") ? LEGENDS.kasparov : null;
  return l?.eco && l.opening ? { eco: l.eco, name: l.opening } : null;
}

export type RatingPoint = { pool: Pool; at: string; rating: number; ref: string };
export type PoolState = RatingState & { peakAt: string };

const seeds: Record<Pool, number> = { bullet: 890, blitz: 1052, rapid: 1184 };
export const ratingState: Record<Pool, PoolState> = Object.fromEntries(
  (Object.keys(seeds) as Pool[]).map((p) => [p, { ...DEFAULT_GAME_RATING, rating: seeds[p], rd: 78, peak: seeds[p], games: 31, peakAt: "2026-11-28T10:00:00.000Z" }]),
) as unknown as Record<Pool, PoolState>;
export const ratingPoints: RatingPoint[] = [];

function rate(games: LibGame[]): void {
  const mine = games.filter((g) => g.source === "replay").sort((a, b) => a.playedAt.localeCompare(b.playedAt));
  for (const g of mine) {
    const pool = g.timeClass === "rapid" || g.timeClass === "blitz" || g.timeClass === "bullet" ? g.timeClass : null;
    if (!pool) continue;
    const state = ratingState[pool];
    const before = Math.round(state.rating);
    g.yourRating = before;
    const person = g.opponent.person;
    if (!person) continue;
    // The opponent's rating on the day: near today's, a few points off so that the list looks lived in.
    const theirs = person[pool] - ((g.replay.uci.length * 7) % 19) + 6;
    g.opponent.rating = theirs;
    if (!g.rated) continue;
    const score = g.result === "win" ? 1 : g.result === "loss" ? 0 : 0.5;
    const next = updateAfterGame(state, { rating: theirs, rd: 90 }, score);
    const opp = updateAfterGame({ ...DEFAULT_GAME_RATING, rating: theirs, rd: 90, games: 60 }, { rating: state.rating, rd: state.rd }, (1 - score) as 0 | 0.5 | 1);
    g.rating = { pool, before, after: next.after, opponentBefore: theirs, opponentAfter: opp.after, provisional: next.provisional };
    ratingState[pool] = { rating: next.rating, rd: next.rd, vol: next.vol, games: next.games, peak: next.peak, peakAt: next.peakChanged ? g.playedAt : state.peakAt } as PoolState;
    ratingPoints.push({ pool, at: g.playedAt, rating: next.after, ref: g.ref });
  }
}

const all = [
  ...PENDING.map((r) => base(r, r.source ?? "replay")),
  ...REPLAY.map((r) => base(r, "replay")),
  ...CHESSCOM.map((r) => base(r, "chesscom")),
  ...LICHESS.map((r) => base(r, "lichess")),
].sort((a, b) => b.playedAt.localeCompare(a.playedAt));
rate(all);

export const LIBRARY: readonly LibGame[] = all;
export const HERO: LibGame = must(all.find((g) => g.key === "design"));
export const gameByKey = (key: string): LibGame => must(all.find((g) => g.key === key), `game ${key}`);

export function headerLeftOf(g: LibGame): string {
  if (g.legend) return headerLeft({ kind: "legend", white: g.legend.white, black: g.legend.black, year: g.legend.year }).slice(0, 160);
  const l = Object.values(LEGENDS).find((x) => g.tournament && g.opening?.eco === x.eco);
  return l ? `${l.white} vs ${l.black} ${l.year}`.slice(0, 160) : "";
}

export const yourName = ME.username;
