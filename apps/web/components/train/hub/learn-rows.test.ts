// The hub's Learn rows (phase-08 plan §4 S13 L1, L5): hidden without data, the board's wording, the targets.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { caughtUpLines } from "@/components/train/slots/LessonCardSlot";
import { legendLessonsModel, openingLinesModel } from "./learn-rows";

describe("legendLessonsModel (L1)", () => {
  it("reads as the board and opens the first next lesson from Train", () => {
    assert.deepEqual(
      legendLessonsModel([
        { legendSlug: "paul-morphy", legendShort: "Morphy", done: 2, total: 5, nextSlug: "morphy-opera-game" },
        { legendSlug: "mikhail-tal", legendShort: "Tal", done: 0, total: 4, nextSlug: "tal-first" },
      ]),
      { sub: "Morphy 2 of 5 · Tal 0 of 4", href: "/learn/lessons/morphy-opera-game?from=train" },
    );
  });

  it("links the catalogue when nothing is next", () => {
    assert.equal(legendLessonsModel([{ legendSlug: "paul-morphy", legendShort: "Morphy", done: 1, total: 1, nextSlug: null }]).href, "/legends");
  });
});

describe("openingLinesModel (L5)", () => {
  it("is hidden without the field (learn-v3 off) or a saved line", () => {
    assert.equal(openingLinesModel(undefined), null);
    assert.equal(openingLinesModel({ due: 0, total: 0, nextDueLabel: null }), null);
  });

  it("starts a session when lines are due", () => {
    assert.deepEqual(openingLinesModel({ due: 3, total: 4, nextDueLabel: null }), { kind: "start", sub: "3 due" });
  });

  it("says when the next line is due, and opens the guide", () => {
    assert.deepEqual(openingLinesModel({ due: 0, total: 2, nextDueLabel: "Tomorrow 08:00" }), {
      kind: "link",
      sub: "Next due Tomorrow 08:00",
      href: "/learn/openings",
    });
    assert.equal(openingLinesModel({ due: 0, total: 1, nextDueLabel: null })?.sub, "1 line saved");
  });
});

describe("caughtUpLines (L4, C-06)", () => {
  it("a lesson on the bank's top theme: the board's wording", () => {
    assert.deepEqual(caughtUpLines({ title: "pins in Morphy’s Opera Game", minutes: 4 }, "Pins"), {
      heading: "Legend lesson on your top theme",
      sub: "Morphy’s Opera Game · 4 min",
    });
  });

  it("no theme match: the fallback heading over the title", () => {
    assert.deepEqual(caughtUpLines({ title: "Morphy’s Opera Game", minutes: 4 }, "Forks"), { heading: "Legend lesson", sub: "Morphy’s Opera Game · 4 min" });
    assert.equal(caughtUpLines({ title: "Morphy’s Opera Game", minutes: 4 }, undefined).heading, "Legend lesson");
  });
});
