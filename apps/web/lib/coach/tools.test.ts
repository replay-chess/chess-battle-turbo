// The coach's tools (phase-07 plan §7.6, §8.6, §12.1 tools.test; D14, F-LLM-5): zod validation of every input
// (invalid → an error result, never a throw), `analyse_position` answering from stored analysis first, `play_moves`
// stopping at the first illegal move, the engine-down text, parallel calls answered in call order, and the tool loop
// appending the assistant turn UNCHANGED (the same object, deep-equal to what the model sent).
//
// Unit tests of the tool functions: the game is the G-01 design fixture (CoachGameInput as the P3 review seed writes
// it), the engine is an injected client returning `/engine/analyse` bodies. The real worker is exercised by
// ask.pipeline.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { buildGeneralFacts, replayOf } from "@repo/chess-analysis/coach/facts";
import { EngineAnalyseResponse, type EngineAnalyseBodyInput } from "@repo/contracts/internal/engine";
import { AssistantMessage, ChatMessage } from "@repo/contracts/internal/openrouter";
import type { EngineClient, EngineResult } from "./engine-client";
import {
  appendToolRound,
  ENGINE_DOWN_TEXT,
  ILLEGAL_INPUT_TEXT,
  runTool,
  runTools,
  storedEvalOf,
  TOO_MANY_TOOLS_TEXT,
  TOOL_INPUTS,
  tooManyToolsOutcome,
  UNKNOWN_FEN_TEXT,
  type ToolContext,
} from "./tools";
import { epdOf } from "@repo/chess-analysis/board";

const FEN_36 = replayOf(G01.game).fens[36] as string; // after 18…Bg3, White to move
const FEN_10 = replayOf(G01.game).fens[10] as string; // a book position: stored eval, no stored line

function engine(answer: (body: EngineAnalyseBodyInput) => EngineResult | Promise<EngineResult>) {
  const calls: EngineAnalyseBodyInput[] = [];
  const client: EngineClient = async (body) => {
    calls.push(body);
    return answer(body);
  };
  return { client, calls };
}

const okLine = (fen: string, lines: { cp?: number; mate?: number; pv: string[] }[], cached = false): EngineResult => ({
  ok: true,
  ms: 300,
  result: EngineAnalyseResponse.parse({
    fen,
    nodes: 250_000,
    depth: 18,
    cached,
    ms: 300,
    lines: lines.map((l) => ({ cp: l.mate === undefined ? (l.cp ?? 0) : null, mate: l.mate ?? null, pvUci: l.pv })),
  }),
});

function ctx(e: EngineClient, over: Partial<ToolContext> = {}): ToolContext {
  return { scope: "game", game: G01.game, generalFacts: null, userColor: "w", engine: e, openings: async () => [], ...over };
}

const parse = (content: string) => JSON.parse(content) as Record<string, unknown>;

describe("inputs are validated (the model's arguments are untrusted)", () => {
  it("each tool rejects a malformed input with the illegal-input text", async () => {
    const { client, calls } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const bad: [string, unknown][] = [
      ["analyse_position", { fen: FEN_36, multipv: 4 }],
      ["analyse_position", { fen: FEN_36 }],
      ["analyse_position", { fen: FEN_36, multipv: 1, extra: true }],
      ["play_moves", { fen: FEN_36, moves: [] }],
      ["play_moves", { fen: FEN_36, moves: Array.from({ length: 9 }, () => "Rxf5") }],
      ["square_facts", { fen: FEN_36, squares: ["z9"] }],
      ["legal_moves", { fen: 42 }],
      ["game_ply", { ply: -1 }],
      ["analyse_position", null],
    ];
    for (const [name, input] of bad) {
      const out = await runTool({ id: `c-${name}`, name, input }, ctx(client));
      assert.equal(out.isError, true, `${name} ${JSON.stringify(input)}`);
      assert.deepEqual(parse(out.content), { error: ILLEGAL_INPUT_TEXT });
    }
    assert.equal(calls.length, 0);
    for (const schema of Object.values(TOOL_INPUTS)) assert.equal(schema.safeParse(undefined).success, false);
  });

  it("a tool outside the thread's scope or an unknown tool is an error result", async () => {
    const { client } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    assert.equal((await runTool({ id: "a", name: "opening_lookup", input: { query: "sicilian" } }, ctx(client))).isError, true);
    assert.equal((await runTool({ id: "b", name: "game_ply", input: { ply: 3 } }, ctx(client, { scope: "general", game: null }))).isError, true);
    assert.equal((await runTool({ id: "c", name: "rm_rf", input: {} }, ctx(client))).isError, true);
  });

  it("a FEN that is not a legal position is an error result, never a throw", async () => {
    const { client, calls } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const out = await runTool({ id: "a", name: "analyse_position", input: { fen: "8/8/8/8/8/8/8/8 w - - 0 1", multipv: 1 } }, ctx(client));
    assert.equal(out.isError, true);
    assert.equal(calls.length, 0);
  });
});

describe("analyse_position", () => {
  it("a game position with a stored line answers from storage (no engine call); the line joins the scope", async () => {
    const { client, calls } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const out = await runTool({ id: "a", name: "analyse_position", input: { fen: FEN_36, multipv: 1 } }, ctx(client));
    assert.equal(out.isError, false);
    assert.equal(out.source, "storage");
    assert.equal(calls.length, 0);
    const body = parse(out.content) as { lines: { pv: string[]; eval: string; evalWords: string }[] };
    assert.deepEqual(body.lines[0]!.pv, ["Rxf5", "Bh2+", "Kh1"]);
    assert.equal(body.lines[0]!.eval, "+2.9");
    assert.equal(body.lines[0]!.evalWords, "you are clearly better");
    assert.deepEqual(out.result, { kind: "analyse", fen: FEN_36, lines: [{ uci: ["f1f5", "g3h2", "g1h1"], eval: 290 }] });
    assert.deepEqual(out.sans, ["Rxf5", "Bh2+", "Kh1"]);
  });

  it("more lines than storage holds, or a position outside the game: the worker's engine, evals in stored form", async () => {
    const { client, calls } = engine((b) => okLine(b.fen, [{ cp: 287, pv: ["f1f5", "g3h2", "g1h1"] }, { mate: -3, pv: ["c3e2", "c7h2"] }], true));
    const out = await runTool({ id: "a", name: "analyse_position", input: { fen: FEN_36, multipv: 2 } }, ctx(client));
    assert.equal(out.source, "worker");
    assert.equal(out.cached, true);
    assert.equal(calls[0]!.multipv, 2);
    assert.equal(calls[0]!.fen, FEN_36);
    const body = parse(out.content) as { lines: { pv: string[]; eval: string }[] };
    assert.equal(body.lines[0]!.eval, "+2.9");
    assert.equal(body.lines[1]!.eval, "−M3");
    assert.equal(storedEvalOf({ cp: null, mate: -3 }) < -29000, true);
    assert.equal(storedEvalOf({ cp: 287, mate: null }), 287);
  });

  it("the engine down: the engine-unavailable text, flagged", async () => {
    const { client } = engine(() => ({ ok: false, reason: "timeout", status: 504, ms: 2000 }));
    const out = await runTool({ id: "a", name: "analyse_position", input: { fen: FEN_10, multipv: 3 } }, ctx(client));
    assert.equal(out.isError, true);
    assert.equal(out.engineDown, true);
    assert.deepEqual(parse(out.content), { error: ENGINE_DOWN_TEXT });
  });
});

describe("play_moves, square_facts, legal_moves, game_ply, general tools", () => {
  it("play_moves: legal moves walked, the engine on the result (moves sent as UCI), material from the mover's side", async () => {
    const { client, calls } = engine((b) => okLine(b.fen, [{ cp: 270, pv: ["c7h2"] }]));
    const out = await runTool({ id: "a", name: "play_moves", input: { fen: FEN_36, moves: ["Rxf5"] } }, ctx(client));
    assert.equal(out.isError, false, out.content);
    assert.deepEqual(calls[0]!.moves, ["f1f5"]);
    const body = parse(out.content) as { moves: unknown[]; material: string; eval: string };
    assert.deepEqual(body.moves, [{ san: "Rxf5", legal: true }]);
    assert.equal(body.material, "+3");
    assert.equal(body.eval, "+2.7");
    assert.deepEqual(out.result, { kind: "play", fen: FEN_36, uci: ["f1f5"], evalAfter: 270 });
  });

  it("play_moves: the first illegal move stops the walk with its index, before any engine call", async () => {
    const { client, calls } = engine(() => okLine(FEN_36, [{ cp: 0, pv: ["a2a3"] }]));
    const out = await runTool({ id: "a", name: "play_moves", input: { fen: FEN_36, moves: ["Rxf5", "Kg2"] } }, ctx(client));
    assert.equal(out.isError, true);
    assert.deepEqual(parse(out.content), { error: "Illegal move Kg2 in this position (move 2). Do not guess moves." });
    assert.equal(calls.length, 0);
  });

  it("square_facts: the loose bishop on f5 is attacked by the rook on f1 and hangs", async () => {
    const { client } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const out = await runTool({ id: "a", name: "square_facts", input: { fen: FEN_36, squares: ["f5", "e4"] } }, ctx(client));
    const body = parse(out.content) as { squares: { square: string; piece: unknown; attackedByWhite: string[]; hanging: boolean }[] };
    assert.deepEqual(body.squares[0], { square: "f5", piece: { color: "black", type: "b" }, attackedByWhite: ["Rf1"], attackedByBlack: [], hanging: true });
    assert.equal(body.squares[1]!.piece, null);
  });

  it("legal_moves: every move, or one square's, and they join the allowed moves", async () => {
    const { client } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const out = await runTool({ id: "a", name: "legal_moves", input: { fen: FEN_36, square: "f1" } }, ctx(client));
    assert.ok(out.sans.includes("Rxf5"));
    assert.ok(out.sans.every((s) => s.startsWith("R")));
    const all = await runTool({ id: "b", name: "legal_moves", input: { fen: FEN_36, square: null } }, ctx(client));
    assert.ok(all.sans.length > 20 && all.sans.length <= 40);
  });

  it("game_ply: the move, its label and the engine's best line from stored analysis", async () => {
    const { client, calls } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const out = await runTool({ id: "a", name: "game_ply", input: { ply: 36 } }, ctx(client));
    const body = parse(out.content) as { move: { san: string; judgement: string }; best: { san: string; pv: string[] } };
    assert.equal(body.move.san, "19.Qd2");
    assert.equal(body.move.judgement, "MISS");
    assert.equal(body.best.san, "19.Rxf5");
    assert.deepEqual(body.best.pv, ["Rxf5", "Bh2+", "Kh1"]);
    assert.equal(calls.length, 0);
    assert.equal((await runTool({ id: "b", name: "game_ply", input: { ply: 999 } }, ctx(client))).isError, true);
  });

  it("opening_lookup (parameterised query) and recent_games (facts already loaded) in a general thread", async () => {
    const { client } = engine(() => ({ ok: false, reason: "unavailable", ms: 0 }));
    const queries: string[] = [];
    const general = ctx(client, {
      scope: "general",
      game: null,
      generalFacts: buildGeneralFacts({ recentGames: [{ ...G01.game, ref: "cg01000000000000000000000", accuracy: 71.4 }], weakness: null, bank: null }),
      openings: async (q) => {
        queries.push(q);
        return [{ eco: "C59", name: "Two Knights Defense", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6" }];
      },
    });
    const o = await runTool({ id: "a", name: "opening_lookup", input: { query: "two knights" } }, general);
    assert.deepEqual(queries, ["two knights"]);
    assert.ok(o.openings.includes("Two Knights Defense"));
    const g = await runTool({ id: "b", name: "recent_games", input: { limit: 2 } }, general);
    const games = (parse(g.content) as { games: { gameRef: string }[] }).games;
    assert.equal(games[0]!.gameRef, "cg01000000000000000000000");
    assert.ok(g.sans.includes("Rxf5"));
  });
});

describe("one round", () => {
  it("parallel calls run concurrently and their results keep the call order", async () => {
    let inFlight = 0;
    let peak = 0;
    const { client } = engine(async (b) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 40));
      inFlight -= 1;
      return okLine(b.fen, [{ cp: 10, pv: ["a2a3"] }]);
    });
    const out = await runTools(
      [
        { id: "call_0", name: "analyse_position", input: { fen: FEN_10, multipv: 2 } },
        { id: "call_1", name: "legal_moves", input: { fen: FEN_36, square: null } },
        { id: "call_2", name: "analyse_position", input: { fen: FEN_10, multipv: 3 } },
      ],
      ctx(client),
    );
    assert.deepEqual(out.map((o) => o.callId), ["call_0", "call_1", "call_2"]);
    assert.equal(peak, 2, "both engine calls were in flight together");
  });

  it("the tool loop appends the assistant turn unchanged (same object) and one tool message per call (F-LLM-5)", async () => {
    const { client } = engine((b) => okLine(b.fen, [{ cp: 10, pv: ["a2a3"] }]));
    const received = AssistantMessage.parse({
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_a", type: "function", function: { name: "analyse_position", arguments: `{"fen":"${FEN_10}","multipv":2}` } },
        { id: "call_b", type: "function", function: { name: "legal_moves", arguments: `{"fen":"${FEN_36}","square":"f1"}` } },
      ],
      reasoning_details: [{ type: "reasoning.encrypted", data: "opaque-signature", id: "r1" }],
    });
    const snapshot = structuredClone(received);
    const before: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "u" },
    ];
    const beforeText = JSON.stringify(before);
    const outcomes = await runTools(
      received.tool_calls!.map((c) => ({ id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments) })),
      ctx(client),
    );
    const next = appendToolRound(before, received, outcomes);
    assert.equal(next[2], received, "the very object the model sent");
    assert.deepEqual(next[2], snapshot, "content and reasoning details unchanged");
    assert.deepEqual(next.slice(3).map((m) => (m.role === "tool" ? m.tool_call_id : null)), ["call_a", "call_b"]);
    assert.equal(JSON.stringify(before), beforeText, "earlier messages untouched");
    for (const m of next) ChatMessage.parse(m);
  });
});

describe("FIX-3 M5: tools are bound to the conversation's positions; a round runs at most a few calls", () => {
  const known = new Set(replayOf(G01.game).fens.map((f) => epdOf(f)));
  const UNRELATED = "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1";

  it("an unrelated FEN is a tool error for every FEN tool, and adds no moves to the scope", async () => {
    const { client, calls } = engine(() => okLine(UNRELATED, [{ cp: 10, pv: ["e7e5"] }]));
    for (const [name, input] of [
      ["legal_moves", { fen: UNRELATED, square: null }],
      ["analyse_position", { fen: UNRELATED, multipv: 1 }],
      ["play_moves", { fen: UNRELATED, moves: ["e5"] }],
      ["square_facts", { fen: UNRELATED, squares: ["e5"] }],
    ] as const) {
      const out = await runTool({ id: name, name, input }, ctx(client, { knownEpds: known }));
      assert.equal(out.isError, true, name);
      assert.equal((parse(out.content) as { error: string }).error, UNKNOWN_FEN_TEXT, name);
      assert.deepEqual(out.sans, [], `${name}: nothing joins the allowed moves`);
    }
    assert.equal(calls.length, 0, "the engine is never asked");
  });

  it("a game position still works, and play_moves reports the position it produced", async () => {
    const { client } = engine(() => okLine(FEN_36, [{ cp: 270, pv: ["f1f5"] }]));
    const legal = await runTool({ id: "a", name: "legal_moves", input: { fen: FEN_36, square: "f1" } }, ctx(client, { knownEpds: known }));
    assert.equal(legal.isError, false);
    const played = await runTool({ id: "b", name: "play_moves", input: { fen: FEN_36, moves: ["Rxf5"] } }, ctx(client, { knownEpds: known }));
    assert.equal(played.isError, false, played.content);
    assert.equal(played.fens.length, 1);
    assert.ok(!known.has(epdOf(played.fens[0]!)), "a new position, which the caller then adds to the known ones");
  });

  it("a call over the per-round limit gets an error message and runs nothing", () => {
    const out = tooManyToolsOutcome({ id: "call_9", name: "analyse_position" });
    assert.equal(out.isError, true);
    assert.equal(out.callId, "call_9");
    assert.equal((parse(out.content) as { error: string }).error, TOO_MANY_TOOLS_TEXT);
  });
});
