// Phase 7 cross-package parity (phase-07 plan §7.1, D20; P7-A hand-back §5): the coach's chess core
// (@repo/chess-analysis/coach/*) builds `PlyView`, `EngineLine`, suggestions and hints structurally, because the
// library cannot import the contracts. This file pins what it builds to the contract schemas (@repo/contracts/http/coach)
// in the one package that depends on both, for every ply of the design game G-01 and every golden position.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeMove } from "@repo/chess-analysis/codec";
import { engineLine } from "@repo/chess-analysis/coach/engine-line";
import { replayOf } from "@repo/chess-analysis/coach/facts";
import { hintText } from "@repo/chess-analysis/coach/hint";
import { buildPlyView, defaultPly } from "@repo/chess-analysis/coach/ply-view";
import { generalSuggestions } from "@repo/chess-analysis/coach/suggest";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { loadGolden } from "@repo/chess-analysis/fixtures/coach-corpus";
import * as CA_EVENTS from "@repo/analytics/events/coach";
import { SENTENCE_MAX } from "@repo/chess-analysis/text/sentences";
import { MAX_CHECKS, type Check, type Failure } from "@repo/chess-analysis/verify/index";
import { FAIR_USE_SCOPES } from "@repo/contracts/http/codes";
import {
  ARROW_TONES,
  COACH_CHECK_SOURCES,
  COACH_FEEDBACK_REASONS,
  COACH_KINDS,
  COACH_MESSAGE_STATUSES,
  COACH_QUOTA_PERIODS,
  COACH_QUOTA_STATES,
  COACH_SCOPES,
  COACH_SENTENCE_MAX,
  CoachHintResponse,
  CoachSuggestions,
  EngineLine,
  FALLBACK_REASONS,
  PlyView,
} from "@repo/contracts/http/coach";
import { CoachMessageKind, CoachMessageStatus } from "@repo/db";
import { ARROW_TONES as DB_ARROW_TONES, COACH_FALLBACK_REASONS as DB_FALLBACK_REASONS, EngineLineV1 } from "@repo/db/json";

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } } }, value: unknown, at: string): T {
  const r = schema.safeParse(value);
  if (!r.success) assert.fail(`${at}: ${r.error.message}`);
  return r.data;
}

describe("P7 parity: buildPlyView ↔ contract PlyView", () => {
  it("every ply of G-01 (0 … plies), with and without explain, parses", () => {
    const plies = G01.game.moves.length;
    let explained = 0;
    for (let ply = 0; ply <= plies; ply++) {
      for (const explain of [false, true]) {
        const view = buildPlyView({ ...G01.game, ply, explain, opponentName: G01.opponentName });
        const parsed = parse(PlyView, view, `G-01 ply ${ply} explain=${explain}`);
        assert.equal(parsed.ply, ply);
        if (parsed.explain) explained++;
      }
    }
    assert.ok(explained > 0, "at least one G-01 ply builds an explain card");
  });

  it("the design's asked ply (36) and the default ply parse, with the legend chip on", () => {
    for (const ply of [G01.askedPly, defaultPly(G01.game)]) {
      const view = buildPlyView({ ...G01.game, ply, explain: true, opponentName: G01.opponentName, legendName: "Mikhail Tal" });
      const parsed = parse(PlyView, view, `G-01 ply ${ply} legend`);
      assert.ok(parsed.suggestions.length > 0, `ply ${ply} offers suggestions`);
    }
  });

  it("every golden position parses at its asked ply", () => {
    const golden = loadGolden();
    assert.equal(golden.length, 50);
    for (const g of golden) {
      parse(PlyView, buildPlyView({ ...g.game, ply: g.ply, explain: true, opponentName: "Opponent" }), `golden ${g.id}`);
    }
  });
});

describe("P7 parity: engineLine ↔ contract EngineLine", () => {
  it("the stored best move of every G-01 ply builds a contract EngineLine", () => {
    const { fens } = replayOf(G01.game);
    let built = 0;
    G01.game.moves.forEach((_, ply) => {
      const best = decodeMove(G01.game.best[ply] ?? 0);
      const evalStored = G01.game.evals[ply];
      if (!best || evalStored == null) return;
      const stored = G01.game.lines?.[String(ply)]?.pv?.split(" ").filter(Boolean);
      const line = engineLine(fens[ply]!, stored?.length ? stored : [best], evalStored);
      if (!line) return;
      parse(EngineLine, line, `G-01 engine line at ply ${ply}`);
      parse(EngineLineV1, line, `G-01 engine line at ply ${ply} (DB FallbackV1.engineLine)`);
      built++;
    });
    assert.ok(built > 20, `built ${built} engine lines`);
  });
});

describe("P7 parity: hints and suggestions ↔ contract responses", () => {
  it("hintText at both levels for every G-01 best move parses as CoachHintResponse", () => {
    const { fens } = replayOf(G01.game);
    let built = 0;
    G01.game.moves.forEach((_, ply) => {
      const bestUci = decodeMove(G01.game.best[ply] ?? 0);
      if (!bestUci) return;
      for (const level of [1, 2] as const) {
        const r = hintText({ fen: fens[ply]!, bestUci, level });
        assert.ok(r.ok, `ply ${ply} level ${level}`);
        parse(CoachHintResponse, { ...r.hint, verified: true }, `G-01 hint ply ${ply} L${level}`);
        built++;
      }
    });
    assert.ok(built > 40);
  });

  it("generalSuggestions over every input combination parses as CoachSuggestions", () => {
    for (const lastResult of ["win", "loss", "draw", null] as const) {
      for (const hasWeakness of [false, true]) {
        for (const lastOpening of [null, "Italian Game: Two Knights Defense", "Sicilian Defense"]) {
          for (const bestMoveThisWeek of [false, true]) {
            const suggestions = generalSuggestions({ lastResult, hasWeakness, lastOpening, bestMoveThisWeek });
            parse(CoachSuggestions, { suggestions }, `general ${lastResult}/${hasWeakness}/${lastOpening}/${bestMoveThisWeek}`);
          }
        }
      }
    }
  });
});

// Type-level equality of two string unions (a compile error, caught by check-types, when they drift).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameRuleIds: Same<Failure["rule"], (typeof CA_EVENTS.COACH_VERIFY_RULES)[number]> = true;
const sameCheckSources: Same<Check["source"], (typeof COACH_CHECK_SOURCES)[number]> = true;

describe("P7 parity: the coach's enumerations agree across packages", () => {
  it("fallback reasons and arrow tones: contracts = DB JSON = analytics", () => {
    assert.deepEqual([...DB_FALLBACK_REASONS], [...FALLBACK_REASONS]);
    assert.deepEqual([...CA_EVENTS.COACH_FALLBACK_REASONS], [...FALLBACK_REASONS]);
    assert.deepEqual([...DB_ARROW_TONES], [...ARROW_TONES]);
  });

  it("message statuses and kinds: contracts (lowercase wire) = Prisma enums (uppercase)", () => {
    assert.deepEqual(COACH_MESSAGE_STATUSES.map((s) => s.toUpperCase()), Object.values(CoachMessageStatus));
    assert.deepEqual(COACH_KINDS.map((k) => k.toUpperCase()), Object.values(CoachMessageKind));
  });

  it("analytics props use the contract vocabularies", () => {
    assert.deepEqual([...CA_EVENTS.COACH_EVENT_SCOPES], [...COACH_SCOPES]);
    assert.deepEqual([...CA_EVENTS.COACH_EVENT_KINDS], [...COACH_KINDS]);
    assert.deepEqual([...CA_EVENTS.COACH_QUOTA_STATES], [...COACH_QUOTA_STATES]);
    assert.deepEqual([...CA_EVENTS.COACH_PERIODS], [...COACH_QUOTA_PERIODS]);
    assert.deepEqual([...CA_EVENTS.COACH_FAIR_USE_SCOPES], [...FAIR_USE_SCOPES]);
    assert.deepEqual([...CA_EVENTS.COACH_FEEDBACK_REASONS], [...COACH_FEEDBACK_REASONS]);
    assert.deepEqual(
      [...CA_EVENTS.COACH_ANSWER_STATUSES],
      COACH_MESSAGE_STATUSES.filter((s) => s !== "streaming"),
    );
  });

  it("sentence caps: the splitter's force split = the SSE sentence frame cap; checks per sentence = 12", () => {
    assert.equal(SENTENCE_MAX, COACH_SENTENCE_MAX);
    assert.equal(MAX_CHECKS, 12);
    assert.ok(sameRuleIds && sameCheckSources);
  });
});
