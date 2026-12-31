import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COACH_FALLBACK_REASONS,
  COACH_JSON_MAX_BYTES,
  COACH_SENTENCES_MAX,
  buildAnnotations,
  buildFallback,
  buildSentences,
  jsonBytes,
  parseAnnotations,
  parseFallback,
  parseSentences,
  type EngineLineV1,
} from "./coach";

// The G-01 design answer (V3CoachSuggested): two verified sentences and the engine's line from move 19.
const line: EngineLineV1 = {
  fen: "r4rk1/pp3ppp/2n1b3/3pPn2/3P4/2PB1N2/P2Q1PPP/R4RK1 w - - 0 19",
  moveNo: 19,
  sideToMove: "w",
  san: ["Rxf5", "Bxf5", "Bxf5"],
  uci: ["f1f5", "e6f5", "d3f5"],
  evalText: "+2.7",
};

describe("SentencesV1 (coach_messages.sentences)", () => {
  it("round-trips verified sentences and the template engine-line sentence", () => {
    const doc = buildSentences([
      { t: "19.Qd2 let the knight on f5 survive.", v: true },
      { t: "19.Rxf5 wins a piece: after 19…Bxf5 20.Bxf5 the bishop is gone.", v: true },
      { t: "Engine line: 19.Rxf5 Bxf5 20.Bxf5 (+2.7).", v: false },
    ]);
    assert.equal(doc.v, 1);
    assert.equal(parseSentences(doc)?.items.length, 3);
  });

  it("caps: 12 sentences, 400 chars each, 10 KB in all (FIX-3: text plus each sentence's checks)", () => {
    const twelve = Array.from({ length: COACH_SENTENCES_MAX }, (_, i) => ({ t: `Sentence ${i}.`, v: true }));
    assert.equal(buildSentences(twelve).items.length, 12);
    assert.throws(() => buildSentences([...twelve, { t: "one more", v: true }]));
    assert.throws(() => buildSentences([{ t: "x".repeat(401), v: true }]));
    // 12 × 300 chars with 6 checks each fit 10 KB; multi-byte text can push 12 × 400 over the byte cap.
    const checked = Array.from({ length: 12 }, () => ({
      t: "x".repeat(300),
      v: true,
      c: Array.from({ length: 6 }, () => ({ san: "Rxf5", source: "engine" as const })),
    }));
    assert.equal(buildSentences(checked).items[0]!.c?.length, 6, "the checks are kept (FIX-3 S2)");
    assert.throws(() => buildSentences([{ t: "Rxf5.", v: true, c: [{ san: "Rxf5", source: "elsewhere" as "engine" }] }]), "an unknown source is refused");
    const wide = Array.from({ length: 12 }, () => ({ t: "…".repeat(300), v: true }));
    assert.ok(jsonBytes({ v: 1, items: wide }) > COACH_JSON_MAX_BYTES.sentences);
    assert.throws(() => buildSentences(wide), /exceeds 10240 bytes/);
  });

  it("the tolerant reader returns null for null, a wrong version or a malformed row (never throws)", () => {
    assert.equal(parseSentences(null), null);
    assert.equal(parseSentences({ v: 2, items: [] }), null);
    assert.equal(parseSentences({ v: 1, items: [{ t: 3, v: true }] }), null);
    assert.equal(parseSentences("[]"), null);
  });
});

describe("FallbackV1 (coach_messages.fallback)", () => {
  it("every reason of the contract, with and without an engine line", () => {
    for (const reason of COACH_FALLBACK_REASONS) {
      const doc = buildFallback({ reason, text: "I'm not certain about this one.", engineLine: reason === "paused" ? null : line });
      assert.equal(parseFallback(doc)?.reason, reason);
    }
    assert.deepEqual(COACH_FALLBACK_REASONS, ["unverified", "timeout", "upstream", "refusal", "engine_unavailable", "paused"]);
  });

  it("refuses an unknown reason, text over 300 chars, a bad engine line", () => {
    assert.throws(() => buildFallback({ reason: "rate_limited" as never, text: "x", engineLine: null }));
    assert.throws(() => buildFallback({ reason: "timeout", text: "x".repeat(301), engineLine: null }));
    assert.throws(() => buildFallback({ reason: "timeout", text: "x", engineLine: { ...line, uci: ["f1f5", "e6f5"] } }), /differ/);
    assert.throws(() => buildFallback({ reason: "timeout", text: "x", engineLine: { ...line, uci: ["f1f9", "e6f5", "d3f5"] } }));
    assert.throws(() => buildFallback({ reason: "timeout", text: "x", engineLine: { ...line, moveNo: 0 } }));
    assert.throws(() => buildFallback({ reason: "timeout", text: "x", engineLine: { ...line, evalText: "+12.345678" } }));
    assert.throws(() => buildFallback({ reason: "timeout", text: "x", engineLine: { ...line, san: [], uci: [] } }));
  });

  it("the 1 KB cap holds for the longest legal document", () => {
    const longest = { reason: "engine_unavailable" as const, text: "x".repeat(300), engineLine: { ...line, san: Array(8).fill("Qxh7+"), uci: Array(8).fill("d3h7") } };
    assert.ok(jsonBytes({ v: 1, ...longest }) <= COACH_JSON_MAX_BYTES.fallback);
    buildFallback(longest);
    assert.throws(() => buildFallback({ ...longest, text: "…".repeat(300) }), /exceeds 1024 bytes/);
  });
});

describe("AnnotationsV1 (coach_messages.annotations)", () => {
  it("arrows, squares and a line", () => {
    const doc = buildAnnotations({
      arrows: [
        { from: "f1", to: "f5", tone: "pv-1" },
        { from: "d1", to: "d2", tone: "bad" },
      ],
      squares: ["f5"],
      line: { fen: line.fen, san: line.san, uci: line.uci },
    });
    assert.equal(parseAnnotations(doc)?.arrows.length, 2);
    assert.deepEqual(buildAnnotations({ arrows: [], squares: [], line: null }), { v: 1, arrows: [], squares: [], line: null });
  });

  it("caps: 4 arrows, 6 squares, 8 plies; squares and tones are checked", () => {
    const a = { from: "e2", to: "e4", tone: "neutral" as const };
    assert.throws(() => buildAnnotations({ arrows: [a, a, a, a, a], squares: [], line: null }));
    assert.throws(() => buildAnnotations({ arrows: [], squares: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"], line: null }));
    assert.throws(() => buildAnnotations({ arrows: [{ ...a, to: "e9" }], squares: [], line: null }));
    assert.throws(() => buildAnnotations({ arrows: [{ ...a, tone: "pv-3" as never }], squares: [], line: null }));
    assert.throws(() => buildAnnotations({ arrows: [], squares: [], line: { fen: line.fen, san: Array(9).fill("e4"), uci: Array(9).fill("e2e4") } }));
    assert.equal(parseAnnotations({ v: 1, arrows: [], squares: ["z9"], line: null }), null);
  });
});
