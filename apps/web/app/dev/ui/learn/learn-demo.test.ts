import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PositionCard } from "@repo/contracts/http/catalog";
import { PositionCard as PositionCardSchema } from "@repo/contracts/http/catalog";
import { GAME_DEMO_STATES, LESSON_RESUME_PLY, lessonDemoProgress, p2StateOf, stressPositions, upcomingPositions } from "./learn-demo";

// The first two rows of the practice set as the positions volume serves them (FIXTURE_POSITIONS, seed-content).
const KT: PositionCard = {
  slug: "kasparov-topalov-1999",
  title: "Kasparov vs Topalov",
  white: "Kasparov",
  black: "Topalov",
  event: "Wijk aan Zee",
  year: 1999,
  fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
  sideToMove: "w",
  heroSide: "w",
  themes: ["sacrifice"],
  blurb: null,
  tc: { initialSeconds: 300, incrementSeconds: 3 },
  label: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move.",
  availableFrom: null,
};
const BF: PositionCard = {
  ...KT,
  slug: "byrne-fischer-1956",
  title: "D. Byrne vs Fischer",
  white: "D. Byrne",
  black: "Fischer",
  event: "Rosenwald Memorial, New York",
  year: 1956,
  fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17",
  sideToMove: "b",
  heroSide: "b",
  label: "D. Byrne vs Fischer, Rosenwald Memorial, New York 1956. Black to move.",
};
const PAGE = { items: [KT, BF], titles: { [KT.slug]: "Kasparov vs Topalov", [BF.slug]: "The Game of the Century" } };

describe("learn demo helpers", () => {
  it("upcoming: only the second position moves two minutes ahead", () => {
    const now = Date.parse("2026-11-18T10:00:00.000Z");
    const out = upcomingPositions(PAGE, now);
    assert.equal(out.items[0]!.availableFrom, null);
    assert.equal(out.items[1]!.availableFrom, "2026-11-18T10:02:00.000Z");
    assert.equal(PAGE.items[1]!.availableFrom, null, "the input is not mutated");
  });

  it("stress: 20-character names, 80-character titles, rows still valid PositionCards", () => {
    const out = stressPositions(PAGE);
    for (const p of out.items) {
      assert.equal(p.white.length, 20);
      assert.equal(p.black.length, 20);
      PositionCardSchema.parse(p);
    }
    for (const t of Object.values(out.titles)) assert.equal(t.length, 80);
  });

  it("every game demo state maps to a P2 design state, the two variants on your_move", () => {
    for (const s of GAME_DEMO_STATES) {
      const m = p2StateOf(s);
      assert.ok(!["engine_failed", "other_tab"].includes(m.state));
    }
    assert.deepEqual(p2StateOf("engine_failed"), { state: "your_move", variant: "engine_error" });
    assert.deepEqual(p2StateOf("other_tab"), { state: "your_move", variant: "other_tab" });
    assert.deepEqual(p2StateOf("check"), { state: "check", variant: null });
  });

  it("lesson progress: none for narrating, one ply before the first checkpoint for guess, ply 22 for resume", () => {
    const cp = { prompt: "", hint: "", correctText: "", badge: "best", alsoAccept: [] };
    const steps = [19, 24, 25, 31].map((ply) => ({ ply, san: "", uci: "", fen: "", narration: null, checkpoint: ply === 25 || ply === 31 ? cp : null }));
    const payload = { steps, contentVersion: 3 };
    assert.equal(lessonDemoProgress("narrating", payload), null);
    assert.deepEqual(lessonDemoProgress("guess", payload), { status: "IN_PROGRESS", lastPly: 24, contentVersion: 3, checkpoints: {} });
    assert.equal(lessonDemoProgress("resume", payload)!.lastPly, LESSON_RESUME_PLY);
  });
});
