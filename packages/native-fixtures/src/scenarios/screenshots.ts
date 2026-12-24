// screenshots: member-default, tidied for the store pictures (docs/native/store/screenshots.md). Every number on one
// picture is the same on the others: four mistakes due of twelve, one of three plan steps done, no imported game, no
// living player. Games, reviews, evaluations and the coach are the real ones of member-default.
import * as A from "../account";
import { CARDS, type BankCard } from "../bank";
import * as Cat from "../catalog";
import { LIBRARY } from "../library";
import { weakness, bankPage, today } from "../training";
import { must } from "../util";
import { Scenario } from "../writer";
import { bankRoutes, gamesRoutes, positionsMeta, sessionRoutes } from "./member-default";

/** Twelve cards as "game, ply"; the first four are due today. */
const BANK: [string, number][] = [
  ["arena-1", 8],
  ["arena-3", 34],
  ["1500:BLITZ#19", 57],
  ["1200:RAPID#02", 17],
  ["design", 36],
  ["design", 32],
  ["design", 40],
  ["1200:RAPID#04", 10],
  ["1200:RAPID#05", 9],
  ["1200:BLITZ#03", 45],
  ["1200:BLITZ#04", 30],
  ["1200:RAPID#06", 23],
];
const isShown = (c: BankCard): boolean => BANK.some(([game, ply]) => c.game.key === game && c.ply === ply);
/** Positions of players who are no longer alive. */
const POSITIONS = ["opera-game", "byrne-fischer-1956", "anderssen-kieseritzky-1851"];
const HIDDEN_GAMES = new Set(["pending-failed", "arena-7"]);

/** Five patterns, the first one clearly the largest. The rates are set by hand; everything else is computed from them. */
const PATTERNS = [
  { pattern: "hangingPiece", label: "Missed free pieces", you: 2.6, band: 1.1, phaseMode: "middlegame", games: 9, trend: "better" },
  { pattern: "rc:missedThreat", label: "Missed threats", you: 1.4, band: 0.9, phaseMode: "middlegame", games: 7, trend: "same" },
  { pattern: "rc:kingSafety", label: "King safety", you: 1, band: 0.6, phaseMode: "opening", games: 5, trend: "same" },
  { pattern: "rc:recapture", label: "Missed recaptures", you: 0.8, band: 0.5, phaseMode: "middlegame", games: 4, trend: "better" },
  { pattern: "rc:development", label: "Development", you: 0.6, band: 0.4, phaseMode: "opening", games: 4, trend: "same" },
] as const;

export function screenshots(): Scenario {
  const s = new Scenario("screenshots", "The store pictures: one clear review, twelve cards, five patterns, no imported game", "member-default");
  const cards = CARDS.filter(isShown);
  const games = LIBRARY.filter((g) => g.source === "replay" && !HIDDEN_GAMES.has(g.key));
  const profile = weakness(LIBRARY, {
    cards,
    bandSource: "replay",
    rows: (measured) => {
      const base = must(measured[0]);
      return PATTERNS.map(({ games: gamesWith, ...p }) => {
        const events = Math.round((p.you * base.moves) / 100);
        const phaseCount: [number, number, number] = p.phaseMode === "opening" ? [events, 0, 0] : [0, events, 0];
        return { ...base, ...p, events, gamesWith, gamesWithLast20: gamesWith, lastN: 20, phaseCount, eventsLt1: 0, example: null };
      });
    },
  });

  const badges = { ...A.badges(), bankDue: bankPage(cards).counts.due };
  s.ok("me.get", A.me("member", { badges }));
  s.ok("me.badges", badges);
  s.ok("home.get", A.home({}, { library: games, cards, weakness: profile }));
  gamesRoutes(s, games);

  s.ok("train.today", today(cards, { planDone: 0b010, weakness: profile }));
  bankRoutes(s, cards);
  s.ok("train.weakness.get", profile);
  sessionRoutes(s, cards, "hangingPiece");

  const hub = Cat.hub();
  const positions = hub.positions.filter((p) => POSITIONS.includes(p.slug));
  const pod = must(positions.find((p) => p.slug === "opera-game"));
  s.ok("play.hub", { ...hub, positions, ratedSlugs: positions.map((p) => p.slug), pod: { slug: pod.slug, fen: pod.fen, name: pod.name, sub: pod.sub, label: pod.label } });
  const rows = Cat.POSITIONS.filter((p) => POSITIONS.includes(p.slug));
  for (const collection of ["legend-practice", "featured"]) s.ok("catalog.positions.list", rows, { query: { collection }, meta: positionsMeta(rows) });
  s.ok("catalog.legends", Cat.LEGEND_CARDS.filter((l) => !l.living));
  return s;
}
