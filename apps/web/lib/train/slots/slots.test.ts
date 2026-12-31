// The lesson-slot providers' pure parts (phase-08 plan §4 S13 L1, L5; §10.1): the hub's legends row, the opening
// lines row and its label, P5's frozen card shape and the once-a-day sample of `learn_lesson_slot_shown`. The
// resolvers themselves run on Postgres in slots.int.test.ts.
import "@/test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LessonProgressSummary } from "@repo/contracts/http/learn";
import { lessonRowsOf, openingLinesOf, openingLinesSql } from "./hub-learn.server";
import { firstSampleOfDay, p5Card, setSlotEventSink } from "./slot-common.server";

type Legend = LessonProgressSummary["legends"][number];
const legend = (slug: string, short: string, statuses: Legend["lessons"][number]["status"][]): Legend => {
  const lessons = statuses.map((status, i) => ({ slug: `${slug}-${i + 1}`, status, bestStars: status === "completed" ? 2 : 0 }));
  const next = lessons.find((l) => l.status !== "completed");
  return { legendSlug: slug, legendShort: short, done: lessons.filter((l) => l.status === "completed").length, total: lessons.length, nextSlug: next?.slug ?? null, lessons };
};

describe("lessonRowsOf (L1)", () => {
  const summary: LessonProgressSummary = {
    legends: [
      legend("paul-morphy", "Morphy", ["completed", "completed", "not_started", "not_started", "not_started"]),
      legend("mikhail-tal", "Tal", ["not_started", "not_started", "not_started", "not_started"]),
      legend("jose-capablanca", "Capablanca", ["not_started"]),
      legend("garry-kasparov", "Kasparov", ["in_progress", "not_started"]),
      legend("bobby-fischer", "Fischer", ["not_started"]),
    ],
  };
  const lessons = [
    { legendSlug: "paul-morphy", pathOrder: 1 },
    { legendSlug: "mikhail-tal", pathOrder: 2 },
    { legendSlug: "jose-capablanca", pathOrder: null },
    { legendSlug: "garry-kasparov", pathOrder: null },
    { legendSlug: "bobby-fischer", pathOrder: 5 },
  ];

  it("keeps legends on the path or with the member's progress, in summary order, at most three", () => {
    assert.deepEqual(lessonRowsOf(summary, lessons), [
      { legendSlug: "paul-morphy", legendShort: "Morphy", done: 2, total: 5, nextSlug: "paul-morphy-3" },
      { legendSlug: "mikhail-tal", legendShort: "Tal", done: 0, total: 4, nextSlug: "mikhail-tal-1" },
      { legendSlug: "garry-kasparov", legendShort: "Kasparov", done: 0, total: 2, nextSlug: "garry-kasparov-1" },
    ]);
  });

  it("is empty with no published lesson (the row is hidden)", () => {
    assert.deepEqual(lessonRowsOf({ legends: [] }, []), []);
  });

  it("a legend whose lessons are all done keeps nextSlug null (the row links to /legends)", () => {
    const done = { legends: [legend("paul-morphy", "Morphy", ["completed"])] };
    assert.deepEqual(lessonRowsOf(done, [{ legendSlug: "paul-morphy", pathOrder: 1 }]), [
      { legendSlug: "paul-morphy", legendShort: "Morphy", done: 1, total: 1, nextSlug: null },
    ]);
  });
});

describe("openingLinesOf (L5)", () => {
  const now = new Date("2026-11-18T10:00:00Z");

  it("no opening card: zero, no label", () => {
    assert.deepEqual(openingLinesOf(undefined, now, "UTC"), { due: 0, total: 0, nextDueLabel: null });
    assert.deepEqual(openingLinesOf({ due: 0, total: 0, nextDue: null, dayStartHour: null }, now, "UTC"), { due: 0, total: 0, nextDueLabel: null });
  });

  it("lines due: the count, no next-due label", () => {
    assert.deepEqual(openingLinesOf({ due: 2, total: 3, nextDue: new Date("2026-11-17T08:00:00Z"), dayStartHour: 4 }, now, "UTC"), {
      due: 2,
      total: 3,
      nextDueLabel: null,
    });
  });

  it("nothing due: the next due on the member's training day, in their zone", () => {
    const r = openingLinesOf({ due: 0, total: 1, nextDue: "2026-11-19T08:00:00.000Z", dayStartHour: 4 }, now, "UTC");
    assert.deepEqual(r, { due: 0, total: 1, nextDueLabel: "Tomorrow 08:00" });
    const kolkata = openingLinesOf({ due: 0, total: 1, nextDue: new Date("2026-11-19T02:30:00Z"), dayStartHour: 4 }, now, "Asia/Kolkata");
    assert.equal(kolkata.nextDueLabel, "Tomorrow 08:00");
  });

  it("the statement reads the member's OPENING deck only, with the suspension rule", () => {
    const sql = openingLinesSql(7n, now);
    assert.match(sql.sql, /deck = 'OPENING'/);
    assert.match(sql.sql, /"suspendedUntil" IS NULL/);
    assert.ok(sql.values.includes(7n));
  });
});

describe("p5Card", () => {
  it("drops P8's sub and keeps P5's four fields", () => {
    assert.deepEqual(p5Card({ slug: "morphy-opera-game", title: "Morphy’s Opera Game", minutes: 4, href: "/learn/lessons/morphy-opera-game?from=bank", sub: "x" } as never), {
      slug: "morphy-opera-game",
      title: "Morphy’s Opera Game",
      minutes: 4,
      href: "/learn/lessons/morphy-opera-game?from=bank",
    });
  });

  it("cuts a title over 80 characters", () => {
    const c = p5Card({ slug: "a", title: "y".repeat(95), minutes: 1, href: "/learn/lessons/a?from=summary" });
    assert.equal(c.title.length, 80);
    assert.ok(c.title.endsWith("…"));
  });
});

describe("firstSampleOfDay (learn_lesson_slot_shown, 1 per member, slot and day)", () => {
  it("samples the first sighting per member, slot and UTC day", () => {
    const restore = setSlotEventSink(() => undefined);
    try {
      const d1 = new Date("2026-11-18T09:00:00Z");
      assert.equal(firstSampleOfDay("u1", "summary", d1), true);
      assert.equal(firstSampleOfDay("u1", "summary", new Date("2026-11-18T23:59:00Z")), false);
      assert.equal(firstSampleOfDay("u1", "bank_caughtup", d1), true, "another slot");
      assert.equal(firstSampleOfDay("u2", "summary", d1), true, "another member");
      assert.equal(firstSampleOfDay("u1", "summary", new Date("2026-11-19T00:01:00Z")), true, "the next day");
    } finally {
      restore();
    }
  });
});
