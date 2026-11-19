// The lesson slot resolvers' pure cores and the Learn DAL's joins (phase-08 plan §12.1 `slots.test.ts`, §8.7 resolver
// table, D8-11). The Opera Game row is the J7 build of content/lessons/morphy-opera-game.json (themes sacrifice, pin,
// mate). The other rows are unit-test data for the ordering rules only (a fork-tagged lesson, a second Morphy lesson,
// a lesson outside the path), not catalogue content. The resolvers on Postgres: test/api/learn/lessons.contract.int.test.ts.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LessonIndexRow } from "@/lib/data/catalog/volumes";

const { lessonCardOf, lessonCardTitle, lessonForPattern, lessonMinutes, lessonSub, planLessonOf, slotOrder } = await import("./slots.server");
const { legendSummaryOf, nextLessonOf, summaryOf, isFirstLessonMilestone } = await import("@/lib/data/learn");
const { PATTERN_THEMES, themesForPattern } = await import("./pattern-themes");

const row = (o: Partial<LessonIndexRow> & Pick<LessonIndexRow, "id" | "slug">): LessonIndexRow => ({
  legendSlug: "paul-morphy",
  legendName: "Paul Morphy",
  legendShort: "Morphy",
  title: "Test lesson",
  idea: "test idea",
  themes: [],
  legendOrder: 1,
  pathOrder: null,
  durationSec: 240,
  contentVersion: 1,
  startPly: 0,
  endPly: 10,
  checkpointPlies: [5],
  whiteName: "White",
  blackName: "Black",
  year: 1900,
  positionSlug: null,
  playItOutPly: null,
  ...o,
});

const OPERA = row({
  id: "1",
  slug: "morphy-opera-game",
  title: "The Opera Game",
  themes: ["sacrifice", "pin", "mate"],
  legendOrder: 2,
  pathOrder: 1,
  durationSec: 240,
  startPly: 18,
  endPly: 33,
  checkpointPlies: [25, 31, 33],
  whiteName: "Paul Morphy",
  blackName: "Duke of Brunswick & Count Isouard",
  year: 1858,
  positionSlug: "opera-game",
  playItOutPly: 18,
});
const FORK_PATH = row({ id: "2", slug: "test-fork-path", title: "The Fork Game", themes: ["fork"], legendSlug: "test-legend", legendShort: "Tester", legendName: "Test Tester", legendOrder: 1, pathOrder: 2 });
const FORK_LATE = row({ id: "3", slug: "test-fork-late", title: "Another Fork", themes: ["fork", "pin"], legendOrder: 3, pathOrder: null });
const MORPHY_ONE = row({ id: "4", slug: "test-morphy-first", title: "First Lesson", legendOrder: 1, pathOrder: null });
const ALL = [OPERA, FORK_PATH, FORK_LATE, MORPHY_ONE];
const NONE = new Set<string>();

describe("small helpers", () => {
  it("minutes, sub line, title", () => {
    assert.equal(lessonMinutes(240), 4);
    assert.equal(lessonMinutes(10), 1);
    assert.equal(lessonMinutes(10_000), 60);
    assert.equal(lessonSub(OPERA), "Paul Morphy vs Duke of Brunswick & Count Isouard, 1858");
    assert.equal(lessonCardTitle(OPERA, "fork"), "forks in Morphy's Opera Game");
    assert.equal(lessonCardTitle(OPERA, null), "Morphy's Opera Game");
    assert.ok(lessonCardTitle({ ...OPERA, title: "x".repeat(100) }, "fork").length <= 80);
  });

  it("slot order: pathOrder (nulls last), legendOrder, id", () => {
    assert.deepEqual([FORK_LATE, MORPHY_ONE, FORK_PATH, OPERA].sort(slotOrder).map((l) => l.slug), ["morphy-opera-game", "test-fork-path", "test-morphy-first", "test-fork-late"]);
  });
});

describe("nextLessonForPlan core (planLessonOf)", () => {
  it("is the first path lesson not completed", () => {
    assert.equal(planLessonOf(ALL, NONE, "fork")?.slug, "morphy-opera-game");
    assert.equal(planLessonOf(ALL, new Set(["1"]), "fork")?.slug, "test-fork-path");
  });
  it("falls back to a not-completed lesson on the focus theme once the path is done", () => {
    assert.equal(planLessonOf(ALL, new Set(["1", "2"]), "fork")?.slug, "test-fork-late");
  });
  it("is null when nothing is left", () => {
    assert.equal(planLessonOf(ALL, new Set(["1", "2", "3"]), "fork"), null);
    assert.equal(planLessonOf(ALL, new Set(["1", "2"]), null), null);
    assert.equal(planLessonOf([], NONE, "fork"), null);
  });
});

describe("lessonCardFor core (lessonCardOf)", () => {
  it("prefers the theme's lessons, in slot order, the first not completed", () => {
    const r = lessonCardOf(ALL, NONE, "fork", "summary")!;
    assert.equal(r.themeMatched, true);
    assert.deepEqual(r.card, {
      slug: "test-fork-path",
      title: "forks in Tester's Fork Game",
      sub: "White vs Black, 1900",
      minutes: 4,
      href: "/learn/lessons/test-fork-path?from=summary",
    });
    assert.equal(lessonCardOf(ALL, new Set(["2"]), "fork", "bank")?.card.slug, "test-fork-late");
  });
  it("falls back to the first tagged lesson when all are completed", () => {
    assert.equal(lessonCardOf(ALL, new Set(["2", "3"]), "fork", "summary")?.card.slug, "test-fork-path");
  });
  it("without a tagged lesson: the plan's lesson, titled without the theme, href carrying `from`", () => {
    const r = lessonCardOf([OPERA], NONE, "fork", "bank")!;
    assert.equal(r.themeMatched, false);
    assert.equal(r.card.title, "Morphy's Opera Game");
    assert.equal(r.card.href, "/learn/lessons/morphy-opera-game?from=bank");
    assert.equal(lessonCardOf([OPERA], new Set(["1"]), "fork", "bank"), null);
  });
  it("the Opera Game's own themes match", () => {
    const r = lessonCardOf([OPERA], NONE, "pin", "summary")!;
    assert.equal(r.themeMatched, true);
    assert.equal(r.card.title, "pins in Morphy's Opera Game");
  });
});

describe("resolveLessonForPattern core (lessonForPattern)", () => {
  it("'fork' → the fork lesson first in slot order; a theme of the Opera Game → the Opera Game", () => {
    assert.deepEqual(lessonForPattern(ALL, "fork"), { slug: "test-fork-path", title: "The Fork Game", sub: "White vs Black, 1900" });
    assert.equal(lessonForPattern(ALL, "sacrifice")?.slug, "morphy-opera-game");
  });
  it("an rc: pattern maps through PATTERN_THEMES (empty in v1) → null", () => {
    assert.deepEqual(PATTERN_THEMES, {});
    assert.deepEqual(themesForPattern("rc:timePressure"), []);
    assert.equal(lessonForPattern(ALL, "rc:timePressure"), null);
  });
  it("no published lesson tagged → null (the index holds published lessons only)", () => {
    assert.equal(lessonForPattern([OPERA], "fork"), null);
    assert.equal(lessonForPattern([], "fork"), null);
  });
});

describe("Learn DAL joins", () => {
  it("summaryOf: per legend, legend order, done/total/next and best stars", () => {
    const s = summaryOf(ALL, [
      { lessonId: "4", status: "completed", bestStars: 3 },
      { lessonId: "1", status: "in_progress", bestStars: 0 },
    ]);
    assert.deepEqual(s.legends.map((l) => l.legendSlug), ["paul-morphy", "test-legend"]);
    const morphy = s.legends[0]!;
    assert.deepEqual(morphy.lessons, [
      { slug: "test-morphy-first", status: "completed", bestStars: 3 },
      { slug: "morphy-opera-game", status: "in_progress", bestStars: 0 },
      { slug: "test-fork-late", status: "not_started", bestStars: 0 },
    ]);
    assert.equal(morphy.done, 1);
    assert.equal(morphy.total, 3);
    assert.equal(morphy.nextSlug, "morphy-opera-game");
    assert.equal(morphy.legendShort, "Morphy");
  });

  it("legendSummaryOf: the legend's entry, or an empty one for a legend without published lessons", () => {
    const s = summaryOf([OPERA], []);
    assert.equal(legendSummaryOf(s, { slug: "paul-morphy", name: "Paul Morphy" }).legends[0]?.total, 1);
    assert.deepEqual(legendSummaryOf(s, { slug: "garry-kasparov", name: "Garry Kasparov" }), {
      legends: [{ legendSlug: "garry-kasparov", legendShort: "Kasparov", done: 0, total: 0, nextSlug: null, lessons: [] }],
    });
  });

  it("nextLessonOf (D8-11): legend order from a legend page, the path otherwise", () => {
    assert.equal(nextLessonOf(ALL, MORPHY_ONE, "legend", NONE)?.slug, "morphy-opera-game");
    assert.equal(nextLessonOf(ALL, OPERA, "legend", NONE)?.slug, "test-fork-late");
    assert.equal(nextLessonOf(ALL, FORK_LATE, "legend", NONE), null, "after the legend's last lesson");
    assert.deepEqual(nextLessonOf(ALL, OPERA, "summary", NONE), { slug: "test-fork-path", title: "The Fork Game", legendShort: "Tester" });
    assert.equal(nextLessonOf(ALL, FORK_PATH, "plan", NONE), null, "after the path's last lesson");
    assert.equal(nextLessonOf(ALL, FORK_LATE, null, new Set(["1"]))?.slug, "test-fork-path", "outside the path: the first path lesson not completed");
    assert.equal(nextLessonOf([OPERA], OPERA, "legend", NONE), null);
  });

  it("the first-lesson milestone is derived: exactly one completed lesson", () => {
    assert.equal(isFirstLessonMilestone([{ lessonId: "1", status: "completed", bestStars: 2 }]), true);
    assert.equal(isFirstLessonMilestone([{ lessonId: "1", status: "completed", bestStars: 2 }, { lessonId: "2", status: "completed", bestStars: 1 }]), false);
    assert.equal(isFirstLessonMilestone([{ lessonId: "1", status: "in_progress", bestStars: 0 }]), false);
  });
});
