// The P8 JSON column shapes (phase-08 plan 6.1): LegendNotesV1, MoveNotesV1, LessonCheckpointsV1 validate on write
// (size limits, alignment, enums) and read leniently; GameMetaV1 gains only optional `entry` / `restarted`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildGameMeta,
  buildLegendNotes,
  buildLessonCheckpoints,
  buildMoveNotes,
  GAME_META_ENTRIES,
  LEGEND_NOTES_MAX_BYTES,
  parseGameMeta,
  parseLegendNotes,
  parseLessonCheckpoints,
  parseMoveNotes,
} from "./index";

describe("LegendNotesV1", () => {
  const notes = { v: 1, notes: [{ ply: 49, text: "Kxa3 walks into the net.", verified: true }, { ply: 47, text: "Rxd4 is the sacrifice.", verified: true }] };
  it("sorts by ply and refuses duplicates, a newer version and an oversize value", () => {
    assert.deepEqual(buildLegendNotes(notes).notes.map((n) => n.ply), [47, 49]);
    assert.throws(() => buildLegendNotes({ v: 1, notes: [notes.notes[0], notes.notes[0]] }));
    assert.throws(() => buildLegendNotes({ ...notes, v: 2 }));
    const big = Array.from({ length: 30 }, (_, i) => ({ ply: i + 1, text: "x".repeat(200), verified: false }));
    assert.ok(JSON.stringify({ v: 1, notes: big }).length > LEGEND_NOTES_MAX_BYTES);
    assert.throws(() => buildLegendNotes({ v: 1, notes: big }));
  });
  it("reads leniently", () => {
    assert.equal(parseLegendNotes(null), null);
    assert.equal(parseLegendNotes({ v: 2, notes: [] }), null);
    assert.equal(parseLegendNotes("garbage"), null);
    assert.equal(parseLegendNotes(notes)?.notes.length, 2);
  });
});

describe("MoveNotesV1", () => {
  const ten = { v: 1, notes: Array.from({ length: 10 }, (_, i) => `note ${i + 1}`) };
  it("checks one note per ply when the line length is given, and the 200-char cap", () => {
    assert.equal(buildMoveNotes(ten, 10).notes.length, 10);
    assert.throws(() => buildMoveNotes(ten, 9), /one note per ply/);
    assert.throws(() => buildMoveNotes({ v: 1, notes: ["x".repeat(201)] }));
    assert.throws(() => buildMoveNotes({ v: 1, notes: [] }));
  });
  it("refuses a value over 4 KB and reads leniently", () => {
    assert.throws(() => buildMoveNotes({ v: 1, notes: Array.from({ length: 25 }, () => "y".repeat(200)) }));
    assert.equal(parseMoveNotes(undefined), null);
    assert.equal(parseMoveNotes({ v: 1, notes: [1] }), null);
    assert.deepEqual(parseMoveNotes(ten), ten);
  });
});

describe("LessonCheckpointsV1", () => {
  it("accepts the design's run and orders the plies", () => {
    assert.deepEqual(Object.keys(buildLessonCheckpoints({ "33": "first_try", "25": "first_try", "31": "hint" })), ["25", "31", "33"]);
    assert.deepEqual(buildLessonCheckpoints({}), {});
  });
  it("refuses a non-ply key, an unknown result and an oversize map", () => {
    assert.throws(() => buildLessonCheckpoints({ v: "first_try" }));
    assert.throws(() => buildLessonCheckpoints({ "0": "first_try" }));
    assert.throws(() => buildLessonCheckpoints({ "25": "lucky" }));
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [String(i + 1), "shown"]));
    assert.throws(() => buildLessonCheckpoints(many));
  });
  it("reads leniently", () => {
    assert.equal(parseLessonCheckpoints(null), null);
    assert.equal(parseLessonCheckpoints({ "25": "nope" }), null);
    assert.deepEqual(parseLessonCheckpoints({ "25": "after_wrong" }), { "25": "after_wrong" });
  });
});

describe("GameMetaV1 (M8 optional keys)", () => {
  const base = { v: 1 as const, header: "Opera Game", prefixSan: ["e4"], prefixStartMoveNo: 1, position: null };
  it("keeps `entry` and `restarted` when present and stays valid without them", () => {
    const m = buildGameMeta({ ...base, entry: "catalogue", restarted: true });
    assert.equal(m.entry, "catalogue");
    assert.equal(m.restarted, true);
    const old = buildGameMeta(base);
    assert.equal(old.entry, undefined);
    assert.equal(old.restarted, undefined);
    assert.deepEqual([...GAME_META_ENTRIES], ["catalogue", "detail", "legend", "next", "home", "onboarding", "lesson", "playhub"]);
  });
  it("an unknown entry is refused on write and the whole value reads as null (older readers strip unknown keys)", () => {
    assert.throws(() => buildGameMeta({ ...base, entry: "nowhere" as never }));
    assert.equal(parseGameMeta({ ...base, entry: "nowhere" }), null);
    assert.equal(parseGameMeta({ ...base, futureKey: 1 })?.header, "Opera Game");
  });
});
