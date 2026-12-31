// Unit tests of the legend practice rules (phase-08 plan §12.1 `legend.server.test`, §8.5, D8-8, D8-9) and of the
// local runner's study phase (IC §0.17). Pure functions over the committed chess fixtures (FX/learn/positions.json, the
// five verified practice positions and their source scores); the Postgres paths are in
// test/api/learn/legend-games.contract.int.test.ts.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import type { GameState } from "@repo/game-core/machine/types";
import * as runner from "@repo/game-core/local/runner";
import { legendPositions, nextInSet, type PositionVolumeRow } from "@/lib/catalog/positions";
import {
  LEGEND_DEFAULT_BOT_ELO,
  LEGEND_PREFIX_MAX,
  entryOfMeta,
  legendBlockOf,
  legendBotElo,
  legendColor,
  legendHeader,
  legendMeta,
  legendNext,
  legendPracticeOn,
  legendPrefix,
  legendReveal,
  legendSeriesNo,
  legendStudySeconds,
  numberedSan,
  setLegendFlagSource,
  sideShortName,
  snapBotElo,
  studyWindow,
} from "./legend.server";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
type FxPosition = { slug: string; fen: string; heroSide: "w" | "b"; legendMoveUci: string; legendMoveSan: string; practiceOrder: number; source: string | null };
const FX = (JSON.parse(readFileSync(path.join(ROOT, "packages/chess-fixtures/learn/positions.json"), "utf8")) as { positions: FxPosition[] }).positions;
const fx = (slug: string) => FX.find((p) => p.slug === slug)!;
const SOURCES = path.join(ROOT, "apps/web/content/positions/sources");

/** The SAN of plies 1..startPly of a committed source score (what B11 stores as prefixSans). */
function prefixOf(slug: string): { sans: string; startPly: number; legendMate: number | null } {
  const chess = new Chess();
  chess.loadPgn(readFileSync(path.join(SOURCES, `${slug}.pgn`), "utf8"));
  const history = chess.history();
  const fen = fx(slug).fen;
  const [, side, , , , full] = fen.split(" ");
  const startPly = (Number(full) - 1) * 2 + (side === "b" ? 1 : 0);
  const replay = new Chess();
  for (let i = 0; i < history.length; i++) {
    if (replay.fen().split(" ").slice(0, 4).join(" ") === fen.split(" ").slice(0, 4).join(" ")) break;
    replay.move(history[i]!);
  }
  return { sans: history.slice(0, startPly).join(" "), startPly, legendMate: chess.isCheckmate() ? Math.floor((history.length - 1) / 2) + 1 : null };
}

const LEGENDS = {
  morphy: { slug: "paul-morphy", name: "Paul Morphy", living: false },
  anderssen: { slug: "adolf-anderssen", name: "Adolf Anderssen", living: false },
  fischer: { slug: "bobby-fischer", name: "Bobby Fischer", living: false },
  kasparov: { slug: "garry-kasparov", name: "Garry Kasparov", living: true },
  topalov: { slug: "veselin-topalov", name: "Veselin Topalov", living: true },
  shirov: { slug: "alexei-shirov", name: "Alexei Shirov", living: true },
};

/** The five practice rows as the positions volume holds them (rc-p8-dev-pg after B11/B3). */
function row(slug: string, extra: Partial<PositionVolumeRow>): PositionVolumeRow {
  const p = fx(slug);
  return {
    id: String(p.practiceOrder),
    ref: `ref-${slug}`,
    slug,
    white: "",
    black: "",
    event: null,
    year: null,
    eventDate: null,
    fen: p.fen,
    sideToMove: p.fen.split(" ")[1] === "b" ? "b" : "w",
    heroSide: p.heroSide,
    themes: [],
    blurb: null,
    tc: { initialSeconds: 300, incrementSeconds: 3 },
    availableFrom: null,
    title: null,
    round: null,
    ecoCode: null,
    openingName: null,
    whiteLegend: null,
    blackLegend: null,
    prefixSans: "",
    startPly: 0,
    hasExplanation: false,
    practiceOrder: p.practiceOrder,
    verified: true,
    featured: false,
    createdAt: "2026-11-18T00:00:00.000Z",
    ...extra,
  };
}

const ROWS: PositionVolumeRow[] = [
  row("kasparov-topalov-1999", { white: "Garry Kasparov", black: "Veselin Topalov", event: "Wijk aan Zee", year: 1999, whiteLegend: LEGENDS.kasparov, blackLegend: LEGENDS.topalov, title: "Kasparov vs Topalov" }),
  row("byrne-fischer-1956", { white: "Donald Byrne", black: "Bobby Fischer", event: "Rosenwald Memorial, New York", year: 1956, blackLegend: LEGENDS.fischer, title: "D. Byrne vs Fischer" }),
  row("anderssen-kieseritzky-1851", { white: "Adolf Anderssen", black: "Lionel Kieseritzky", event: "London", year: 1851, whiteLegend: LEGENDS.anderssen, tc: { initialSeconds: 600, incrementSeconds: 0 } }),
  row("topalov-shirov-1998", { white: "Veselin Topalov", black: "Alexei Shirov", event: "Linares", year: 1998, whiteLegend: LEGENDS.topalov, blackLegend: LEGENDS.shirov, tc: { initialSeconds: 180, incrementSeconds: 2 } }),
  row("opera-game", { white: "Paul Morphy", black: "Duke Karl of Brunswick and Count Isouard", event: "Paris Opera", year: 1858, whiteLegend: LEGENDS.morphy, title: "Morphy vs Brunswick & Isouard" }),
];
const HELPERS = { nextInSet, legendPositions };
const NOW = new Date("2026-11-18T08:00:00Z");

describe("legend practice rules (phase-08 §8.5, D8-8, D8-9)", () => {
  it("studySeconds: 30 on a new game from anywhere but Next; 0 on next, rematch and restart", () => {
    const entries = ["catalogue", "detail", "legend", "home", "onboarding", "lesson", "playhub"] as const;
    for (const e of entries) assert.equal(legendStudySeconds("new", e), 30, e);
    assert.equal(legendStudySeconds("new", "next"), 0);
    for (const reason of ["rematch", "restart", "next"] as const) for (const e of [...entries, "next"] as const) assert.equal(legendStudySeconds(reason, e), 0, `${reason}/${e}`);
  });

  it("series: parent + 1 for rematch and restart, 1 for new and next", () => {
    assert.equal(legendSeriesNo("rematch", 1), 2);
    assert.equal(legendSeriesNo("restart", 4), 5);
    assert.equal(legendSeriesNo("new", 3), 1);
    assert.equal(legendSeriesNo("next", 7), 1);
    assert.equal(legendSeriesNo("new", null), 1);
  });

  it("colour: hero side by default, an explicit colour wins for a new game, rematch swaps, restart keeps", () => {
    assert.equal(legendColor("new", "w", "auto", null), "w");
    assert.equal(legendColor("new", "b", "auto", null), "b");
    assert.equal(legendColor("new", "w", "b", null), "b");
    assert.equal(legendColor("new", "w", "random", null, () => 0.9), "b");
    assert.equal(legendColor("rematch", "w", "auto", "w"), "b");
    assert.equal(legendColor("rematch", "w", "w", "b"), "w");
    assert.equal(legendColor("restart", "w", "auto", "b"), "b");
  });

  it("ladder snap: 1184 → 1200, null → 1400, 2600 → 2200, 250 → 400", () => {
    assert.equal(snapBotElo(1184), 1200);
    assert.equal(snapBotElo(null), LEGEND_DEFAULT_BOT_ELO);
    assert.equal(snapBotElo(undefined), 1400);
    assert.equal(snapBotElo(2600), 2200);
    assert.equal(snapBotElo(250), 400);
    assert.equal(snapBotElo(Number.NaN), 1400);
  });

  it("bot level source order: prefs > P2 default > P4 initial rating > P4 band > 1400", () => {
    assert.deepEqual(legendBotElo({ prefs: 1700, displayedRating: 1184, initialRating: 900, ratingBand: "R1600_2000" }), { elo: 1700, source: "prefs" });
    assert.deepEqual(legendBotElo({ displayedRating: 1184, initialRating: 900, ratingBand: "R1600_2000" }), { elo: 1200, source: "p2_default" });
    assert.deepEqual(legendBotElo({ initialRating: 950, ratingBand: "R1600_2000" }), { elo: 1000, source: "p4_initial" });
    assert.deepEqual(legendBotElo({ ratingBand: "R1600_2000" }), { elo: 1800, source: "p4_band" });
    assert.deepEqual(legendBotElo({ ratingBand: "R2000_PLUS" }), { elo: 2100, source: "p4_band" });
    assert.deepEqual(legendBotElo({}), { elo: 1400, source: "fallback" });
  });

  it("names: legend surnames, plain names by surname, long names whole", () => {
    assert.equal(sideShortName("Garry Kasparov", LEGENDS.kasparov), "Kasparov");
    assert.equal(sideShortName("Donald Byrne", null), "Byrne");
    assert.equal(sideShortName("Duke Karl of Brunswick and Count Isouard", null), "Duke Karl of Brunswick and Count Isouard");
    assert.equal(sideShortName("Various", null), "Various");
    assert.equal(legendHeader({ white: "Garry Kasparov", black: "Veselin Topalov", whiteLegend: LEGENDS.kasparov, blackLegend: LEGENDS.topalov, event: "Wijk aan Zee", year: 1999 }), "Kasparov vs Topalov · Wijk aan Zee 1999");
    assert.equal(legendHeader({ white: "Paul Morphy", black: "x", whiteLegend: LEGENDS.morphy, blackLegend: null, event: "Paris Opera", year: 1858, title: "Morphy vs Brunswick & Isouard" }), "Morphy vs Brunswick & Isouard · Paris Opera 1858");
  });

  it("prefix: the source score's SAN up to the position (KT 46 plies, Opera 18), capped at the last 120 with the move number", () => {
    const kt = prefixOf("kasparov-topalov-1999");
    assert.equal(kt.startPly, 46);
    const ktPrefix = legendPrefix(kt.sans, kt.startPly);
    assert.equal(ktPrefix.sans.length, 46);
    assert.equal(ktPrefix.startMoveNo, 1);
    const opera = prefixOf("opera-game");
    assert.deepEqual(legendPrefix(opera.sans, opera.startPly), { sans: opera.sans.split(" "), startMoveNo: 1 });
    // A 140-ply score (a real, legal knight dance): the last 120 SAN are kept, starting at move 11.
    const dance = Array.from({ length: 35 }, () => ["Nf3", "Nf6", "Ng1", "Ng8"]).flat();
    const check = new Chess();
    for (const san of dance) check.move(san);
    const capped = legendPrefix(dance.join(" "), 140);
    assert.equal(capped.sans.length, LEGEND_PREFIX_MAX);
    assert.equal(capped.startMoveNo, 11);
    assert.deepEqual(capped.sans, dance.slice(20));
    // A prefix that does not match the start ply (TS: the repo's score starts from a set-up position) is not shown.
    assert.deepEqual(legendPrefix("", 93), { sans: [], startMoveNo: 1 });
    assert.deepEqual(legendPrefix("e4 e5", 3), { sans: [], startMoveNo: 1 });
  });

  it("meta: header, prefix, position card (after 9…b5) and entry", () => {
    const opera = prefixOf("opera-game");
    const meta = legendMeta(
      {
        white: "Paul Morphy",
        black: "Duke Karl of Brunswick and Count Isouard",
        whiteLegend: { id: "1", ...LEGENDS.morphy },
        blackLegend: null,
        event: "Paris Opera",
        year: 1858,
        prefixSans: opera.sans,
        startPly: opera.startPly,
        heroSide: "w",
        title: "Morphy vs Brunswick & Isouard",
      },
      "legend",
    );
    assert.equal(meta.header, "Morphy vs Brunswick & Isouard · Paris Opera 1858");
    assert.equal(meta.prefixSan.length, 18);
    assert.equal(meta.prefixStartMoveNo, 1);
    assert.deepEqual(meta.position, { name: "Morphy vs Brunswick & Isouard", event: "Paris Opera", year: 1858, afterLabel: "after 9…b5", legendSide: "w" });
    assert.equal(meta.entry, "legend");
    assert.equal(entryOfMeta(meta), "legend");
    assert.equal(entryOfMeta({ entry: "nonsense" }), "catalogue");
    assert.equal(entryOfMeta(null), "catalogue");
  });

  it("reveal + teaserKey: found, different, other_side, graded (real positions, real moves)", () => {
    const kt = fx("kasparov-topalov-1999");
    const ktPos = { fen: kt.fen, heroSide: kt.heroSide, startPly: 46, legendMoveUci: kt.legendMoveUci, legendMoveSan: kt.legendMoveSan, legendMateMove: null };
    const found = legendReveal({ position: ktPos, memberColor: "w", moves: ["d1d4", "c5d4"], next: { slug: "byrne-fischer-1956", title: "Byrne vs Fischer" } });
    assert.deepEqual(found, { foundLegendMove: true, legendMoveSan: "24.Rxd4", userFirstSan: "24.Rxd4", legendMateMove: null, teaserKey: "found", next: { slug: "byrne-fischer-1956", title: "Byrne vs Fischer" } });
    const different = legendReveal({ position: ktPos, memberColor: "w", moves: ["f4c1"], next: null });
    assert.equal(different.teaserKey, "different");
    assert.equal(different.foundLegendMove, false);
    assert.equal(different.userFirstSan, "24.Qc1");
    // Rematch as Black: the engine plays Kasparov's side and moves first.
    const other = legendReveal({ position: ktPos, memberColor: "b", moves: ["d1d4", "c5d4"], next: null });
    assert.equal(other.teaserKey, "other_side");
    assert.equal(other.foundLegendMove, null);
    assert.equal(other.userFirstSan, "24…cxd4");
    const graded = legendReveal({ position: { ...ktPos, legendMoveUci: null, legendMoveSan: null }, memberColor: "w", moves: ["d1d4"], next: null });
    assert.equal(graded.teaserKey, "graded");
    // Byrne–Fischer: Black to move (17…Be6), the mate move of the source game (41).
    const bf = fx("byrne-fischer-1956");
    const bfReveal = legendReveal({ position: { fen: bf.fen, heroSide: "b", startPly: 33, legendMoveUci: bf.legendMoveUci, legendMoveSan: bf.legendMoveSan, legendMateMove: 41 }, memberColor: "b", moves: ["g4e6"], next: null });
    assert.equal(bfReveal.teaserKey, "found");
    assert.equal(bfReveal.legendMoveSan, "17…Be6");
    assert.equal(bfReveal.legendMateMove, 41);
    assert.equal(numberedSan(46, "Rxd4"), "24.Rxd4");
    assert.equal(numberedSan(33, "Be6"), "17…Be6");
  });

  it("next: the practice cycle KT → BF → AK → TS → Opera → KT; a legend entry cycles that legend's own positions", () => {
    const order = ["kasparov-topalov-1999", "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"];
    for (let i = 0; i < order.length; i++) {
      assert.equal(legendNext(ROWS, order[i]!, "catalogue", NOW, HELPERS)?.slug, order[(i + 1) % order.length]);
    }
    assert.deepEqual(legendNext(ROWS, "opera-game", "next", NOW, HELPERS), { slug: "kasparov-topalov-1999", title: "Kasparov vs Topalov" });
    // Morphy has one playable position (the Anderssen and Paulsen games have no trusted score yet): no Next.
    assert.equal(legendNext(ROWS, "opera-game", "legend", NOW, HELPERS), null);
    // Kasparov is the hero of KT only (Shirov is the hero of TS): his own set has one position.
    assert.equal(legendNext(ROWS, "kasparov-topalov-1999", "legend", NOW, HELPERS), null);
    // An upcoming position is skipped until its time.
    const later = ROWS.map((r) => (r.slug === "byrne-fischer-1956" ? { ...r, availableFrom: "2026-12-01T00:00:00.000Z" } : r));
    assert.equal(legendNext(later, "kasparov-topalov-1999", "catalogue", NOW, HELPERS)?.slug, "anderssen-kieseritzky-1851");
    assert.equal(legendNext(later, "kasparov-topalov-1999", "catalogue", new Date("2026-12-02T00:00:00Z"), HELPERS)?.slug, "byrne-fischer-1956");
  });

  it("snapshot block: hero/opponent names, living hero, legend link, series and entry; no spoiler keys", () => {
    const block = legendBlockOf(ROWS[0]!, 2, "catalogue", { slug: "byrne-fischer-1956", title: "D. Byrne vs Fischer" });
    assert.deepEqual(block, {
      slug: "kasparov-topalov-1999",
      heroName: "Kasparov",
      opponentName: "Topalov",
      heroSide: "w",
      heroLiving: true,
      legend: { slug: "garry-kasparov", short: "Kasparov" },
      seriesNo: 2,
      entry: "catalogue",
      next: { slug: "byrne-fischer-1956", title: "D. Byrne vs Fischer" },
    });
    const bf = legendBlockOf(ROWS[1]!, 1, "detail", null);
    assert.equal(bf.heroName, "Fischer");
    assert.equal(bf.opponentName, "Byrne");
    assert.equal(bf.heroLiving, false);
    const opera = legendBlockOf(ROWS[4]!, 1, "legend", null);
    assert.equal(opera.opponentName, "Duke Karl of Brunswick and Count Isouard");
    const json = JSON.stringify([block, bf, opera]);
    for (const key of ["legendMove", "legendMateMove", "pgn", "Rxd4", "d1d4"]) assert.ok(!json.includes(key), key);
  });

  it("study window: a fresh game studies until createdAt + studySeconds; never after a move or once over", () => {
    const createdAt = new Date("2026-11-18T08:00:00Z");
    const base = { status: "IN_PROGRESS" as const, studySeconds: 30, plyCount: 0, moves: "", createdAt, startedAt: createdAt };
    assert.deepEqual(studyWindow(base, createdAt.getTime() + 5_000), { endsAt: createdAt.getTime() + 30_000 });
    assert.equal(studyWindow(base, createdAt.getTime() + 30_000), null);
    assert.equal(studyWindow({ ...base, plyCount: 1, moves: "d1d4" }, createdAt.getTime() + 1_000), null);
    assert.equal(studyWindow({ ...base, studySeconds: 0 }, createdAt.getTime() + 1_000), null);
    assert.equal(studyWindow({ ...base, status: "COMPLETED" }, createdAt.getTime() + 1_000), null);
  });

  it("learn-v3: off for a viewer the flags cannot read, the seam decides in tests", async () => {
    assert.equal(await legendPracticeOn({ id: 1n, user: { name: "x" } }), false);
    const restore = setLegendFlagSource(async () => true);
    try {
      assert.equal(await legendPracticeOn({ id: 1n, user: { name: "x" } }), true);
    } finally {
      restore();
    }
  });
});

describe("local runner study phase (P8 hook, D8-8; IC §0.17)", () => {
  const kt = fx("kasparov-topalov-1999");
  const snap = (over: Partial<GameState> = {}): GameState =>
    ({
      v: 2,
      ref: "lp-test",
      seq: 0,
      serverNow: 1_000,
      mode: "BOT",
      rated: false,
      timeClass: "blitz",
      tc: { initialMs: 300_000, incrementMs: 3_000, label: "5+3" },
      header: { left: "Kasparov vs Topalov · Wijk aan Zee 1999", right: "" },
      position: null,
      startFen: kt.fen,
      startPly: 46,
      prefix: { sans: "", startMoveNo: 1, startsBlack: false },
      moves: "",
      clocksMs: [],
      fen: kt.fen,
      turn: "w",
      inCheck: false,
      phase: "study",
      study: { endsAt: 31_000, ready: { w: false, b: false } },
      firstMove: null,
      clocks: { w: 300_000, b: 300_000, run: null, at: 1_000 },
      frozen: null,
      players: { w: {} as never, b: {} as never },
      you: { role: "player", color: "w" },
      drawOffer: null,
      canOfferAtPly: { w: 0, b: 0 },
      rematch: null,
      spectators: 0,
      result: null,
      ...over,
    }) as GameState;

  it("a study snapshot starts the local game in study, endsAt rebased to the local clock", () => {
    const g = runner.createLocalGame(snap(), 50_000);
    assert.equal(g.state.phase, "study");
    assert.equal(g.state.study?.endsAt, 80_000);
  });

  it("moves are locked during study; I'm Ready (endStudy) starts play; the timeout does too", () => {
    const g = runner.createLocalGame(snap(), 1_000);
    const locked = runner.humanMove(g, "d1d4", 2_000);
    assert.deepEqual(locked, { ok: false, reason: "study" });
    const ready = runner.endStudy(g);
    assert.equal(ready.state.phase, "playing");
    assert.equal(ready.state.study, null);
    const moved = runner.humanMove(ready, "d1d4", 3_000);
    assert.equal(moved.ok, true);
    assert.equal(runner.studyOver(g, 30_999), false);
    assert.equal(runner.studyOver(g, 31_000), true);
    assert.equal(runner.tick(g, 31_000).state.phase, "playing");
  });

  it("a plain BOT snapshot (phase playing) has no study; a snapshot with moves never studies", () => {
    assert.equal(runner.createLocalGame(snap({ phase: "playing", study: null }), 1_000).state.phase, "playing");
    assert.equal(runner.createLocalGame(snap({ moves: "d1d4", fen: "b2r3r/k4p1p/p2q1np1/NppP4/3R1Q2/P4PPB/1PP4P/1K2R3 b - - 0 24", turn: "b" }), 1_000).state.phase, "playing");
  });

  it("resume from a journal with moves skips the study", () => {
    const g = runner.resumeFromJournal(snap(), { v: 1, rev: 1, moves: ["d1d4"], clocksMs: [300_000], startedAt: 1_000, assists: { hints: 0, undos: 0 }, updatedAt: 2_000 }, 5_000);
    assert.equal(g?.state.phase, "playing");
    assert.equal(g?.state.study, null);
  });
});
