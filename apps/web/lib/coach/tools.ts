// The coach's tools (phase-07 plan §7.6, §8.6; D8, D14). The definitions are FROZEN in this order (prompt caching:
// the tools are the first bytes of every request, lib/coach/prompt.test.ts snapshots them with the system prompt):
//
//   analyse_position  {fen, multipv}       stored analysis first, else the worker's /engine/analyse (engine-client.ts)
//   play_moves        {fen, moves (SAN)}   chess.js walk, then the engine on the result (multipv 1)
//   square_facts      {fen, squares}       chess.js: piece, attackers, defenders, hanging
//   legal_moves       {fen, square|null}   chess.js
//   game_ply          {ply}                stored analysis (game threads only)
//   opening_lookup    {query}              the openings table (general threads only)
//   recent_games      {limit}              the facts already loaded (general threads only)
//
// Every input is validated with zod before use (§7.4: the model's arguments are untrusted); an invalid input or an
// illegal move is a `tool` message with an error text, never a thrown error. Results are compact JSON with sorted keys
// (`stableStringify`), evals in the facts' words plus the number. Every FEN and SAN a tool produces joins the
// verifier's scope for this turn (`ToolOutcome.result` → `ToolResultInput`, `sans` → allowed moves).
//
// FIX-3 (verify-3 M5): a FEN argument must be a position the turn already knows (`ToolContext.knownEpds`: the
// game's positions, the asked position, the what-if, and positions an earlier tool call produced); any other FEN is a
// `tool` error, so a tool cannot widen the verifier's scope with moves of an unrelated position. At most
// MAX_TOOL_CALLS_PER_ROUND calls of one round run; the rest get an error message (the protocol needs one per call),
// so one question cannot fill the interactive engine queue.
//
// The tool loop (D14, F-LLM-5): the assistant turn goes back UNCHANGED (`final.message`, the same object) followed by
// one `{role:"tool"}` message per call, in call order, in one round (`appendToolRound`).
import { Chess, type Square } from "chess.js";
import { epdOf, PIECE_VALUE, type PieceType } from "@repo/chess-analysis/board";
import { decodeMove, encodeCp, encodeMate, type Color } from "@repo/chess-analysis/codec";
import {
  allowedOpeningsOf,
  buildTurnFacts,
  replayOf,
  sanLine,
  type CoachGameInput,
  type GeneralFacts,
  type ToolResultInput,
} from "@repo/chess-analysis/coach/facts";
import { stableStringify } from "@repo/chess-analysis/coach/prompt-blocks";
import { evalPhrase, formatEval } from "@repo/chess-analysis/coach/words";
import { attackersOf, isHanging, pieceAt } from "@repo/chess-analysis/verify/positions";
import type { EngineLineResult } from "@repo/contracts/internal/engine";
import type { AssistantMessage, ChatMessage, ToolDef } from "@repo/contracts/internal/openrouter";
import { z } from "zod";
import type { EngineClient, EngineResult } from "./engine-client";

// ── Definitions (frozen) ────────────────────────────────────────────────────────────────────────────────────────
export const TOOL_NAMES = ["analyse_position", "play_moves", "square_facts", "legal_moves", "game_ply", "opening_lookup", "recent_games"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const FEN_PROP = { type: "string", description: "A position in FEN." } as const;

function def(name: ToolName, description: string, properties: Record<string, unknown>): ToolDef {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
      strict: true,
    },
  };
}

/** All seven definitions in their frozen order. */
export const TOOL_DEFS: Readonly<Record<ToolName, ToolDef>> = {
  analyse_position: def("analyse_position", "The engine's best lines in a position. Evals are from White's point of view.", {
    fen: FEN_PROP,
    multipv: { type: "integer", enum: [1, 2, 3], description: "How many lines (1 to 3)." },
  }),
  play_moves: def("play_moves", "Plays moves from a position, says whether each is legal, and evaluates the position after them.", {
    fen: FEN_PROP,
    moves: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 8, description: "Moves in SAN, in order." },
  }),
  square_facts: def("square_facts", "The piece on each square, its attackers and defenders, and whether it hangs.", {
    fen: FEN_PROP,
    squares: { type: "array", items: { type: "string", pattern: "^[a-h][1-8]$" }, minItems: 1, maxItems: 6 },
  }),
  legal_moves: def("legal_moves", "The legal moves in a position, or only those of the piece on one square.", {
    fen: FEN_PROP,
    square: { type: ["string", "null"], pattern: "^[a-h][1-8]$", description: "A square, or null for every piece." },
  }),
  game_ply: def("game_ply", "One ply of this game: the move played, its label, and the engine's best move and line.", {
    ply: { type: "integer", minimum: 0, description: "0-based ply index into the game's moves." },
  }),
  opening_lookup: def("opening_lookup", "Opening names matching a few words, with their main line.", {
    query: { type: "string", maxLength: 40 },
  }),
  recent_games: def("recent_games", "The player's recent analysed games and their key moments.", {
    limit: { type: "integer", minimum: 1, maximum: 5 },
  }),
};

export type CoachToolScope = "game" | "general";

const SCOPE_TOOLS: Readonly<Record<CoachToolScope, readonly ToolName[]>> = {
  game: ["analyse_position", "play_moves", "square_facts", "legal_moves", "game_ply"],
  general: ["analyse_position", "play_moves", "square_facts", "legal_moves", "opening_lookup", "recent_games"],
};

/** The tools of a thread scope, in the frozen order (the same array object every time: byte-stable requests). */
export const COACH_TOOLS: Readonly<Record<CoachToolScope, readonly ToolDef[]>> = {
  game: SCOPE_TOOLS.game.map((n) => TOOL_DEFS[n]),
  general: SCOPE_TOOLS.general.map((n) => TOOL_DEFS[n]),
};

// ── Inputs (zod: the model's arguments are untrusted) ──────────────────────────────────────────────────────────
const Fen = z.string().trim().min(10).max(100);
const Sq = z.string().regex(/^[a-h][1-8]$/);
export const TOOL_INPUTS = {
  analyse_position: z.strictObject({ fen: Fen, multipv: z.union([z.literal(1), z.literal(2), z.literal(3)]) }),
  play_moves: z.strictObject({ fen: Fen, moves: z.array(z.string().trim().min(2).max(10)).min(1).max(8) }),
  square_facts: z.strictObject({ fen: Fen, squares: z.array(Sq).min(1).max(6) }),
  legal_moves: z.strictObject({ fen: Fen, square: Sq.nullable().optional() }),
  game_ply: z.strictObject({ ply: z.int().min(0).max(2000) }),
  opening_lookup: z.strictObject({ query: z.string().trim().min(2).max(40) }),
  recent_games: z.strictObject({ limit: z.int().min(1).max(5) }),
} as const;

// ── Execution ──────────────────────────────────────────────────────────────────────────────────────────────────
export type OpeningRow = { eco: string; name: string; pgn: string };

export type ToolContext = {
  scope: CoachToolScope;
  /** The game of a game thread (null for the general thread). */
  game: CoachGameInput | null;
  /** The general facts (general thread), for `recent_games`. */
  generalFacts: GeneralFacts | null;
  /** Whose words the evals are in ("you are clearly better"). */
  userColor: Color;
  engine: EngineClient;
  /** `opening_lookup`'s parameterised query. */
  openings: (query: string) => Promise<OpeningRow[]>;
  signal?: AbortSignal;
  /** FIX-3 M5: the EPDs a FEN argument may name (absent: any legal FEN, the unit tests' default). */
  knownEpds?: ReadonlySet<string>;
};

/** At most this many tool calls of one model round run (FIX-3 M5; the interactive engine queue holds 4). */
export const MAX_TOOL_CALLS_PER_ROUND = 3;
export const TOO_MANY_TOOLS_TEXT = "Too many tool calls in one round. Use the results you have.";
export const UNKNOWN_FEN_TEXT = "That position is not part of this conversation. Use a FEN from the facts or from an earlier tool result.";

export type ToolSource = "storage" | "worker" | "local";

export type ToolOutcome = {
  callId: string;
  name: string;
  /** The `tool` message text. */
  content: string;
  isError: boolean;
  /** For the verifier scope (§7.6: every FEN and line a tool produces). */
  result: ToolResultInput | null;
  /** SANs the tool returned (join `allowedMoves`). */
  sans: string[];
  /** Opening names it returned (join `allowedOpenings`). */
  openings: string[];
  ms: number;
  cached: boolean;
  source: ToolSource;
  /** True when the engine was needed and could not answer. */
  engineDown: boolean;
  /** FIX-3 M5: positions this call produced (play_moves' result), which later calls may name. */
  fens: string[];
};

export const ILLEGAL_INPUT_TEXT = "Invalid input for this tool. Use a FEN from the facts and SAN moves. Do not guess moves.";
export const ENGINE_DOWN_TEXT = "The engine is unavailable; answer only from the facts you have.";

const errorText = (message: string) => stableStringify({ error: message });

function chessOf(fen: string): Chess | null {
  try {
    return new Chess(fen);
  } catch {
    return null;
  }
}

/** A stored eval (White POV) of an engine line. */
export function storedEvalOf(line: Pick<EngineLineResult, "cp" | "mate">): number {
  if (line.mate !== null) return encodeMate(line.mate > 0 ? "w" : "b", Math.abs(line.mate));
  return encodeCp(line.cp ?? 0);
}

const PV_SHOWN = 6;

type Analysed = { lines: { uci: string[]; eval: number }[]; cached: boolean; source: ToolSource } | { down: true; reason: EngineResult };

/** Stored analysis for a game position (multipv 1 only: alternatives carry no evals), else the worker. */
async function analyse(ctx: ToolContext, fen: string, multipv: 1 | 2 | 3, moves?: readonly string[]): Promise<Analysed> {
  if (ctx.game && multipv === 1 && !moves?.length) {
    const r = replayOf(ctx.game);
    const epd = epdOf(fen);
    const p = r.fens.findIndex((f, i) => i < r.san.length && epdOf(f) === epd);
    const evalStored = p >= 0 ? ctx.game.evals[p] : undefined;
    if (p >= 0 && evalStored !== undefined) {
      const stored = ctx.game.lines?.[String(p)];
      const pv = stored?.pv ? stored.pv.split(" ").filter(Boolean) : [decodeMove(ctx.game.best[p] ?? 0)].filter((m): m is string => !!m);
      if (pv.length > 0) return { lines: [{ uci: pv, eval: evalStored }], cached: true, source: "storage" };
    }
  }
  const res = await ctx.engine({ v: 1, fen, multipv, ...(moves?.length ? { moves: [...moves] } : {}), reqId: `coach-${Date.now().toString(36)}` }, ctx.signal ? { signal: ctx.signal } : undefined);
  if (!res.ok) return { down: true, reason: res };
  return { lines: res.result.lines.map((l) => ({ uci: [...l.pvUci], eval: storedEvalOf(l) })), cached: res.result.cached, source: "worker" };
}

function lineView(ctx: ToolContext, fen: string, line: { uci: string[]; eval: number }) {
  const san = sanLine(fen, line.uci).slice(0, PV_SHOWN);
  return { eval: formatEval(line.eval), evalWords: evalPhrase(line.eval, ctx.userColor), pv: san };
}

const material = (fen: string, side: Color): number => {
  const c = chessOf(fen);
  if (!c) return 0;
  let n = 0;
  for (const row of c.board()) for (const cell of row) if (cell) n += (cell.color === side ? 1 : -1) * PIECE_VALUE[cell.type as PieceType];
  return n;
};
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");

function base(callId: string, name: string, started: number): Omit<ToolOutcome, "content" | "isError"> {
  return { callId, name, result: null, sans: [], openings: [], ms: Math.round(performance.now() - started), cached: false, source: "local", engineDown: false, fens: [] };
}

/** The error outcome of a call over MAX_TOOL_CALLS_PER_ROUND (not run). */
export function tooManyToolsOutcome(call: { id: string; name: string }): ToolOutcome {
  return { ...base(call.id, call.name, performance.now()), content: errorText(TOO_MANY_TOOLS_TEXT), isError: true };
}

/** Runs one tool call. Never throws: errors are `isError` outcomes the model reads. */
export async function runTool(call: { id: string; name: string; input: unknown }, ctx: ToolContext): Promise<ToolOutcome> {
  const started = performance.now();
  const fail = (text: string, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({ ...base(call.id, call.name, started), content: errorText(text), isError: true, ...extra });
  const allowed = (SCOPE_TOOLS[ctx.scope] as readonly string[]).includes(call.name);
  if (!allowed) return fail(`Unknown tool ${call.name.slice(0, 40)}.`);
  const name = call.name as ToolName;
  const parsed = TOOL_INPUTS[name].safeParse(call.input);
  if (!parsed.success) return fail(ILLEGAL_INPUT_TEXT);
  const input = parsed.data as Record<string, unknown>;
  if (typeof input.fen === "string" && ctx.knownEpds) {
    let epd: string | null = null;
    try {
      epd = epdOf(input.fen);
    } catch {
      epd = null;
    }
    if (epd === null || !ctx.knownEpds.has(epd)) return fail(UNKNOWN_FEN_TEXT);
  }
  const done = (payload: unknown, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({
    ...base(call.id, call.name, started),
    content: stableStringify(payload),
    isError: false,
    ...extra,
    ms: Math.round(performance.now() - started),
  });

  switch (name) {
    case "analyse_position": {
      const fen = String(input.fen);
      const chess = chessOf(fen);
      if (!chess) return fail("That FEN is not a legal position. Use a FEN from the facts.");
      if (chess.moves().length === 0) return fail(chess.isCheckmate() ? "The side to move is checkmated." : "The side to move has no legal move (stalemate).");
      const a = await analyse(ctx, fen, input.multipv as 1 | 2 | 3);
      if ("down" in a) return fail(ENGINE_DOWN_TEXT, { engineDown: true, source: "worker" });
      const lines = a.lines.map((l) => lineView(ctx, fen, l));
      return done(
        { fen, lines },
        { result: { kind: "analyse", fen, lines: a.lines }, sans: lines.flatMap((l) => l.pv), cached: a.cached, source: a.source },
      );
    }
    case "play_moves": {
      const fen = String(input.fen);
      const chess = chessOf(fen);
      if (!chess) return fail("That FEN is not a legal position. Use a FEN from the facts.");
      const before = chess.turn() as Color;
      const uci: string[] = [];
      const played: { san: string; legal: true }[] = [];
      for (const [k, san] of (input.moves as string[]).entries()) {
        try {
          const mv = chess.move(san);
          uci.push(`${mv.from}${mv.to}${mv.promotion ?? ""}`);
          played.push({ san: mv.san, legal: true });
        } catch {
          return fail(`Illegal move ${san.slice(0, 10)} in this position (move ${k + 1}). Do not guess moves.`, { sans: played.map((p) => p.san) });
        }
      }
      const after = chess.fen();
      const terminal = chess.moves().length === 0;
      let evalAfter: number | null = null;
      let cached = false;
      let source: ToolSource = "local";
      if (!terminal) {
        const a = await analyse(ctx, fen, 1, uci);
        if ("down" in a) return fail(ENGINE_DOWN_TEXT, { engineDown: true, source: "worker", sans: played.map((p) => p.san) });
        evalAfter = a.lines[0]?.eval ?? null;
        cached = a.cached;
        source = a.source;
      }
      const payload = {
        check: chess.inCheck(),
        checkmate: chess.isCheckmate(),
        eval: evalAfter === null ? null : formatEval(evalAfter),
        evalWords: evalAfter === null ? null : evalPhrase(evalAfter, ctx.userColor),
        fen: after,
        material: signed(material(after, before) - material(fen, before)),
        moves: played,
        stalemate: chess.isStalemate(),
      };
      return done(payload, { result: { kind: "play", fen, uci, evalAfter }, sans: played.map((p) => p.san), cached, source, fens: [after] });
    }
    case "square_facts": {
      const fen = String(input.fen);
      if (!chessOf(fen)) return fail("That FEN is not a legal position. Use a FEN from the facts.");
      const label = (sq: string) => {
        const p = pieceAt(fen, sq);
        return p ? `${p.type === "p" ? "" : p.type.toUpperCase()}${sq}` : sq;
      };
      const squares = (input.squares as string[]).map((sq) => {
        const p = pieceAt(fen, sq);
        return {
          square: sq,
          piece: p ? { color: p.color === "w" ? "white" : "black", type: p.type } : null,
          attackedByWhite: attackersOf(fen, sq, "w").map(label),
          attackedByBlack: attackersOf(fen, sq, "b").map(label),
          hanging: p ? isHanging(fen, sq) : false,
        };
      });
      return done({ fen, squares });
    }
    case "legal_moves": {
      const fen = String(input.fen);
      const chess = chessOf(fen);
      if (!chess) return fail("That FEN is not a legal position. Use a FEN from the facts.");
      const square = (input.square ?? null) as string | null;
      const moves = (square ? chess.moves({ square: square as Square }) : chess.moves()).slice(0, 40);
      return done({ fen, moves, square }, { sans: moves });
    }
    case "game_ply": {
      const game = ctx.game;
      if (!game) return fail("game_ply is only for a game thread.");
      const r = replayOf(game);
      const ply = input.ply as number;
      if (ply >= r.san.length) return fail(`This game has ${r.san.length} plies (0 to ${r.san.length - 1}).`);
      const turn = buildTurnFacts(game, { ply, question: { kind: "typed", text: "" } });
      const fen = r.fens[ply] as string;
      const pv = (game.lines?.[String(ply)]?.pv ?? decodeMove(game.best[ply] ?? 0) ?? "").split(" ").filter(Boolean);
      const evalBefore = game.evals[ply];
      const payload = { ply, fen, move: turn.move, best: turn.best ? { san: turn.best.san, pv: turn.best.pvSan, eval: turn.best.evalNum } : null };
      const sans = [r.san[ply] as string, ...(turn.best?.pvSan ?? [])];
      return done(payload, {
        source: "storage",
        cached: true,
        sans,
        result: pv.length > 0 && evalBefore !== undefined ? { kind: "analyse", fen, lines: [{ uci: pv, eval: evalBefore }] } : null,
      });
    }
    case "opening_lookup": {
      const rows = await ctx.openings(String(input.query));
      const openings = rows.slice(0, 3).map((o) => ({ eco: o.eco, name: o.name, line: o.pgn.slice(0, 120) }));
      return done({ openings }, { openings: openings.flatMap((o) => allowedOpeningsOf(o.name)), source: "storage" });
    }
    case "recent_games": {
      const games = (ctx.generalFacts?.recentGames ?? []).slice(0, input.limit as number);
      return done({ games }, { sans: games.flatMap((g) => g.keyMoments.flatMap((m) => [m.san, ...m.bestLine])), source: "storage", cached: true });
    }
  }
}

/** Runs one round's calls concurrently (§8.6). Results keep the call order. */
export function runTools(calls: readonly { id: string; name: string; input: unknown }[], ctx: ToolContext): Promise<ToolOutcome[]> {
  return Promise.all(calls.map((c) => runTool(c, ctx)));
}

/**
 * One tool round appended to the conversation (D14): the assistant turn exactly as received (the same object, its
 * reasoning details included) and one `tool` message per call, in call order. The earlier messages are not touched.
 */
export function appendToolRound(messages: readonly ChatMessage[], assistant: AssistantMessage, outcomes: readonly ToolOutcome[]): ChatMessage[] {
  return [...messages, assistant, ...outcomes.map((o) => ({ role: "tool" as const, tool_call_id: o.callId, content: o.content }))];
}
