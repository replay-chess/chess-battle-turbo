// lib/data/search.ts (phase-11 plan §12.1 row `lib/data/search.test.ts`, §8.10): ranking, interleaving, the static
// index hits, `game` only with a member, and the public path never reading games. Pure: the sources are injected
// (the real loaders and SQL run in test/api/search.contract.int.test.ts on Postgres).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LEAD_PER_TYPE,
  allowedTypes,
  gameSubtitle,
  likePattern,
  openingResults,
  rank,
  searchCatalogWith,
  type GameHit,
  type LegendHit,
  type OpeningHit,
  type PositionHit,
  type SearchDeps,
} from "./search";
import { HELP_ANSWERS } from "@/content/help";
import { STATIC_PAGES, helpEntriesFrom, matchScore, popularPages, searchStaticEntries } from "@/lib/search/page-index";

const INDEX = [...STATIC_PAGES, ...helpEntriesFrom(HELP_ANSWERS.map((a) => ({ id: a.id, q: a.q, topic: a.topic })))];

const LEGENDS: LegendHit[] = [
  { slug: "mikhail-tal", ref: "lg_tal", name: "Mikhail Tal", years: "1936–1992", style: "Attacking" },
  { slug: "paul-morphy", ref: "lg_morphy", name: "Paul Morphy", years: "1837–1884", style: "Open games" },
  { slug: "garry-kasparov", ref: "lg_kasp", name: "Garry Kasparov", years: "born 1963", style: null },
];
const POSITIONS: PositionHit[] = [
  { slug: "kasparov-topalov-1999", ref: "ps_kt", white: "Garry Kasparov", black: "Veselin Topalov", event: "Wijk aan Zee", year: 1999, fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24" },
];
const OPENINGS: OpeningHit[] = [
  { slug: "kings-pawn-game", ref: "op_c20", eco: "C20", name: "King's Pawn Game", line: "1.e4 e5", placement: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR", sideToMove: "w" },
];

function deps(over: Partial<SearchDeps> & { gamesCalls?: unknown[][] } = {}): SearchDeps & { gamesCalls: unknown[][] } {
  const gamesCalls: unknown[][] = over.gamesCalls ?? [];
  return {
    legends: async () => LEGENDS,
    positions: async () => POSITIONS,
    openings: async (q) => (q.includes("pawn") || q.toUpperCase().startsWith("C2") ? OPENINGS : []),
    myGames: async (...args) => {
      gamesCalls.push(args);
      return [{ ref: "cm_game_1", opponentName: "tal_fan_77", result: "LOSS", endedAt: new Date("2026-11-12T10:00:00Z") } satisfies GameHit];
    },
    href: { legend: (l) => `/legends/${l.ref}`, position: (p) => `/position/${p.ref}`, opening: (o) => `/openings/${o.ref}` },
    ...over,
    gamesCalls,
  };
}

describe("scoring (plan §8.10)", () => {
  it("3 for a title prefix, 2 for a word prefix, 1 for a substring, 0 otherwise", () => {
    assert.equal(matchScore("pri", "Pricing"), 3);
    assert.equal(matchScore("bank", "Mistake Bank"), 2);
    assert.equal(matchScore("ank", "Mistake Bank"), 1);
    assert.equal(matchScore("zzz", "Mistake Bank"), 0);
    assert.equal(matchScore("open", "Pricing", "One plan"), 0);
    assert.equal(matchScore("plan", "Pricing", "One plan"), 1, "the description counts at most 1");
  });

  it("several words: each must match; the weakest word decides (capped at a word prefix)", () => {
    assert.equal(matchScore("fair use", "Fair use of the coach"), 3);
    assert.equal(matchScore("coach fair", "Fair use of the coach"), 2);
    assert.equal(matchScore("coach refund", "Fair use of the coach"), 0);
  });
});

describe("the static index (the pages + the help center's answers)", () => {
  for (const [q, id] of [
    ["pricing", "pricing"],
    ["bank", "bank"],
    ["help", "help"],
    ["fair use", "fair-use"],
  ] as const) {
    it(`"${q}" finds ${id}`, () => {
      assert.equal(searchStaticEntries(q, INDEX)[0]?.id, id);
    });
  }

  it("help answers open their answer on the help page; the client index has the pages only", () => {
    const fair = INDEX.find((e) => e.id === "fair-use")!;
    assert.equal(fair.type, "help");
    assert.equal(fair.href, "/help#fair-use");
    assert.ok(INDEX.filter((e) => e.type === "help").length >= 30);
    assert.deepEqual(searchStaticEntries("fair use"), []);
  });

  it("popular pages: the Mistake Bank for members, the price for visitors (plan §4 S16)", () => {
    assert.deepEqual(popularPages(true).map((p) => p.id), ["play", "how", "bank"]);
    const out = popularPages(false);
    assert.deepEqual(out.map((p) => p.id), ["play", "how", "pricing"]);
    assert.equal(out[2]!.subtitle, "One plan, $4.99 a month");
  });
});

describe("allowedTypes", () => {
  it("game only with a member; an explicit list narrows", () => {
    assert.equal(allowedTypes(undefined, false).has("game"), false);
    assert.equal(allowedTypes(undefined, true).has("game"), true);
    assert.deepEqual([...allowedTypes(["legend", "game"], false)], ["legend"]);
    assert.deepEqual([...allowedTypes(["legend", "game"], true)].sort(), ["game", "legend"]);
  });
});

describe("searchCatalogWith", () => {
  it("public: never calls myGames, even when `game` is asked for", async () => {
    const d = deps();
    const out = await searchCatalogWith({ q: "tal", types: ["game", "legend"], limit: 10 }, { memberId: null }, d);
    assert.equal(d.gamesCalls.length, 0);
    assert.ok(out.every((r) => r.type !== "game"));
    assert.equal(out[0]!.title, "Mikhail Tal");
  });

  it("member: adds their games by opponent name, with the review link and a result line", async () => {
    const d = deps();
    const out = await searchCatalogWith({ q: "tal", limit: 10 }, { memberId: 7n }, d);
    assert.deepEqual(d.gamesCalls, [[7n, "tal", 10]]);
    const game = out.find((r) => r.type === "game");
    assert.deepEqual(game, { type: "game", ref: "cm_game_1", title: "vs tal_fan_77", subtitle: "Lost · 12 Nov 2026", href: "/review/cm_game_1" });
  });

  it("member: the game's day is the member's day (timeZone)", async () => {
    const d = deps();
    const zoned = await searchCatalogWith({ q: "tal", limit: 10 }, { memberId: 7n, timeZone: "Pacific/Kiritimati" }, d);
    const utc = await searchCatalogWith({ q: "tal", limit: 10 }, { memberId: 7n }, d);
    const day = (out: typeof zoned) => out.find((r) => r.type === "game")!.subtitle;
    assert.notEqual(day(zoned), day(utc), "UTC+14 moves the day of a game that ended after 10:00 UTC");
  });

  it("legends, positions and openings carry their hrefs; boards carry a FEN", async () => {
    const out = await searchCatalogWith({ q: "kasparov", limit: 10 }, { memberId: null }, deps());
    assert.deepEqual(
      out.map((r) => [r.type, r.href, Boolean(r.fen)]),
      [
        ["legend", "/legends/lg_kasp", false],
        ["position", "/position/ps_kt", true],
      ],
    );
    const openings = await searchCatalogWith({ q: "C20", types: ["opening"], limit: 4 }, { memberId: null }, deps());
    assert.equal(openings[0]?.href, "/openings/op_c20");
    assert.equal(openings[0]?.fen, "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w - - 0 1");
  });

  it("fix-r5 F11: a legend's own name leads the openings that merely contain it ('anderssen')", async () => {
    const anderssen: LegendHit = { slug: "adolf-anderssen", ref: "lg_and", name: "Adolf Anderssen", years: "1818–1879", style: null };
    const openings: OpeningHit[] = [
      { slug: "anderssen-opening", ref: "op_a00", eco: "A00", name: "Anderssen Opening", line: "1.a3", placement: "8/8/8/8/8/8/8/8", sideToMove: "b" },
      { slug: "anderssens-opening-polish-attack", ref: "op_a00b", eco: "A00", name: "Anderssen's Opening: Polish Attack", line: "1.a3 a5 2.b4", placement: "8/8/8/8/8/8/8/8", sideToMove: "w" },
    ];
    const d = deps({ legends: async () => [...LEGENDS, anderssen], openings: async () => openings });
    const out = await searchCatalogWith({ q: "anderssen", limit: 10 }, { memberId: null }, d);
    assert.deepEqual(out.map((r) => r.type).slice(0, 2), ["legend", "opening"]);
    assert.equal(out[0]?.title, "Adolf Anderssen");
    const full = await searchCatalogWith({ q: "adolf anderssen", limit: 10 }, { memberId: null }, d);
    assert.equal(full[0]?.title, "Adolf Anderssen");
    // A part of a word is not the person's name: "ander" stays a word-prefix match below the opening's title prefix.
    const part = await searchCatalogWith({ q: "ander", limit: 10 }, { memberId: null }, d);
    assert.equal(part[0]?.type, "opening");
  });

  it("the static index answers without any catalogue match", async () => {
    const out = await searchCatalogWith({ q: "pricing", limit: 4 }, { memberId: null }, deps());
    assert.deepEqual(out[0], { type: "page", ref: "pricing", title: "Pricing", subtitle: "One plan, $4.99 a month", href: "/pricing" });
    const help = await searchCatalogWith({ q: "fair use", limit: 4 }, { memberId: null }, deps({ staticEntries: INDEX }));
    assert.equal(help[0]?.href, "/help#fair-use");
  });
});

describe("openingResults", () => {
  it("one row per opening name: the best-ranked of the catalogue's same-named positions (staging m18)", () => {
    const morphy = (slug: string, eco: string, line: string): OpeningHit => ({
      slug,
      ref: slug,
      eco,
      name: "Ruy Lopez: Morphy Defense",
      line,
      placement: "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R",
      sideToMove: "w",
    });
    const rows = openingResults(
      "morphy",
      [
        morphy("ruy-lopez-morphy-defense", "C70", "1.e4 e5 2.Nf3 Nc6 3.Bb5 a6"),
        { ...morphy("ruy-lopez-morphy-defense-c78", "C78", "1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O"), name: "ruy lopez: morphy defense " },
        morphy("ruy-lopez-morphy-defense-c78-2", "C78", "1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 b5 5.Bb3 Nf6 6.O-O"),
        { ...morphy("ruy-lopez-morphy-defense-caro-variation", "C70", "1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 b5"), name: "Ruy Lopez: Morphy Defense, Caro Variation" },
      ],
      (o) => `/openings/${o.slug}`,
    );
    assert.deepEqual(
      rows.map((r) => r.ref),
      ["ruy-lopez-morphy-defense", "ruy-lopez-morphy-defense-caro-variation"],
    );
  });
});

describe("rank", () => {
  const r =(type: "page" | "legend" | "help", title: string, score: number) => ({ type, ref: title, title, subtitle: "", href: "/", score });

  it("score first, then type order (page, legend, position, opening, help, game), then title", () => {
    const out = rank([[r("help", "A help", 3), r("legend", "B legend", 3), r("page", "C page", 2), r("page", "B page", 3)]], 10);
    assert.deepEqual(out.map((x) => x.title), ["B page", "B legend", "A help", "C page"]);
  });

  it(`at most ${LEAD_PER_TYPE} of one type lead; the rest follow; cut to the limit`, () => {
    const legends = ["L1", "L2", "L3", "L4"].map((t) => r("legend", t, 3));
    const out = rank([legends, [r("help", "H1", 1)]], 4);
    assert.deepEqual(out.map((x) => x.title), ["L1", "L2", "H1", "L3"]);
  });

  it("never returns the score", () => {
    assert.equal("score" in rank([[r("page", "P", 3)]], 1)[0]!, false);
  });
});

describe("helpers", () => {
  it("likePattern escapes the wildcards", () => {
    assert.equal(likePattern("tal"), "%tal%");
    assert.equal(likePattern("50%_a\\b"), "%50\\%\\_a\\\\b%");
  });

  it("gameSubtitle", () => {
    const endedAt = new Date("2026-01-03T23:30:00Z");
    assert.equal(gameSubtitle({ result: "WIN", endedAt }), "Won · 3 Jan 2026");
    assert.equal(gameSubtitle({ result: "DRAW", endedAt }), "Drawn · 3 Jan 2026");
    assert.equal(gameSubtitle({ result: "LOSS", endedAt }), "Lost · 3 Jan 2026");
    // The member's zone names the day (verify-2 correctness 7): 23:30 UTC is already the 4th in Kolkata.
    assert.equal(gameSubtitle({ result: "WIN", endedAt }, "Asia/Kolkata"), "Won · 4 Jan 2026");
    assert.equal(gameSubtitle({ result: "WIN", endedAt }, "America/Los_Angeles"), "Won · 3 Jan 2026");
  });
});

// fix-r6 (staging 6065f6db m7): legend games named by the legend for every member, identical rows told apart, and
// "dragon" bringing the Sicilian Dragon first among the Dragon lines.
describe("fix-r6 palette rows", () => {
  const at = (iso: string) => new Date(iso);
  it("a legend game is 'vs <legend> (<engine rating>)', from either side of the position", async () => {
    const { gameResults } = await import("./search");
    const base = { result: "LOSS" as const, endedAt: at("2026-12-16T09:14:00Z"), mode: "LEGEND_BOT", positionTitle: "Kasparov vs Topalov", opponentName: "Engine 2200", opponentRating: 2200 };
    assert.equal(gameResults("topalov", [{ ...base, ref: "g1", color: "w" }])[0]!.title, "vs Topalov (2200)");
    assert.equal(gameResults("kasparov", [{ ...base, ref: "g2", color: "b" }])[0]!.title, "vs Kasparov (2200)");
    assert.equal(gameResults("engine", [{ ...base, ref: "g3", mode: "BOT", color: "w", positionTitle: null, opponentName: "Engine 400", opponentRating: 400 }])[0]!.title, "vs Engine 400");
    // fix-r11 item 4: one rule for every row: the rating in brackets unless the name already says it.
    assert.equal(gameResults("knight", [{ ...base, ref: "g4", mode: "ONLINE", color: "w", positionTitle: null, opponentName: "knightowl_88", opponentRating: 1184 }])[0]!.title, "vs knightowl_88 (1184)");
    assert.equal(gameResults("knight", [{ ...base, ref: "g5", mode: "FRIEND", color: "w", positionTitle: null, opponentName: "knightowl_88", opponentRating: null }])[0]!.title, "vs knightowl_88");
    assert.equal(gameResults("engine", [{ ...base, ref: "g6", mode: "BOT", color: "w", positionTitle: null, opponentName: "Engine 1400", opponentRating: 400 }])[0]!.title, "vs Engine 1400 (400)", "a number inside another is not the rating");
  });

  it("rows that would read alike carry the time, then the move count", async () => {
    const { gameResults } = await import("./search");
    const g = (ref: string, iso: string, plies: number): GameHit => ({ ref, opponentName: "Engine 400", result: "LOSS", endedAt: at(iso), mode: "BOT", color: "w", plies });
    const out = gameResults("engine", [g("a", "2026-12-16T09:14:10Z", 20), g("b", "2026-12-16T09:20:00Z", 30), g("c", "2026-12-16T09:20:30Z", 41), g("d", "2026-12-15T10:00:00Z", 8)]);
    assert.deepEqual(
      out.map((r) => r.subtitle),
      // fix-r10 item 3: every row of the opponent carries the time and the move count once two of them read alike.
      ["Lost · 16 Dec 2026, 09:14 · 10 moves", "Lost · 16 Dec 2026, 09:20 · 15 moves", "Lost · 16 Dec 2026, 09:20 · 21 moves", "Lost · 15 Dec 2026, 10:00 · 4 moves"],
    );
    assert.equal(new Set(out.map((r) => `${r.title}|${r.subtitle}`)).size, out.length);
  });

  it("fix-r10: the newest of an opponent's rows shows the move count too; another opponent's single row stays short", async () => {
    const { gameResults } = await import("./search");
    const g = (ref: string, iso: string, plies: number, name = "Engine 400"): GameHit => ({ ref, opponentName: name, result: "LOSS", endedAt: at(iso), mode: "BOT", color: "w", plies });
    const out = gameResults("e", [g("n", "2026-12-18T19:28:00Z", 2), g("a", "2026-12-18T19:25:38Z", 2), g("b", "2026-12-18T19:25:28Z", 2), g("x", "2026-12-18T19:00:00Z", 9, "Eve")]);
    assert.deepEqual(out.map((r) => r.subtitle), [
      "Lost · 18 Dec 2026, 19:28 · 1 move",
      "Lost · 18 Dec 2026, 19:25:38 · 1 move",
      "Lost · 18 Dec 2026, 19:25:28 · 1 move",
      "Lost · 18 Dec 2026",
    ]);
  });

  // fix-r7 (staging run 9: "16 Dec 2026, 14:36 · 2 moves" twice, "14:35 · 1 moves" twice): the seconds, then the
  // colour, then the short ref; "1 move".
  it("rows alike to the minute and the move count carry the seconds, then the colour, then the ref; one move is '1 move'", async () => {
    const { gameResults, movesLabel } = await import("./search");
    assert.equal(movesLabel(1), "1 move");
    assert.equal(movesLabel(2), "1 move");
    assert.equal(movesLabel(3), "2 moves");
    const g = (ref: string, iso: string, plies: number, color: "w" | "b" = "w"): GameHit => ({ ref, opponentName: "Engine 800", result: "LOSS", endedAt: at(iso), mode: "BOT", color, plies });
    const out = gameResults("engine", [
      g("cmxaaaa1", "2026-12-16T14:36:05Z", 3),
      g("cmxaaaa2", "2026-12-16T14:36:40Z", 3),
      g("cmxaaaa3", "2026-12-16T14:35:12Z", 1, "w"),
      g("cmxaaaa4", "2026-12-16T14:35:12Z", 1, "b"),
      g("cmxaaaa5", "2026-12-16T14:33:09Z", 1),
      g("cmxaaaa6", "2026-12-16T14:33:09Z", 1),
    ]);
    assert.deepEqual(
      out.map((r) => r.subtitle),
      [
        "Lost · 16 Dec 2026, 14:36:05 · 2 moves",
        "Lost · 16 Dec 2026, 14:36:40 · 2 moves",
        "Lost · 16 Dec 2026, 14:35:12 · 1 move · as White",
        "Lost · 16 Dec 2026, 14:35:12 · 1 move · as Black",
        "Lost · 16 Dec 2026, 14:33:09 · 1 move · as White · #aaa5",
        "Lost · 16 Dec 2026, 14:33:09 · 1 move · as White · #aaa6",
      ],
    );
    assert.equal(new Set(out.map((r) => `${r.title}|${r.subtitle}`)).size, out.length);
  });

  it("'dragon': the variation that begins with the word scores above lines that only contain it", async () => {
    const { scoreOpening, classifyOpeningQ } = await import("./p11-catalog-rules");
    const q = classifyOpeningQ("dragon");
    const row = (nameNorm: string) => ({ eco: "B70", nameNorm, movesNorm: "e4 c5", isMainline: false });
    assert.ok(scoreOpening(row("sicilian defense: dragon variation"), q) > scoreOpening(row("sicilian defense: accelerated dragon"), q));
    assert.ok(scoreOpening(row("sicilian defense: dragon variation"), q) > scoreOpening(row("pirc defense: austrian attack, dragon formation"), q));
    // fix-r7 (staging run 9: "…Dragon Variation, Accelerated Dragon" came first): the variation above its sub-variations,
    // both mainline rows of the catalogue.
    const main = (nameNorm: string) => ({ ...row(nameNorm), isMainline: true });
    assert.ok(scoreOpening(main("sicilian defense: dragon variation"), q) > scoreOpening(main("sicilian defense: dragon variation, accelerated dragon"), q));
  });

  it("openings keep the catalogue's order inside their score (the palette re-scores titles alike)", () => {
    const o = (slug: string, name: string): OpeningHit => ({ slug, ref: slug, eco: "B70", name, line: "1.e4 c5", placement: "8/8/8/8/8/8/8/8", sideToMove: "w" });
    const ranked = rank([openingResults("dragon", [o("dragon", "Sicilian Defense: Dragon Variation"), o("acc", "Sicilian Defense: Accelerated Dragon"), o("eng", "English Opening: King's English Variation, Reversed Dragon")], (x) => `/openings/${x.slug}`)], 10);
    assert.equal(ranked[0]!.title, "Sicilian Defense: Dragon Variation");
  });
});
