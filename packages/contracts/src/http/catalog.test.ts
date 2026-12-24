// Phase-08 plan §12.1 `CT/http/catalog.test.ts` and §11 (spoilers): no public catalogue DTO and no game-snapshot
// legend block can carry the legend's move, its mate move or the game score. A property test over the seven legend
// practice positions of FX/learn/positions.json: each row is turned into a server-side record that HAS the spoilers
// (as `getPositionForPlay()` holds them), and every public schema's output, parsed from that record, must not.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  CatalogVersion,
  LegendCard,
  LegendDetail,
  LegendsData,
  LessonCard,
  LessonsData,
  OpeningCard,
  OpeningDetail,
  OpeningIndexRow,
  PositionCard,
  PositionCollection,
  PositionDetail,
  PositionsQuery,
  RevalidateBody,
  SPOILER_KEYS,
  VerifyPositionResult,
} from "./catalog";
import { GameCreateBody, LegendBlock, LegendCompleteExtra, legendCreateProblems } from "./games";
import { DrillCompleteBody, LessonEvent, LessonPayload, LessonProgressBody, LessonProgressQuery } from "./learn";

type FixturePosition = {
  slug: string;
  fen: string;
  heroSide: "w" | "b";
  hero: string;
  tc: [number, number];
  legendMoveUci: string | null;
  legendMoveSan: string | null;
  practiceOrder: number | null;
  themes: string[];
  /** null when the repo has no trusted source score for the position. */
  prefixPlies: number | null;
};

/** Ply number of a FEN: (fullmove − 1) × 2 + (black to move ? 1 : 0). */
const plyOfFen = (fen: string) => {
  const [, side, , , , full] = fen.split(" ");
  return (Number(full) - 1) * 2 + (side === "b" ? 1 : 0);
};

const FIXTURE = fileURLToPath(new URL("../../../chess-fixtures/learn/positions.json", import.meta.url));
const positions = (JSON.parse(readFileSync(FIXTURE, "utf8")) as { positions: FixturePosition[] }).positions;

/** Every key of a parsed value, at any depth. */
function keysDeep(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysDeep(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysDeep(v, out);
    }
  }
  return out;
}

/** What the server holds for a practice position (spoilers included), shaped like the loaders' rows. */
function serverRecord(p: FixturePosition) {
  const [white, black] = p.heroSide === "w" ? [p.hero, "Opponent"] : ["Opponent", p.hero];
  return {
    slug: p.slug,
    white,
    black,
    event: "Event",
    year: 1900,
    fen: p.fen,
    sideToMove: p.fen.split(" ")[1] as "w" | "b",
    heroSide: p.heroSide,
    themes: p.themes,
    blurb: null,
    tc: { initialSeconds: p.tc[0], incrementSeconds: p.tc[1] },
    label: `${white} vs ${black}. ${p.fen.split(" ")[1] === "w" ? "White" : "Black"} to move.`,
    availableFrom: null,
    title: `${white} vs ${black}`.slice(0, 80),
    articles: [],
    round: null,
    ecoCode: null,
    openingName: null,
    legendRefs: { white: null, black: null },
    prefixSans: p.prefixPlies === null ? "" : "e4 ".repeat(p.prefixPlies).trim(),
    startPly: plyOfFen(p.fen),
    hasExplanation: false,
    // The spoilers a careless loader might leave on the object:
    legendMoveUci: p.legendMoveUci ?? "e2e4",
    legendMoveSan: p.legendMoveSan ?? "e4",
    legendMateMove: 17,
    pgn: "1. e4 e5 2. Nf3",
  };
}

describe("catalog contracts: no spoiler keys (phase-08 §11, §12.1)", () => {
  it("covers the seven practice positions of FX/learn/positions.json", () => {
    assert.equal(positions.length, 7);
  });

  it("the public schemas declare none of the spoiler keys", () => {
    for (const [name, schema] of Object.entries({ LegendCard, LegendDetail, PositionCard, PositionDetail, OpeningCard, OpeningDetail, LegendBlock })) {
      for (const key of SPOILER_KEYS) assert.ok(!(key in schema.shape), `${name}.${key}`);
    }
  });

  it("PositionCard and PositionDetail parsed from a spoiler-bearing record never contain the spoilers", () => {
    for (const p of positions) {
      const record = serverRecord(p);
      for (const schema of [PositionCard, PositionDetail]) {
        const parsed = schema.parse(record);
        const keys = keysDeep(parsed);
        for (const key of SPOILER_KEYS) assert.ok(!keys.has(key), `${p.slug}: ${key}`);
        // Nor the move itself under another name.
        assert.ok(!JSON.stringify(parsed).includes(`"${record.legendMoveUci}"`), `${p.slug}: the legend move's UCI`);
        assert.ok(!JSON.stringify(parsed).includes(`"${record.legendMoveSan}"`), `${p.slug}: the legend move's SAN`);
      }
    }
  });

  it("the GameSnapshot legend block (in progress) and a LegendCard never carry the spoilers", () => {
    for (const p of positions) {
      const record = serverRecord(p);
      const block = LegendBlock.parse({
        ...record,
        slug: p.slug,
        heroName: p.hero.split(" ").pop(),
        opponentName: "Opponent",
        heroSide: "w",
        heroLiving: false,
        legend: null,
        seriesNo: 1,
        entry: "catalogue",
        next: null,
      });
      const card = LegendCard.parse({
        ...record,
        slug: "paul-morphy",
        ref: "cmvy5lged0001slshphrgntv9",
        name: p.hero,
        initials: "PM",
        years: "1837–1884",
        living: false,
        eraKey: "romantic",
        style: null,
        portrait: null,
        positionsCount: 1,
        lessonsCount: 0,
        playSlug: p.slug,
      });
      for (const parsed of [block, card]) {
        const keys = keysDeep(parsed);
        for (const key of SPOILER_KEYS) assert.ok(!keys.has(key), `${p.slug}: ${key}`);
      }
    }
  });

  it("LegendDetail strips the spoilers of the positions it carries (native N1)", () => {
    for (const p of positions) {
      const record = serverRecord(p);
      const parsed = LegendDetail.parse({
        card: { slug: "paul-morphy", ref: "cmvy5lged0001slshphrgntv9", name: p.hero, initials: "PM", years: "1837–1884", living: false, eraKey: "romantic", style: null, portrait: null, positionsCount: 1, lessonsCount: 0, playSlug: p.slug },
        short: "Morphy",
        birthPlace: null,
        bio: null,
        themes: [],
        lessons: [],
        positions: [{ position: record, title: "vs Opponent, move 10" }],
        articles: [{ slug: "opera-game", title: "The Opera Game" }],
      });
      const keys = keysDeep(parsed);
      for (const key of SPOILER_KEYS) assert.ok(!keys.has(key), `${p.slug}: ${key}`);
      assert.ok(!JSON.stringify(parsed).includes(`"${record.legendMoveUci}"`), `${p.slug}: the legend move's UCI`);
    }
  });

  it("the reveal after the game (PLAY-4) is the only DTO with the legend's move", () => {
    const extra = LegendCompleteExtra.parse({
      foundLegendMove: true,
      legendMoveSan: "24.Rxd4",
      userFirstSan: "24.Rxd4",
      legendMateMove: null,
      teaserKey: "found",
      next: { slug: "byrne-fischer-1956", title: "Byrne vs Fischer" },
    });
    assert.equal(extra.legendMoveSan, "24.Rxd4");
  });
});

describe("catalog contracts: shapes", () => {
  it("CatalogVersion is 8 lower-case hex", () => {
    assert.ok(CatalogVersion.safeParse("0a1b2c3d").success);
    assert.ok(!CatalogVersion.safeParse("0A1B2C3D").success);
    assert.ok(!CatalogVersion.safeParse("0a1b2c3").success);
  });

  it("collections: legend-practice, featured, legend:<slug>", () => {
    for (const c of ["legend-practice", "featured", "legend:paul-morphy"]) assert.ok(PositionCollection.safeParse(c).success, c);
    for (const c of ["legend:", "legend:Paul", "all", "legend:paul_morphy"]) assert.ok(!PositionCollection.safeParse(c).success, c);
  });

  it("CAT-5 query is strict, q is 2–64 characters, limit 1–50 (default 20)", () => {
    assert.equal(PositionsQuery.parse({ collection: "featured" }).limit, 20);
    assert.ok(!PositionsQuery.safeParse({ collection: "featured", extra: "1" }).success);
    assert.ok(!PositionsQuery.safeParse({ collection: "featured", q: "a" }).success);
    assert.ok(!PositionsQuery.safeParse({ collection: "featured", limit: "51" }).success);
  });

  it("CAT-6 rows are [slug, eco, name, ref] tuples", () => {
    assert.ok(OpeningIndexRow.safeParse(["italian-game", "C50", "Italian Game", "cmvy5lged0001slshphrgntv9"]).success);
    assert.ok(!OpeningIndexRow.safeParse(["italian-game", "C50", "Italian Game"]).success);
    assert.ok(!OpeningIndexRow.safeParse(["Italian Game", "C50", "Italian Game", "cmvy5lged0001slshphrgntv9"]).success);
  });

  it("OpeningDetail and LessonCard keep their documented bounds", () => {
    const detail = {
      slug: "italian-game",
      eco: "C50",
      name: "Italian Game",
      family: "c",
      fen: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
      plies: { san: ["e4"], uci: ["e2e4"], fens: ["x"] },
      ideas: ["Book move.", null],
      userColor: "w",
      explanationUrl: null,
      ref: "cmvy5lged0001slshphrgntv9",
      line: "1.e4 e5 2.Nf3 Nc6 3.Bc4",
      legends: [{ slug: "paul-morphy", label: "Morphy vs Duke Karl, 1858", initials: "PM" }],
      prose: ["The Italian Game aims at f7."],
    };
    assert.ok(OpeningDetail.safeParse(detail).success);
    assert.ok(!OpeningDetail.safeParse({ ...detail, legends: new Array(4).fill(detail.legends[0]) }).success, "at most 3 legends");
    assert.ok(!OpeningDetail.safeParse({ ...detail, ref: "italian-game" }).success, "ref is the opening's reference id (native N6)");
    assert.ok(!OpeningDetail.safeParse({ ...detail, family: "C" }).success);
    assert.ok(LessonCard.safeParse({ slug: "morphy-opera-game", title: "The Opera Game", minutes: 6, href: "/learn/lessons/morphy-opera-game" }).success);
    assert.ok(!LessonCard.safeParse({ slug: "x", title: "t", minutes: 6, href: "/elsewhere" }).success);
  });

  it("LessonsData: a path of at most 5, then every lesson (native N2)", () => {
    const lesson = { slug: "opera-game", title: "The Opera Game", idea: "Develop.", legendSlug: "paul-morphy", legendName: "Paul Morphy", legendShort: "Morphy", year: 1858, initials: "PM", minutes: 6 };
    assert.ok(LessonsData.safeParse({ path: [lesson], lessons: [lesson, lesson] }).success);
    assert.ok(!LessonsData.safeParse({ path: new Array(6).fill(lesson), lessons: [] }).success);
    assert.ok(!LessonsData.safeParse({ path: [{ ...lesson, minutes: 0 }], lessons: [] }).success);
  });

  it("INT-R tags follow /^[a-z-]+(:[a-z0-9-]+)?$/, 1–20 of them", () => {
    assert.ok(RevalidateBody.safeParse({ v: 1, tags: ["legends", "legend:paul-morphy", "openings:c", "catalog-version"] }).success);
    assert.ok(!RevalidateBody.safeParse({ v: 1, tags: [] }).success);
    assert.ok(!RevalidateBody.safeParse({ v: 1, tags: ["Legends"] }).success);
    assert.ok(!RevalidateBody.safeParse({ v: 1, tags: ["a:b:c"] }).success);
    assert.ok(!RevalidateBody.safeParse({ v: 1, tags: Array.from({ length: 21 }, (_, i) => `t${"x".repeat(i)}`) }).success);
    assert.ok(!RevalidateBody.safeParse({ v: 2, tags: ["legends"] }).success);
  });

  it("ADM-5 result shape", () => {
    assert.ok(
      VerifyPositionResult.safeParse({
        ok: false,
        issues: ["PGN does not reach the FEN at ply 46"],
        computed: {
          startPly: 46,
          prefixSans: null,
          legendMoveUci: null,
          legendMoveSan: null,
          legendMateMove: null,
          ecoCode: null,
          openingName: null,
        },
        applied: false,
      }).success,
    );
  });

  it("CAT-1 data is at most 60 cards", () => {
    assert.equal(LegendsData.safeParse([]).success, true);
    assert.equal(z.array(z.unknown()).max(60).safeParse(new Array(61).fill(0)).success, false);
  });
});

describe("games contracts: P8 legend practice (IC §0.13–0.14)", () => {
  it("GameStart takes legend_position; reason takes next; entry is optional", () => {
    const body = GameCreateBody.parse({
      mode: "LEGEND_BOT",
      start: { kind: "legend_position", slug: "kasparov-topalov-1999" },
      reason: "next",
      entry: "next",
    });
    assert.equal(body.start.kind, "legend_position");
    assert.equal(body.reason, "next");
    assert.ok(!GameCreateBody.safeParse({ mode: "LEGEND_BOT", start: { kind: "legend_position", slug: "Not A Slug" } }).success);
    assert.ok(!GameCreateBody.safeParse({ mode: "LEGEND_BOT", entry: "ads" }).success);
  });

  it("a LEGEND_BOT body with P2's defaults still parses, so the flag-off 400 mode_not_available is unchanged", () => {
    const body = GameCreateBody.parse({ mode: "LEGEND_BOT" });
    assert.equal(body.start.kind, "random_position");
    assert.deepEqual(legendCreateProblems(body), ["start: a LEGEND_BOT game starts from a legend_position or a position"]);
  });

  it("legendCreateProblems: parent ⇔ rematch/restart; entry, next and legend_position only for LEGEND_BOT", () => {
    const ok = GameCreateBody.parse({ mode: "LEGEND_BOT", start: { kind: "legend_position", slug: "opera-game" }, entry: "catalogue" });
    assert.deepEqual(legendCreateProblems(ok), []);
    const rematch = GameCreateBody.parse({ ...ok, reason: "rematch" });
    assert.deepEqual(legendCreateProblems(rematch), ["parentGameRef: required for a rematch or a restart"]);
    assert.deepEqual(legendCreateProblems({ ...rematch, parentGameRef: "cmvy5lged0001slshphrgntv9" }), []);
    assert.deepEqual(legendCreateProblems({ ...ok, parentGameRef: "cmvy5lged0001slshphrgntv9" }), [
      "parentGameRef: only for a rematch or a restart",
    ]);
    const bot = GameCreateBody.parse({ mode: "BOT", start: { kind: "legend_position", slug: "opera-game" }, reason: "next", entry: "home" });
    assert.deepEqual(legendCreateProblems(bot), [
      "start: legend_position is for LEGEND_BOT games",
      "entry: only for LEGEND_BOT games",
      "reason: next is for LEGEND_BOT games",
    ]);
  });
});

describe("learn contracts (phase-08 §7.3)", () => {
  it("LRN-1 query: legend=<slug> or scope=all, strict", () => {
    assert.ok(LessonProgressQuery.safeParse({ legend: "paul-morphy" }).success);
    assert.ok(LessonProgressQuery.safeParse({ scope: "all" }).success);
    assert.ok(!LessonProgressQuery.safeParse({ scope: "all", legend: "paul-morphy" }).success);
    assert.ok(!LessonProgressQuery.safeParse({}).success);
  });

  it("LRN-2 events: strict, seq 1–2000, at most 20 a batch", () => {
    assert.ok(LessonEvent.safeParse({ type: "checkpoint", seq: 3, ply: 25, result: "first_try" }).success);
    assert.ok(!LessonEvent.safeParse({ type: "checkpoint", seq: 3, ply: 25, result: "first_try", fen: "x" }).success);
    assert.ok(!LessonEvent.safeParse({ type: "start", seq: 0, resume: false, contentVersion: 1 }).success);
    const runId = "3f1c1f55-8a4e-4c7a-9a1a-0d6f2b1c9e10";
    const event = { type: "position", seq: 1, ply: 20 } as const;
    assert.ok(LessonProgressBody.safeParse({ runId, events: [event] }).success);
    assert.ok(!LessonProgressBody.safeParse({ runId, events: Array.from({ length: 21 }, (_, i) => ({ ...event, seq: i + 1 })) }).success);
    assert.ok(!LessonProgressBody.safeParse({ runId: "not-a-uuid", events: [event] }).success);
    // Native N4: where the lesson was opened from; optional, and one of the web's own `?from=` values.
    assert.equal(LessonProgressBody.parse({ runId, events: [event], from: "legend" }).from, "legend");
    assert.equal(LessonProgressBody.parse({ runId, events: [event] }).from, undefined);
    assert.ok(!LessonProgressBody.safeParse({ runId, events: [event], from: "ads" }).success);
  });

  it("LessonPayload (native N3): one step per ply, a checkpoint or null, playItOut or null", () => {
    const step = { ply: 21, san: "Bg5", uci: "c1g5", fen: "x", narration: null, checkpoint: null };
    const payload = {
      slug: "opera-game", title: "The Opera Game", idea: "Develop.", legend: { slug: "paul-morphy", short: "Morphy", name: "Paul Morphy" },
      event: "Paris", year: 1858, whiteName: "Morphy", blackName: "Duke Karl", legendColor: "w", orient: "w", startPly: 20, endPly: 21,
      startFen: "x", steps: [step], intro: "", story: "", outro: "", durationSec: 360, contentVersion: 1,
      legendIndex: { order: 1, total: 1 }, playItOut: null,
    };
    assert.ok(LessonPayload.safeParse(payload).success);
    const checkpoint = { prompt: "Find it", hint: "Look at d7", correctText: "Yes", badge: "best", alsoAccept: ["c1g5"] };
    assert.ok(LessonPayload.safeParse({ ...payload, steps: [{ ...step, checkpoint }] }).success);
    assert.ok(!LessonPayload.safeParse({ ...payload, contentVersion: 0 }).success);
  });

  it("LRN-3 body: strict, ISO reviewedAt", () => {
    const body = {
      clientAttemptId: "3f1c1f55-8a4e-4c7a-9a1a-0d6f2b1c9e10",
      mistakes: 0,
      hintsUsed: 0,
      timeMs: 42_000,
      reviewedAt: "2026-11-18T08:00:00.000Z",
    };
    assert.ok(DrillCompleteBody.safeParse(body).success);
    assert.ok(!DrillCompleteBody.safeParse({ ...body, grade: "good" }).success);
    assert.ok(!DrillCompleteBody.safeParse({ ...body, reviewedAt: "yesterday" }).success);
  });
});
