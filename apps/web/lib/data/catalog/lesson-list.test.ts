// The published lessons as list rows (native 09 N2, `GET /api/catalog/lessons` and `/learn/legends`).
import "../../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LessonsData } from "@repo/contracts/http/catalog";
import type { LessonIndexRow } from "./volumes";

const { lessonsDataOf } = await import("./lesson-list");

const lesson = (over: Partial<LessonIndexRow> & Pick<LessonIndexRow, "slug" | "legendSlug">): LessonIndexRow =>
  ({
    title: `Title of ${over.slug}`,
    idea: "One idea.",
    legendName: over.legendSlug === "paul-morphy" ? "Paul Morphy" : "Garry Kasparov",
    legendShort: over.legendSlug === "paul-morphy" ? "Morphy" : "Kasparov",
    year: 1858,
    pathOrder: null,
    legendOrder: 1,
    durationSec: 240,
    ...over,
  }) as LessonIndexRow;

const LEGENDS = [{ slug: "garry-kasparov", initials: "GK" }, { slug: "paul-morphy", initials: "PM" }];

describe("lessonsDataOf", () => {
  it("path: the pathOrder rows only, in order, at most five; lessons: the legends' order, then legendOrder; a contract body", () => {
    const rows = [
      lesson({ slug: "m2", legendSlug: "paul-morphy", legendOrder: 2, pathOrder: 2 }),
      lesson({ slug: "m1", legendSlug: "paul-morphy", legendOrder: 1, pathOrder: 6 }),
      lesson({ slug: "k1", legendSlug: "garry-kasparov", pathOrder: 1 }),
      lesson({ slug: "z1", legendSlug: "hidden-legend", pathOrder: 3 }),
      ...[4, 5].map((n) => lesson({ slug: `k${n}`, legendSlug: "garry-kasparov", legendOrder: n, pathOrder: n })),
      lesson({ slug: "k9", legendSlug: "garry-kasparov", legendOrder: 9 }),
    ];
    const data = LessonsData.parse(lessonsDataOf(rows, LEGENDS));
    assert.deepEqual(data.path.map((l) => l.slug), ["k1", "m2", "z1", "k4", "k5"]);
    assert.deepEqual(data.lessons.map((l) => l.slug), ["k1", "k4", "k5", "k9", "m1", "m2", "z1"], "an unlisted legend's lessons come last");
    assert.equal(data.path[0]!.initials, "GK");
    assert.equal(rows[0]!.slug, "m2", "the cached rows are not reordered");
  });

  it("minutes are whole, 1 to 60", () => {
    const minutes = (durationSec: number) => lessonsDataOf([lesson({ slug: "a", legendSlug: "paul-morphy", durationSec })], LEGENDS).lessons[0]!.minutes;
    assert.deepEqual([minutes(5), minutes(240), minutes(250), minutes(99_999)], [1, 4, 4, 60]);
  });

  it("no lessons: two empty lists", () => {
    assert.deepEqual(lessonsDataOf([], LEGENDS), { path: [], lessons: [] });
  });
});
