// The coach fixtures are valid API payloads: every context, ply view, message, quota and scripted stream parses with
// the contract's zod schemas, and every stream keeps the §7.3 order guarantees. (Tests may import zod; the fixtures
// module itself imports contract types only.)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CoachContext,
  CoachFallbackView,
  CoachMessageView,
  CoachQuota,
  CoachStreamEvent,
  FALLBACK_REASONS,
  PlyView,
  coachStreamProblems,
} from "@repo/contracts/http/coach";
import { engineLineMoves } from "@repo/chess-analysis/coach/engine-line";
import { fallbackText } from "@/lib/coach/copy";
import { SseParser } from "@/lib/sse";
import {
  DEMO_STATES,
  G01_ENGINE_LINE,
  QUOTA_FIXTURES,
  STRESS_OPPONENT,
  STRESS_QUESTION,
  fixtureContext,
  fixtureFallback,
  fixtureFrames,
  fixtureMessages,
  fixtureQuota,
  framesToSse,
  g01PlyView,
  generalPlyView,
  stressSuggestions,
  type StreamScript,
} from "./fixtures";

const SCRIPTS: StreamScript[] = [
  { kind: "answer", key: "why_marked" },
  { kind: "answer", key: "plan" },
  { kind: "answer", key: "legend_style" },
  { kind: "answer", key: "what_if" },
  { kind: "answer", key: "why_marked", replay: true },
  { kind: "answer", key: "why_marked", quota: "day" },
  { kind: "regenerate", key: "plan" },
  ...FALLBACK_REASONS.map((reason) => ({ kind: "fallback", reason }) as const),
  { kind: "error", code: "upstream_error" },
  { kind: "error", code: "upstream_timeout" },
  { kind: "stored" },
];

describe("coach fixtures", () => {
  it("G-01's ply view is the board's: after 18…Bg3, White to move, Explain 19.Qd2, the board's chips", () => {
    const view = PlyView.parse(g01PlyView());
    assert.equal(view.ply, 36);
    assert.equal(view.position.label, "After 18…Bg3 · White to move");
    assert.equal(view.position.fen, "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19");
    assert.deepEqual(view.position.lastMove, { from: "d6", to: "g3", san: "Bg3" });
    assert.equal(view.explain?.question, "Why was 19.Qd2 a miss?");
    assert.deepEqual(
      view.suggestions.map((s) => s.label),
      ["Why was 19.Qd2 a miss?", "What’s the plan here?", "What if Nd5?"],
    );
    assert.deepEqual(G01_ENGINE_LINE.san, ["Rxf5", "Bh2+", "Kh1"]);
    assert.equal(PlyView.parse(g01PlyView({ explain: false })).explain, null);
    PlyView.parse(g01PlyView({ ply: 0 }));
    const general = PlyView.parse(generalPlyView());
    assert.equal(general.explain, null);
    assert.ok(general.suggestions.some((s) => s.label === "Why did I lose my last game?"));
    assert.ok(!general.suggestions.some((s) => s.key === "study_week"), "P6 not merged: no weakness chip");
    PlyView.parse(stressSuggestions(g01PlyView()));
  });

  it("contexts parse for every scope, history, quota, analysis and stress combination", () => {
    for (const scope of ["game", "general"] as const) {
      for (const history of [0, 3]) {
        for (const quota of QUOTA_FIXTURES) {
          for (const stress of [false, true]) {
            const ctx = CoachContext.parse(fixtureContext({ scope, history, quota, stress }));
            assert.equal(ctx.messages.length, history * 2);
            assert.equal(ctx.thread === null, history === 0);
            assert.equal(ctx.game === null, scope === "general");
          }
        }
      }
    }
    assert.equal(fixtureContext({ analysis: "running" }).analysis.status, "running");
    assert.equal(fixtureContext({ stress: true }).game?.opponentName, STRESS_OPPONENT);
    assert.equal(STRESS_QUESTION.length, 500);
  });

  it("quota fixtures: reset instants and labels per cap", () => {
    for (const q of QUOTA_FIXTURES) CoachQuota.parse(fixtureQuota(q));
    // 10:00 UTC on 18 Nov = 15:30 in Kolkata: the day resets at 18:30 UTC, the month on 1 Dec 00:00 IST.
    assert.equal(fixtureQuota("day").resetsAt, "2026-11-18T18:30:00.000Z");
    assert.equal(fixtureQuota("month").resetsAt, "2026-11-30T18:30:00.000Z");
    assert.equal(fixtureQuota("trial").period, "trial");
    assert.equal(fixtureQuota("ok").label, "ENGINE-CHECKED ANSWERS");
    assert.equal(fixtureQuota("low").label, "3 LEFT TODAY");
  });

  it("messages and fallbacks parse; history answers are verified", () => {
    for (const m of fixtureMessages(4)) CoachMessageView.parse(m);
    assert.ok(fixtureMessages(2).filter((m) => m.role === "coach").every((m) => m.verified && m.sentences.every((x) => x.v)));
    for (const reason of FALLBACK_REASONS) {
      const f = CoachFallbackView.parse(fixtureFallback(reason));
      assert.ok(f.text.startsWith("I’m not certain about this one."));
    }
    assert.match(fixtureFallback("upstream").text, /19\.Rxf5 Bh2\+ 20\.Kh1 \(\+2\.9\)\. The coach is offline right now/);
  });

  it("fallback texts are the server's (lib/coach/copy.ts fallbackText) for every reason, the stored line included", () => {
    const line = { moves: engineLineMoves(G01_ENGINE_LINE), evalText: G01_ENGINE_LINE.evalText };
    for (const reason of FALLBACK_REASONS) {
      assert.equal(fixtureFallback(reason).text, fallbackText(reason, line, "Nd5"), reason);
      assert.deepEqual(fixtureFallback(reason).engineLine, G01_ENGINE_LINE, reason);
    }
  });

  it("every scripted stream is valid frame by frame and keeps the §7.3 order guarantees", () => {
    for (const script of SCRIPTS) {
      const frames = fixtureFrames(script);
      for (const f of frames) CoachStreamEvent.parse(f);
      assert.deepEqual(coachStreamProblems(frames), [], JSON.stringify(script));
    }
  });

  it("the wire form round-trips through the client parser", () => {
    const frames = fixtureFrames({ kind: "regenerate", key: "why_marked" });
    const parsed = new SseParser().push(framesToSse(frames));
    assert.deepEqual(
      parsed.map((m) => ({ event: m.event, data: JSON.parse(m.data) })),
      frames.map((f) => ({ event: f.event, data: f.data })),
    );
    assert.equal(parsed.at(-1)?.id, String(frames.length - 1));
  });

  it("the demo route's 11 states (§4.9)", () => {
    assert.equal(DEMO_STATES.length, 11);
  });
});
