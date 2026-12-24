// The public catalogue (legends, practice positions, openings, lessons), learning progress and the Play hub's
// positions. All history is public record; the games are replayed from their scores.
import { buildDrill, formatLine, pgnSans, replaySans, STANDARD_START_FEN } from "@repo/chess-training/opening/line";
import type { LegendCard, LegendDetail, OpeningDetail, OpeningCard, PositionCard, PositionDetail, LessonsData } from "@repo/contracts/http/catalog";
import type { LessonPayload, LessonProgressState as LessonProgress, LessonProgressSummary } from "@repo/contracts/http/learn";
import type { PlayHubData } from "@repo/contracts/http/play-hub";
import lessonFile from "../../../apps/web/content/lessons/morphy-opera-game.json";
import { LEGEND_PGN } from "./classics";
import { rating } from "./account";
import { bundled } from "./people";
import { LEGENDS, ratingState, type LegendInfo } from "./library";
import { OPENINGS } from "./openings";
import { must, NOW_MS, refOf } from "./util";

export const slugify = (s: string): string => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ── Practice positions ─────────────────────────────────────────────────────────────────────────────────────────
type Practice = { info: LegendInfo; name: string; sub: string; hero: "w" | "b"; heroSlug: string; theme: string; themeLabel: string; tc: [number, number]; blurb: string; label: string };
const PRACTICE: Practice[] = [
  { info: LEGENDS.opera, name: "The Opera Game", sub: "Morphy, Paris 1858", hero: "w", heroSlug: "paul-morphy", theme: "attack", themeLabel: "Attack", tc: [300, 3], blurb: "Morphy is two pieces ahead in development. Find the sacrifice that opens the king’s file.", label: "The Opera Game, move 10. White to move." },
  { info: LEGENDS.fischer, name: "The Game of the Century", sub: "Fischer, New York 1956", hero: "b", heroSlug: "bobby-fischer", theme: "sacrifice", themeLabel: "Sacrifice", tc: [300, 3], blurb: "White attacks the queen. A 13-year-old found something better than saving it.", label: "The Game of the Century, move 17. Black to move." },
  { info: LEGENDS.kasparov, name: "Kasparov’s Immortal", sub: "Kasparov, Wijk aan Zee 1999", hero: "w", heroSlug: "garry-kasparov", theme: "sacrifice", themeLabel: "Sacrifice", tc: [300, 3], blurb: "The black king stands on a7. One rook move starts the longest king hunt of modern chess.", label: "Kasparov’s Immortal, move 24. White to move." },
  { info: LEGENDS.immortal, name: "The Immortal Game", sub: "Anderssen, London 1851", hero: "w", heroSlug: "adolf-anderssen", theme: "attack", themeLabel: "Attack", tc: [600, 0], blurb: "Anderssen gives up both rooks and the queen, and mates with three minor pieces.", label: "The Immortal Game, move 18. White to move." },
  { info: LEGENDS.shirov, name: "Shirov’s Bishop", sub: "Shirov, Linares 1998", hero: "b", heroSlug: "alexei-shirov", theme: "endgame", themeLabel: "Endgame", tc: [180, 2], blurb: "Opposite-coloured bishops, and still Black wins. The quietest corner holds the move.", label: "Shirov’s Bishop, move 47. Black to move." },
];

const startOf = (p: Practice): { fen: string; prefix: string[]; startPly: number } => {
  const fen = POSITION_FEN[p.info.slug] as string;
  const pgn = must(LEGEND_PGN[p.info.slug]);
  const turn = fen.split(" ")[1] === "w" ? 0 : 1;
  const startPly = (Number(fen.split(" ")[5]) - 1) * 2 + turn;
  if (/\[FEN /.test(pgn)) return { fen, prefix: [], startPly };
  return { fen, prefix: pgnSans(pgn).slice(0, startPly), startPly };
};
const POSITION_FEN: Record<string, string> = {
  "opera-game": "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10",
  "byrne-fischer-1956": "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17",
  "kasparov-topalov-1999": "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
  "anderssen-kieseritzky-1851": "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18",
  "topalov-shirov-1998": "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47",
};

const PLAYER_SLUG: Record<string, string> = { "Paul Morphy": "paul-morphy", "Bobby Fischer": "bobby-fischer", "Garry Kasparov": "garry-kasparov", "Veselin Topalov": "veselin-topalov", "Alexei Shirov": "alexei-shirov", "Adolf Anderssen": "adolf-anderssen", "Lionel Kieseritzky": "", "Donald Byrne": "" };

export function positionCard(p: Practice): PositionCard {
  const fen = must(POSITION_FEN[p.info.slug]);
  return {
    slug: p.info.slug,
    title: p.name,
    white: p.info.white,
    black: p.info.black,
    event: p.info.event,
    year: p.info.year,
    fen,
    sideToMove: fen.split(" ")[1] as "w",
    heroSide: p.hero,
    themes: [p.theme],
    blurb: p.blurb,
    tc: { initialSeconds: p.tc[0], incrementSeconds: p.tc[1] },
    label: p.label,
    availableFrom: null,
  };
}
export const POSITIONS: PositionCard[] = PRACTICE.map(positionCard);
export const positionName = (slug: string): string => must(PRACTICE.find((p) => p.info.slug === slug)).name;

export function positionDetail(slug: string): PositionDetail {
  const p = must(PRACTICE.find((x) => x.info.slug === slug));
  const { prefix, startPly } = startOf(p);
  const side = (name: string) => {
    const s = PLAYER_SLUG[name];
    return s ? { slug: s, name, living: must(PEOPLE_OF_CHESS.find((l) => l.slug === s)).died === null } : null;
  };
  return {
    ...positionCard(p),
    round: null,
    ecoCode: p.info.eco,
    openingName: p.info.opening,
    legendRefs: { white: side(p.info.white), black: side(p.info.black) },
    prefixSans: prefix.join(" "),
    startPly,
    hasExplanation: false,
    articles: [],
  };
}

// ── Legends ────────────────────────────────────────────────────────────────────────────────────────────────────
type Era = "romantic" | "classical" | "soviet" | "modern";
type LegendSeed = { slug: string; name: string; born: number; died: number | null; era: Era; style: string; place: string; bio: string; themes: string[] };
const PEOPLE_OF_CHESS: LegendSeed[] = [
  { slug: "adolf-anderssen", name: "Adolf Anderssen", born: 1818, died: 1879, era: "romantic", style: "Sacrificial", place: "Breslau", bio: "German mathematics teacher who won London 1851, the first international tournament, and played the Immortal and the Evergreen Game.", themes: ["Attack", "Sacrifice"] },
  { slug: "paul-morphy", name: "Paul Morphy", born: 1837, died: 1884, era: "romantic", style: "Attacking", place: "New Orleans", bio: "American prodigy who beat Europe’s leading players in 1858 and showed how quickly development wins. The Opera Game is still the first model game most players see.", themes: ["Attack", "Development"] },
  { slug: "wilhelm-steinitz", name: "Wilhelm Steinitz", born: 1836, died: 1900, era: "classical", style: "Positional", place: "Prague", bio: "The first official World Champion (1886–1894). He taught that an attack needs an advantage first, and that small advantages add up.", themes: ["Defence"] },
  { slug: "emanuel-lasker", name: "Emanuel Lasker", born: 1868, died: 1941, era: "classical", style: "Practical", place: "Berlinchen", bio: "World Champion for 27 years (1894–1921), longer than anyone else. A fighter who looked for the move his opponent liked least.", themes: ["Endgame", "Defence"] },
  { slug: "jose-raul-capablanca", name: "José Raúl Capablanca", born: 1888, died: 1942, era: "classical", style: "Endgame", place: "Havana", bio: "World Champion from 1921 to 1927. His endgames look simple: every piece improves until the opponent has no good move left.", themes: ["Endgame"] },
  { slug: "alexander-alekhine", name: "Alexander Alekhine", born: 1892, died: 1946, era: "classical", style: "Attacking", place: "Moscow", bio: "World Champion from 1927 to 1935 and from 1937 to 1946, known for deep combinations that grow out of quiet positions.", themes: ["Attack"] },
  { slug: "mikhail-botvinnik", name: "Mikhail Botvinnik", born: 1911, died: 1995, era: "soviet", style: "Scientific", place: "Kuokkala", bio: "Three-time World Champion and the teacher of Karpov and Kasparov. He made preparation part of the game.", themes: ["Strategy"] },
  { slug: "mikhail-tal", name: "Mikhail Tal", born: 1936, died: 1992, era: "soviet", style: "Sacrificial", place: "Riga", bio: "World Champion at 23. The Magician from Riga took his opponents into positions where nobody could count every line.", themes: ["Sacrifice", "Attack"] },
  { slug: "bobby-fischer", name: "Bobby Fischer", born: 1943, died: 2008, era: "modern", style: "Precise", place: "Chicago", bio: "The 11th World Champion (1972–1975). He was 13 when he gave up his queen against Donald Byrne in the Game of the Century.", themes: ["Sacrifice", "Opening"] },
  { slug: "garry-kasparov", name: "Garry Kasparov", born: 1963, died: null, era: "modern", style: "Dynamic", place: "Baku", bio: "The 13th World Champion (1985–2000) and world number one for most of two decades. His game against Topalov in 1999 is his immortal.", themes: ["Sacrifice", "Attack"] },
  { slug: "alexei-shirov", name: "Alexei Shirov", born: 1972, died: null, era: "modern", style: "Tactical", place: "Riga", bio: "Riga-born grandmaster famed for daring sacrifices, including 47…Bh3 against Topalov in 1998.", themes: ["Endgame", "Sacrifice"] },
  { slug: "veselin-topalov", name: "Veselin Topalov", born: 1975, died: null, era: "modern", style: "Aggressive", place: "Ruse", bio: "FIDE World Champion in 2005, known for sharp, uncompromising play.", themes: ["Attack"] },
];

const lastName = (name: string): string => must(name.split(" ").at(-1));
export function legendCard(l: LegendSeed): LegendCard {
  const mine = PRACTICE.filter((p) => p.heroSlug === l.slug);
  return {
    slug: l.slug,
    ref: refOf(`legend:${l.slug}`),
    name: l.name,
    initials: l.name.split(" ").map((w) => w[0]).join("").slice(0, 2),
    years: l.died ? `${l.born}–${l.died}` : `b. ${l.born}`,
    living: l.died === null,
    eraKey: l.era,
    style: l.style,
    portrait: l.died === null ? null : { url96: bundled(`legend-${l.slug}`), url256: bundled(`legend-${l.slug}`), credit: "Public domain" },
    positionsCount: mine.length,
    lessonsCount: LESSONS.filter((x) => x.legend.slug === l.slug).length,
    playSlug: mine[0]?.info.slug ?? null,
  };
}

export function legendDetail(slug: string): LegendDetail {
  const l = must(PEOPLE_OF_CHESS.find((x) => x.slug === slug));
  return {
    card: legendCard(l),
    short: lastName(l.name).slice(0, 20),
    birthPlace: l.place,
    bio: l.bio,
    themes: l.themes,
    lessons: LESSONS.filter((x) => x.legend.slug === slug).map((x) => ({ slug: x.slug, title: x.title, sub: x.idea, fen: x.startFen, orient: x.orient })),
    positions: PRACTICE.filter((p) => p.heroSlug === slug).map((p) => ({ position: positionCard(p), title: p.name })),
    articles: [],
  };
}

// ── Lessons ────────────────────────────────────────────────────────────────────────────────────────────────────
type Step = { narration?: string; prompt?: string; hint?: string; correct?: string; badge?: string };
type LessonSeed = Omit<LessonPayload, "steps" | "startFen" | "legendIndex" | "contentVersion" | "durationSec"> & { pgn: string; notes: Record<number, Step>; minutes: number };

const operaNotes: Record<number, Step> = {};
for (const [ply, narration] of Object.entries(lessonFile.narration)) operaNotes[Number(ply)] = { narration };
for (const c of lessonFile.checkpoints) operaNotes[c.ply] = { ...operaNotes[c.ply], prompt: c.prompt, hint: c.hint, correct: c.correctText, badge: c.badge };

const SEEDS: LessonSeed[] = [
  {
    slug: lessonFile.slug, title: lessonFile.title, idea: lessonFile.idea, legend: { slug: "paul-morphy", short: "Morphy", name: "Paul Morphy" }, event: lessonFile.event, year: lessonFile.year,
    whiteName: lessonFile.whiteName, blackName: lessonFile.blackName, legendColor: "w", orient: "w", startPly: lessonFile.startPly, endPly: lessonFile.endPly, intro: lessonFile.intro, story: lessonFile.story, outro: lessonFile.outro,
    playItOut: { positionSlug: "opera-game", fromMove: 10 }, pgn: must(LEGEND_PGN["opera-game"]), notes: operaNotes, minutes: 6,
  },
  {
    slug: "anderssen-immortal-game", title: "The Immortal Game", idea: "Three pieces are enough to mate", legend: { slug: "adolf-anderssen", short: "Anderssen", name: "Adolf Anderssen" }, event: "London", year: 1851,
    whiteName: "Adolf Anderssen", blackName: "Lionel Kieseritzky", legendColor: "w", orient: "w", startPly: 38, endPly: 45,
    intro: "Anderssen has given up both rooks. Black is far ahead in material, but his queen stands on a1, far from his king.",
    story: "London, 1851. During a break in the first international tournament, Anderssen and Kieseritzky played a casual game that became the most famous of its century.",
    outro: "Be7 is mate. White gave up a bishop, two rooks and the queen, and the three pieces that were left did the work.",
    playItOut: { positionSlug: "anderssen-kieseritzky-1851", fromMove: 18 }, pgn: must(LEGEND_PGN["anderssen-kieseritzky-1851"]),
    notes: {
      39: { narration: "The king steps out of the check. White is two rooks down and threatens a mating attack." },
      40: { narration: "The knight guards c7, but the king is still alone." },
      41: { narration: "A knight check first. The king has only one square.", prompt: "Your turn. Which check did Anderssen start with?", hint: "The knight on f5 can take a pawn with check.", correct: "Correct: Nxg7+, and the king must go to d8.", badge: "best" },
      42: { narration: "Kd8 is the only legal move." },
      43: { prompt: "Your turn. The knight on g8 guards e7. What did Anderssen play?", hint: "Give up your strongest piece to pull that knight away.", correct: "Correct: Qf6+!! The knight must take, and e7 is free.", badge: "brilliant" },
      44: { narration: "Forced. The knight takes the queen and leaves e7 unguarded." },
      45: { prompt: "Your turn. Finish the game.", hint: "The bishop on d6 has one more step to make.", correct: "Correct: Be7 is mate. Two knights and a bishop cover every square around the king.", badge: "best" },
    },
    minutes: 4,
  },
  {
    slug: "shirov-bishop-h3", title: "The Bishop on h3", idea: "Give a piece to win a tempo", legend: { slug: "alexei-shirov", short: "Shirov", name: "Alexei Shirov" }, event: "Linares", year: 1998,
    whiteName: "Veselin Topalov", blackName: "Alexei Shirov", legendColor: "b", orient: "b", startPly: 93, endPly: 106,
    intro: "Black is two pawns up, but the bishops stand on opposite colours, and such endings are often drawn. The black king needs to reach e4 in time.",
    story: "Linares, 1998. Shirov needed one tempo for his king. He bought it with his last piece.",
    outro: "White resigned. The bishop cannot stop pawns on two sides of the board, and the black king supports both.",
    playItOut: { positionSlug: "topalov-shirov-1998", fromMove: 47 }, pgn: must(LEGEND_PGN["topalov-shirov-1998"]),
    notes: {
      94: { prompt: "Your turn. The white king wants to come to e3. How did Shirov win the race?", hint: "Put the bishop where the g-pawn must take it.", correct: "Correct: Bh3!! If White takes, his king needs one move longer. If he does not, the bishop attacks g2.", badge: "brilliant" },
      95: { narration: "White takes, and his king is one move late." },
      96: { narration: "The king takes the square the bishop left." },
      98: { narration: "Now the king supports the d-pawn, and White is one step too late." },
      100: { prompt: "Your turn. White took on f6. What now?", hint: "The passed pawns matter more than material.", correct: "Correct: d4. The pawn runs, and the king clears the way.", badge: "best" },
      102: { narration: "The king goes in front of the pawn." },
      104: { narration: "The king goes around the bishop." },
      106: { narration: "The king clears the way for the a-pawn. White has nothing left to try." },
    },
    minutes: 5,
  },
];

function lessonOf(s: LessonSeed): LessonPayload {
  const { pgn, notes, minutes: min, ...rest } = s;
  const customStart = /\[FEN "([^"]+)"\]/.exec(pgn)?.[1];
  const sans = pgnSans(customStart ? pgn.slice(pgn.lastIndexOf("]") + 1) : pgn);
  const plies = replaySans(sans, customStart ?? STANDARD_START_FEN);
  const offset = customStart ? s.startPly : 0;
  const steps: LessonPayload["steps"] = [];
  for (let ply = s.startPly + 1; ply <= s.endPly; ply++) {
    const p = must(plies[ply - offset - 1], `${s.slug} ply ${ply}`);
    const n = notes[ply];
    steps.push({ ply, san: p.san, uci: p.uci, fen: p.fen, narration: n?.narration ?? null, checkpoint: n?.prompt ? { prompt: n.prompt, hint: must(n.hint), correctText: must(n.correct), badge: must(n.badge), alsoAccept: [] } : null });
  }
  const siblings = SEEDS.filter((x) => x.legend.slug === s.legend.slug);
  return { ...rest, startFen: s.startPly - offset > 0 ? must(plies[s.startPly - offset - 1]).fen : (customStart ?? STANDARD_START_FEN), steps, durationSec: min * 60, contentVersion: 1, legendIndex: { order: siblings.indexOf(s) + 1, total: siblings.length } };
}
export const LESSONS: readonly LessonPayload[] = SEEDS.map(lessonOf);

export function lessonsData(): LessonsData {
  const cards = LESSONS.map((l) => ({ slug: l.slug, title: l.title, idea: l.idea, legendSlug: l.legend.slug, legendName: l.legend.name, legendShort: l.legend.short, year: l.year, initials: l.legend.name.split(" ").map((w) => w[0]).join("").slice(0, 2), minutes: Math.round(l.durationSec / 60) }));
  return { path: cards, lessons: cards };
}

export const LESSON_PROGRESS: Record<string, LessonProgress> = {
  "morphy-opera-game": { status: "in_progress", lastPly: 25, contentVersion: 1, bestStars: 0, lastStars: 0, attempts: 1, checkpoints: { "25": "first_try" } },
  "anderssen-immortal-game": { status: "completed", lastPly: null, contentVersion: 1, bestStars: 3, lastStars: 3, attempts: 1, checkpoints: { "41": "first_try", "43": "first_try", "45": "first_try" } },
};

export function learnProgress(progress: Record<string, LessonProgress> = LESSON_PROGRESS, legend?: string): LessonProgressSummary {
  const slugs = Array.from(new Set(LESSONS.map((l) => l.legend.slug))).filter((s) => !legend || s === legend);
  return {
    legends: slugs.map((slug) => {
      const mine = LESSONS.filter((l) => l.legend.slug === slug);
      const done = mine.filter((l) => progress[l.slug]?.status === "completed");
      return {
        legendSlug: slug,
        legendShort: must(mine[0]).legend.short,
        done: done.length,
        total: mine.length,
        nextSlug: mine.find((l) => progress[l.slug]?.status !== "completed")?.slug ?? null,
        lessons: mine.map((l) => ({ slug: l.slug, status: progress[l.slug]?.status ?? "not_started", bestStars: progress[l.slug]?.bestStars ?? 0 })),
      };
    }),
  };
}

export const LEGEND_CARDS: LegendCard[] = PEOPLE_OF_CHESS.map(legendCard);

// ── Openings ───────────────────────────────────────────────────────────────────────────────────────────────────
type OpeningSeed = { name: string; pgn: string; line?: string; notes: (string | null)[]; prose: string[]; legends?: { slug: string; label: string; initials: string }[] };
const OPENING_SEEDS: OpeningSeed[] = [
  { name: "Italian Game", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4", line: "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5d4", notes: ["Takes the centre and opens the bishop.", "Black takes his share of the centre.", "Attacks the pawn on e5.", "Defends it and develops.", "Points at f7, the weakest square.", "The same idea for Black.", "Prepares d4.", "Attacks e4 while White prepares.", "The point of c3.", "Black opens the centre before White builds it."], prose: ["White develops the bishop to c4, where it looks at f7, and castles early.", "Plan with c3 and d4 to build a centre. If Black stops it, d3 and a slow kingside build-up is just as good."] },
  { name: "Ruy Lopez", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5", notes: ["Takes the centre.", "Black does the same.", "Attacks e5.", "Defends e5.", "Attacks the knight that defends e5."], prose: ["The bishop puts long-term pressure on the knight that guards e5.", "White castles, plays c3 and d4, and keeps the tension for as long as possible."] },
  { name: "Philidor Defense", pgn: "1. e4 e5 2. Nf3 d6", notes: ["Takes the centre.", "Black does the same.", "Attacks e5.", "Defends the pawn, but shuts in the bishop."], prose: ["Black defends e5 with a pawn. It is solid, but the bishop on f8 waits a long time.", "White opens the centre with d4 while he is ahead in development, as Morphy did at the opera."], legends: [{ slug: "paul-morphy", label: "Paul Morphy played it as White in the Opera Game, 1858", initials: "PM" }] },
  { name: "Sicilian Defense", pgn: "1. e4 c5", notes: ["Takes the centre.", "Fights for d4 from the side."], prose: ["Black trades a wing pawn for a centre pawn and gets the open c-file.", "White is faster on the kingside; Black has chances on the queenside."] },
  { name: "French Defense", pgn: "1. e4 e6", notes: ["Takes the centre.", "Prepares d5."], prose: ["Black hits the centre with d5 on the next move and plays against the pawn chain with c5."] },
  { name: "Caro-Kann Defense", pgn: "1. e4 c6", notes: ["Takes the centre.", "Prepares d5 and keeps the light-squared bishop free."], prose: ["A solid answer to 1. e4. Black plays d5 and develops the bishop outside the pawn chain."] },
  { name: "Scandinavian Defense", pgn: "1. e4 d5", notes: ["Takes the centre.", "Asks the question at once."], prose: ["Black opens the centre on move one. After the trade the queen must move again, but the structure is easy to play."] },
  { name: "Scotch Game", pgn: "1. e4 e5 2. Nf3 Nc6 3. d4", notes: ["Takes the centre.", "Black does the same.", "Attacks e5.", "Defends it.", "Opens the centre at once."], prose: ["White opens the centre early and gets easy development and open lines."] },
  { name: "Queen's Gambit", pgn: "1. d4 d5 2. c4", notes: ["Takes the centre.", "Black does the same.", "Offers a pawn for the centre."], prose: ["White offers the c-pawn to pull Black’s d-pawn away. Black rarely keeps the pawn for long."] },
  { name: "Queen's Gambit Declined", pgn: "1. d4 d5 2. c4 e6", notes: ["Takes the centre.", "Black does the same.", "Offers a pawn.", "Keeps the centre and the pawn chain."], prose: ["Black holds the centre and accepts a passive bishop on c8. The breaks c5 and e5 solve it later."] },
  { name: "Slav Defense", pgn: "1. d4 d5 2. c4 c6", notes: ["Takes the centre.", "Black does the same.", "Offers a pawn.", "Defends d5 and keeps the bishop’s diagonal open."], prose: ["The Slav keeps the c8 bishop free. Black often takes on c4 and holds the pawn for a while."] },
  { name: "King's Indian Defense", pgn: "1. d4 Nf6 2. c4 g6", notes: ["Takes the centre.", "Controls e4.", "Takes more space.", "Prepares the bishop on g7."], prose: ["Black lets White build a centre and then attacks it with e5 or c5."] },
  { name: "Nimzo-Indian Defense", pgn: "1. d4 Nf6 2. c4 e6 3. Nc3 Bb4", notes: ["Takes the centre.", "Controls e4.", "Takes space.", "Opens the bishop.", "Fights for e4.", "Pins the knight that fights for e4."], prose: ["The pin on c3 stops e4. Black is ready to give the bishop for the knight and to play against doubled pawns."] },
  { name: "Grünfeld Defense", pgn: "1. d4 Nf6 2. c4 g6 3. Nc3 d5", notes: ["Takes the centre.", "Controls e4.", "Takes space.", "Prepares Bg7.", "Prepares e4.", "Strikes before White plays e4."], prose: ["Black gives White the centre and attacks it with c5 and the bishop on g7."], legends: [{ slug: "bobby-fischer", label: "Bobby Fischer reached it in the Game of the Century, 1956", initials: "BF" }] },
  { name: "English Opening", pgn: "1. c4", notes: ["Controls d5 from the side."], prose: ["A flexible first move. White often puts the bishop on g2 and keeps the centre closed for a while."] },
  { name: "King's Gambit", pgn: "1. e4 e5 2. f4", notes: ["Takes the centre.", "Black does the same.", "Offers a pawn for the f-file."], prose: ["White gives a pawn to open the f-file and to win the centre. It was the main opening of the romantic age."], legends: [{ slug: "adolf-anderssen", label: "Adolf Anderssen played it in the Immortal Game, 1851", initials: "AA" }] },
  { name: "Vienna Game", pgn: "1. e4 e5 2. Nc3", notes: ["Takes the centre.", "Black does the same.", "Develops and keeps f4 possible."], prose: ["White develops first and plays f4 a move later than in the King’s Gambit."] },
  { name: "London System", pgn: "1. d4 d5 2. Nf3 Nf6 3. Bf4", notes: ["Takes the centre.", "Black does the same.", "Develops.", "Develops.", "The bishop leaves before e3 closes the door."], prose: ["White plays the same setup against almost everything: Bf4, e3, c3, Bd3 and castles."] },
];

const ecoOf = (name: string, pgn: string): string => {
  const same = OPENINGS.find((o) => o.pgn === pgn) ?? OPENINGS.find((o) => o.name === name);
  return must(same, `opening ${name}`).eco;
};

export function openingDetail(slug: string): OpeningDetail {
  const s = must(OPENING_SEEDS.find((o) => slugify(o.name) === slug));
  const drill = buildDrill({ pgn: s.pgn, drillLine: s.line ?? null, moveNotes: s.notes });
  const eco = ecoOf(s.name, s.pgn);
  const sans = pgnSans(s.pgn);
  return {
    slug,
    ref: refOf(`opening:${slug}`),
    eco,
    name: s.name,
    family: eco[0]!.toLowerCase() as "c",
    line: formatLine(sans),
    fen: must(replaySans(sans).at(-1)).fen,
    plies: { san: drill.plies.map((p) => p.san), uci: drill.plies.map((p) => p.uci), fens: drill.plies.map((p) => p.fen) },
    ideas: drill.ideas.map((i) => i ?? null),
    userColor: drill.userColor,
    explanationUrl: null,
    legends: s.legends ?? [],
    prose: s.prose,
  };
}
export const OPENING_SLUGS = OPENING_SEEDS.map((o) => slugify(o.name));
export const OPENING_DETAILS: OpeningDetail[] = OPENING_SLUGS.map(openingDetail);
export const openingRow = (o: OpeningDetail): OpeningCard => ({ slug: o.slug, eco: o.eco, name: o.name, line: o.line, placement: must(o.fen.split(" ")[0]), sideToMove: o.fen.split(" ")[1] as "w" });

// ── Play hub ───────────────────────────────────────────────────────────────────────────────────────────────────
const PRESETS = new Set(["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"]);
export function hubPosition(p: Practice): PlayHubData["positions"][number] {
  const tc = `${p.tc[0] / 60}+${p.tc[1]}`;
  const card = positionCard(p);
  return { slug: p.info.slug, fen: card.fen, heroSide: p.hero, tc: PRESETS.has(tc) ? (tc as "5+3") : null, name: p.name, sub: p.sub, theme: p.themeLabel, whiteName: p.info.whiteShort, blackName: p.info.blackShort, white: p.info.white, black: p.info.black, event: p.info.event, year: p.info.year, themes: [p.theme], sideToMove: card.sideToMove, label: p.label };
}

export function hub(over: Partial<PlayHubData> = {}): PlayHubData {
  const positions = PRACTICE.map(hubPosition);
  const pod = must(positions[2]);
  const pool = (k: "bullet" | "blitz" | "rapid") => ({ rating: rating(k), games: ratingState[k].games, known: true });
  return {
    legendPractice: true,
    positions,
    ratedSlugs: positions.map((p) => p.slug),
    pod: { slug: pod.slug, fen: pod.fen, name: pod.name, sub: pod.sub, label: pod.label },
    ratings: { BULLET: pool("bullet"), BLITZ: pool("blitz"), RAPID: pool("rapid") },
    liveGame: null,
    serverNow: NOW_MS,
    ...over,
  };
}
