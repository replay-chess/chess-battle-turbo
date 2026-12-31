// The lesson player's pure helpers (phase-08 plan S7, §5.3 S7 "Response handling"): the resume state with the earlier
// run's answers kept (the server keeps the same ones, lib/learn/progress.server.ts), the player lines' initials, the
// phone title, and the LRN-1 cache merge of an LRN-2 answer. The lesson is the Opera Game's real script (the J7 build
// of content/lessons/morphy-opera-game.json, replayed from the committed PGN with chess.js); no React, no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { LessonPayload, LessonProgressSummary } from "@repo/contracts/http/learn";
import { pgnSans, replaySans } from "@repo/chess-training/opening/line";

const { initialLessonState, initialsOf, shortTitle, mergeProgress, readLessonHints, writeLessonHints } = await import("./player-state");

const WEB = path.resolve(import.meta.dirname, "../../..");
const content = JSON.parse(readFileSync(path.join(WEB, "content/lessons/morphy-opera-game.json"), "utf8")) as {
  startPly: number;
  endPly: number;
  intro: string;
  story: string;
  outro: string;
  narration: Record<string, string>;
  checkpoints: { ply: number; prompt: string; hint: string; correctText: string; badge: string }[];
};
const plies = replaySans(pgnSans(readFileSync(path.join(WEB, "content/lessons/sources/morphy-opera-game.pgn"), "utf8")));

const OPERA: LessonPayload = {
  slug: "morphy-opera-game",
  title: "The Opera Game",
  idea: "Development beats material",
  legend: { slug: "paul-morphy", short: "Morphy", name: "Paul Morphy" },
  event: "Paris",
  year: 1858,
  whiteName: "Paul Morphy",
  blackName: "Duke of Brunswick & Count Isouard",
  legendColor: "w",
  orient: "w",
  startPly: content.startPly,
  endPly: content.endPly,
  startFen: plies[content.startPly - 1]!.fen,
  steps: plies.slice(content.startPly, content.endPly).map((p, i) => {
    const ply = content.startPly + i + 1;
    const cp = content.checkpoints.find((c) => c.ply === ply);
    return {
      ply,
      san: p.san,
      uci: p.uci,
      fen: p.fen,
      narration: content.narration[String(ply)] ?? null,
      checkpoint: cp ? { prompt: cp.prompt, hint: cp.hint, correctText: cp.correctText, badge: cp.badge, alsoAccept: [] } : null,
    };
  }),
  intro: content.intro,
  story: content.story,
  outro: content.outro,
  durationSec: 240,
  contentVersion: 1,
  legendIndex: { order: 1, total: 1 },
  playItOut: { positionSlug: "opera-game", fromMove: 10 },
};

describe("initialLessonState", () => {
  it("a fresh visit starts at startPly, watching, with a start event of a new run", () => {
    const s = initialLessonState(OPERA, null, "run-a", 1_000);
    assert.equal(s.pl, 18);
    assert.equal(s.phase, "watch");
    assert.deepEqual(s.events, [{ type: "start", seq: 1, resume: false, contentVersion: 1 }]);
  });

  it("an in-progress row of the same version resumes at its current challenge with that run's earlier answers kept", () => {
    // fix-r3: saved at ply 28 (between challenges 1 and 2) → the start of challenge 2 (its prompt, ply 30), in guess.
    const s = initialLessonState(OPERA, { status: "IN_PROGRESS", lastPly: 28, contentVersion: 1, checkpoints: { "25": "hint" } }, "run-b", 1_000);
    assert.equal(s.pl, 30);
    assert.equal(s.phase, "guess");
    assert.deepEqual(s.results, { 25: "hint" });
    assert.equal(s.hints, 1);
    assert.deepEqual(s.events[0], { type: "start", seq: 1, resume: true, contentVersion: 1 });
  });

  it("a resume right before a checkpoint opens in guess; a changed version or a completed row starts over", () => {
    assert.equal(initialLessonState(OPERA, { status: "IN_PROGRESS", lastPly: 24, contentVersion: 1, checkpoints: {} }, "r", 0).phase, "guess");
    assert.equal(initialLessonState(OPERA, { status: "IN_PROGRESS", lastPly: 24, contentVersion: 2, checkpoints: {} }, "r", 0).pl, 18);
    assert.equal(initialLessonState(OPERA, { status: "COMPLETED", lastPly: null, contentVersion: 1, checkpoints: { "25": "hint" } }, "r", 0).pl, 18);
  });
});

describe("player lines", () => {
  it("initials and the phone title", () => {
    assert.equal(initialsOf("Duke of Brunswick & Count Isouard"), "DI");
    assert.equal(initialsOf("Paul Morphy"), "PM");
    assert.equal(initialsOf("Morphy"), "M");
    assert.equal(shortTitle("The Opera Game"), "Opera Game");
  });
});

describe("mergeProgress (LRN-2 answer → the cached LRN-1 summary)", () => {
  const summary: LessonProgressSummary = {
    legends: [
      { legendSlug: "paul-morphy", legendShort: "Morphy", done: 0, total: 1, nextSlug: "morphy-opera-game", lessons: [{ slug: "morphy-opera-game", status: "in_progress", bestStars: 0 }] },
      { legendSlug: "other", legendShort: "Other", done: 0, total: 0, nextSlug: null, lessons: [] },
    ],
  };
  it("completes the lesson, counts it done, moves next on; other legends untouched; no cache stays no cache", () => {
    const out = { status: "completed" as const, lastPly: null, stars: 2, bestStars: 2, attempts: 1, milestone: "first_lesson" as const, next: null, planDone: 4 };
    const merged = mergeProgress(summary, "paul-morphy", "morphy-opera-game", out)!;
    assert.deepEqual(merged.legends[0], {
      legendSlug: "paul-morphy",
      legendShort: "Morphy",
      done: 1,
      total: 1,
      nextSlug: null,
      lessons: [{ slug: "morphy-opera-game", status: "completed", bestStars: 2 }],
    });
    assert.equal(merged.legends[1], summary.legends[1]);
    assert.equal(mergeProgress(undefined, "paul-morphy", "morphy-opera-game", out), undefined);
    // Another shape under the key (a reader that stored a picked row): no merge, the caller invalidates instead.
    assert.equal(mergeProgress({ done: 0, total: 1, nextSlug: null } as never, "paul-morphy", "morphy-opera-game", out), undefined);
  });
});

describe("hints used before leaving (2026-12-15 staging)", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
  };
  it("round-trips the open checkpoints' hints per lesson and content version; empty removes the entry", () => {
    const store = mem();
    writeLessonHints(store, "morphy-opera-game", 1, [31]);
    assert.deepEqual(readLessonHints(store, "morphy-opera-game", 1), [31]);
    assert.deepEqual(readLessonHints(store, "morphy-opera-game", 2), [], "another content version: stale");
    assert.deepEqual(readLessonHints(store, "other", 1), []);
    writeLessonHints(store, "morphy-opera-game", 1, []);
    assert.equal(store.m.size, 0);
  });
  it("ignores junk and a throwing store", () => {
    const store = mem();
    store.setItem("rc:lesson-hints:x", "{not json");
    assert.deepEqual(readLessonHints(store, "x", 1), []);
    store.setItem("rc:lesson-hints:x", JSON.stringify({ v: 1, plies: [31, "a", -2, 1.5] }));
    assert.deepEqual(readLessonHints(store, "x", 1), [31]);
    const boom = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    assert.deepEqual(readLessonHints(boom, "x", 1), []);
    assert.doesNotThrow(() => writeLessonHints(boom, "x", 1, [31]));
    assert.deepEqual(readLessonHints(null, "x", 1), []);
  });
});
