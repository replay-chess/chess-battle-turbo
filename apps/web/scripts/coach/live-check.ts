// FIX-C LIVE CHECK (manual; never in CI or the automated suites): runs the 14 questions of staging run 3
// (2026-12-04) against the REAL OpenRouter models through the coach's real answer path: the same facts builders, the
// same prompt (SYSTEM_V2, game facts, labelled turn facts), the same typed what-if reading, the same OpenRouter
// provider (COACH_CHAT_MODEL, COACH_CHAT_FALLBACK_MODELS, COACH_EFFORT …), the same sentence splitter and verifier,
// and one regenerate after a failed check, as lib/coach/ask.server.ts does. The games are the staging fixtures
// (packages/chess-analysis/fixtures/coach/staging.ts); no database, no Clerk, no fair-use charge. Tool calls are
// answered from the facts (the engine tool reports "unavailable" unless ANALYSIS_WORKER_URL and the internal secret
// are set, then the real worker answers).
//
// Usage (on the dev box, with the dev key in the environment; the key is never printed):
//   cd apps/web
//   COACH_LLM_PROVIDER=openrouter OPENROUTER_API_KEY=… COACH_CHAT_MODEL=z-ai/glm-5.3-flash \
//     COACH_CHAT_FALLBACK_MODELS=deepseek/deepseek-v4.1-flash COACH_EFFORT=low \
//     npx tsx scripts/coach/live-check.ts [--only Q1,Q6] [--json out.json]
// Prints per question: answered / fell back / code answer, sentences shown, claims checked (moves the verifier
// vouched for), claims rejected (rule: token), the served model and the latency. Exit 0 always (it reports).
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { Chess } from "chess.js";
import { buildGameFacts, buildGeneralFacts, buildTurnFacts, buildVerifyScope, evalFact, type CoachGameInput, type ToolResultInput, type WhatIfInput } from "@repo/chess-analysis/coach/facts";
import type { VerifyScope } from "@repo/chess-analysis/verify/positions";
import { engineLine, engineLineMoves } from "@repo/chess-analysis/coach/engine-line";
import type { Failure } from "@repo/chess-analysis/verify/index";
import { typedWhatIf } from "@repo/chess-analysis/coach/whatif";
import { SentenceSplitter } from "@repo/chess-analysis/text/sentences";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { GAME_A_GENERAL, RUN3_QUESTIONS, stagingInput, stagingScope } from "@repo/chess-analysis/fixtures/coach/staging";
import type { ChatMessage } from "@repo/contracts/internal/openrouter";
import { afterDropped, assemblePrompt, DRAFT_DROP_LIMIT, draftVerdict, LIST_MARKER_RE, generalTurnMessage, PROMPT_CANARY, regenerateMessage, turnMessage } from "@/lib/coach/prompt";
import { appendToolRound, COACH_TOOLS, runTools, storedEvalOf, type ToolContext } from "@/lib/coach/tools";
import { workerEngine, type EngineClient } from "@/lib/coach/engine-client";

// The LLM layer imports `server-only` (a Next.js guard): outside Next it resolves to an empty module here, and the
// layer is imported only after the hook is in place.
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: "data:text/javascript,export%20%7B%7D", shortCircuit: true } : next(specifier, context)),
});

/**
 * The engine: the worker's /engine/analyse when ANALYSIS_WORKER_URL is set, else a local Stockfish binary named by
 * LIVE_STOCKFISH (the same engine the worker's interactive lane runs, 250k nodes, multipv 1, White-POV scores), else
 * none (the what-if gets no reply line, as when the engine is offline).
 */
const localEngine: EngineClient = (body) =>
  new Promise((resolve) => {
    const bin = process.env.LIVE_STOCKFISH;
    const started = performance.now();
    if (!bin) return resolve({ ok: false, reason: "unavailable", ms: 0 });
    const sf = spawn(bin, [], { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    let done = false;
    const finish = (r: Awaited<ReturnType<EngineClient>>) => {
      if (done) return;
      done = true;
      sf.kill();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout", ms: Math.round(performance.now() - started) }), 5_000);
    sf.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (!/\nbestmove /.test(out)) return;
      clearTimeout(timer);
      const info = out.split("\n").filter((l) => / multipv 1 .* pv /.test(l) || (/^info .* pv /.test(l) && !/ multipv /.test(l))).pop() ?? "";
      const m = / score (cp|mate) (-?\d+) .*? pv (.+)$/.exec(info);
      if (!m) return finish({ ok: false, reason: "unavailable", ms: Math.round(performance.now() - started) });
      // The searched side's score → White's view.
      const fen = (() => {
        try {
          const c = new Chess(body.fen);
          for (const u of body.moves ?? []) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
          return c.fen();
        } catch {
          return body.fen;
        }
      })();
      const sign = fen.split(" ")[1] === "w" ? 1 : -1;
      const v = sign * Number(m[2]);
      const pvUci = (m[3] as string).trim().split(/\s+/).slice(0, 12);
      const line = m[1] === "cp" ? { cp: v, mate: null, pvUci } : { cp: null, mate: v, pvUci };
      finish({ ok: true, result: { fen, nodes: 250_000, depth: 0, cached: false, ms: Math.round(performance.now() - started), lines: [line] }, ms: Math.round(performance.now() - started) });
    });
    sf.stdin.write(`uci\nisready\nposition fen ${body.fen}${body.moves?.length ? ` moves ${body.moves.join(" ")}` : ""}\ngo nodes 250000\n`);
  });
const engine: EngineClient = process.env.ANALYSIS_WORKER_URL ? workerEngine : localEngine;

type Row = {
  id: string;
  outcome: "answered" | "fallback" | "code";
  shown: string[];
  checked: string[];
  rejected: string[];
  model: string | null;
  ms: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
};

async function ask(q: (typeof RUN3_QUESTIONS)[number]): Promise<Row> {
  const started = performance.now();
  const { input, ply } = stagingInput(q.scope);
  const base = { ...stagingScope(q.scope), canary: PROMPT_CANARY };
  const toolResults: ToolResultInput[] = [];
  let whatIf: WhatIfInput | null = null;
  const scope = (): VerifyScope => {
    if (input && whatIf) return { ...buildVerifyScope(input, { ply, question: { kind: q.kind, text: q.question }, whatIf }, { toolResults }), canary: PROMPT_CANARY };
    return toolResults.length ? { ...stagingScope(q.scope, toolResults), canary: PROMPT_CANARY } : base;
  };
  const row: Row = { id: q.id, outcome: "fallback", shown: [], checked: [], rejected: [], model: null, ms: 0, calls: 0, inputTokens: 0, outputTokens: 0, costMicroUsd: 0 };
  // As the pipeline: a what-if typed in the question (or a chip's) is read by code first.
  const typed = typedWhatIf(q.question, base);
  if (typed.kind === "illegal") {
    row.outcome = "code";
    row.shown.push(typed.text);
    row.ms = Math.round(performance.now() - started);
    return row;
  }
  let whatIfBlock = "";
  if (typed.kind === "legal") {
    const res = await engine({ v: 1, fen: typed.fen, moves: [typed.uci], multipv: 1, reqId: `live-${q.id}` }, { signal: new AbortController().signal });
    const reply = res.ok ? (res.result.lines[0]?.pvUci ?? []) : [];
    const ev = res.ok && res.result.lines[0] ? storedEvalOf(res.result.lines[0]) : null;
    toolResults.push({ kind: "play", fen: typed.fen, uci: [typed.uci, ...reply], evalAfter: ev });
    whatIfBlock = whatIfFactsBlock(typed, reply, ev, base.userColor);
    // As the pipeline: in the asked position the typed what-if is the turn's what-if.
    if (input && typed.fen === base.askedFen) whatIf = { uci: typed.uci, replyPv: reply, eval: ev };
  }
  const general = { recentGames: [GAME_A_GENERAL], weakness: null, bank: null };
  const facts = input ? buildGameFacts(input) : buildGeneralFacts(general);
  const turnBase = input
    ? turnMessage(buildTurnFacts(input as CoachGameInput, { ply, question: { kind: q.kind, text: q.question }, whatIf }))
    : generalTurnMessage({ question: q.question, kind: q.kind });
  const turn: ChatMessage =
    whatIfBlock && typeof turnBase.content === "string" ? { ...turnBase, content: `${whatIfBlock}\n${turnBase.content}` } : turnBase;
  const { getLlm } = await import("@/lib/coach/llm");
  const llm = getLlm();
  const toolCtx: ToolContext = {
    knownEpds: new Set(),
    scope: input ? "game" : "general",
    game: input,
    generalFacts: input ? null : buildGeneralFacts(general),
    userColor: base.userColor,
    engine,
    openings: async () => [],
    signal: new AbortController().signal,
  };
  let messages: ChatMessage[] = assemblePrompt({ ttl: "5m", facts, history: [], turn });
  for (const attempt of [1, 2] as const) {
    const shown: string[] = [];
    const dropped: { text: string; failures: Failure[] }[] = [];
    let tooMany = false;
    let seen = 0;
    let firstDropped = false;
    let lastDropped = false;
    for (let round = 0; round < 3 && !tooMany; round++) {
      const splitter = new SentenceSplitter();
      const stream = llm.stream({ purpose: "chat", messages, tools: [...COACH_TOOLS[toolCtx.scope]], toolChoice: round < 2 ? "auto" : "none", signal: new AbortController().signal });
      const take = (raw: string) => {
        if (LIST_MARKER_RE.test(raw)) return true;
        const kept = lastDropped ? afterDropped(raw) : raw;
        const leaning = kept === null;
        const s = kept ?? raw;
        const r0 = verifySentence(s, scope());
        seen += 1;
        lastDropped = !r0.ok || leaning;
        const r: typeof r0 = leaning ? { ok: false, failures: [{ rule: "V12", token: s.slice(0, 20), reason: "leans on a removed sentence" }] } : r0;
        if (!r.ok) {
          if (seen === 1) firstDropped = true;
          dropped.push({ text: s, failures: r.failures });
          row.rejected.push(`draft ${attempt}: "${s}" -> ${r.failures.map((f) => `${f.rule} ${f.token} (${f.reason})`).join("; ")}`);
          // As the pipeline: too many drops, or the first sentence dropped, ends the draft.
          tooMany = dropped.length > DRAFT_DROP_LIMIT || firstDropped;
          return !tooMany;
        }
        shown.push(s);
        row.checked.push(...r.checks.map((c) => `${c.san}/${c.source}`));
        return true;
      };
      outer: for await (const ev of stream) {
        if (ev.type !== "text") continue;
        for (const s of splitter.push(ev.delta)) if (!take(s)) break outer;
      }
      const final = await stream.final();
      row.calls += 1;
      row.inputTokens += final.usage.promptTokens;
      row.outputTokens += final.usage.completionTokens;
      row.costMicroUsd += final.cost.microUsd;
      row.model = final.model ?? row.model;
      if (tooMany) break;
      if (final.stop === "tool_calls" && final.toolCalls.length) {
        const outcomes = await runTools(final.toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })), toolCtx);
        for (const o of outcomes) if (o.result) toolResults.push(o.result);
        messages = appendToolRound(messages, final.message, outcomes);
        continue;
      }
      // As the pipeline: an answer cut at max_tokens shows no partial last sentence.
      if (final.stop !== "max_tokens") for (const s of splitter.flush()) if (!take(s)) break;
      break;
    }
    const verdict = draftVerdict(shown.length, tooMany ? DRAFT_DROP_LIMIT + 1 : dropped.length, attempt, firstDropped);
    if (verdict === "accept") {
      row.outcome = "answered";
      row.shown = shown;
      break;
    }
    if (verdict === "fallback") break;
    messages = [...messages, regenerateMessage(dropped.flatMap((d) => d.failures), dropped)];
  }
  row.ms = Math.round(performance.now() - started);
  return row;
}

/** The what-if facts the pipeline adds to the turn (`<whatif_facts>`). */
function whatIfFactsBlock(
  t: Extract<ReturnType<typeof typedWhatIf>, { kind: "legal" }>,
  reply: readonly string[],
  ev: number | null,
  user: "w" | "b",
): string {
  const line = engineLine(t.fen, [t.uci, ...reply], ev ?? 0);
  const facts = { move: t.san, after: t.anchor, legal: true, line: line ? engineLineMoves(line) : t.san, evalAfterLine: ev === null ? null : evalFact(ev, user) };
  return `<whatif_facts>\n${JSON.stringify(facts)}\n</whatif_facts>`;
}

async function main(): Promise<void> {
  if (!process.env.OPENROUTER_API_KEY) {
    console.log("OPENROUTER_API_KEY is not set: nothing to do (this script only runs against the real models).");
    return;
  }
  const onlyArg = process.argv.indexOf("--only");
  const only = onlyArg > 0 ? new Set((process.argv[onlyArg + 1] ?? "").split(",")) : null;
  const rows: Row[] = [];
  for (const q of RUN3_QUESTIONS) {
    if (only && !only.has(q.id)) continue;
    let r: Row;
    try {
      r = await ask(q);
    } catch (err) {
      r = { id: q.id, outcome: "fallback", shown: [], checked: [], rejected: [`error: ${err instanceof Error ? err.message.slice(0, 120) : "unknown"}`], model: null, ms: 0, calls: 0, inputTokens: 0, outputTokens: 0, costMicroUsd: 0 };
    }
    rows.push(r);
    console.log(`${r.id.padEnd(5)} ${r.outcome.padEnd(8)} ${String(r.ms).padStart(6)} ms  model ${r.model ?? "-"}  calls ${r.calls}  in ${r.inputTokens}  out ${r.outputTokens}  usd ${(r.costMicroUsd / 1e6).toFixed(5)}  checked ${r.checked.length}  rejected ${r.rejected.length}`);
    for (const s of r.shown) console.log(`        > ${s}`);
    for (const f of r.rejected) console.log(`        x ${f}`);
  }
  const n = (k: Row["outcome"]) => rows.filter((r) => r.outcome === k).length;
  const sum = (k: "calls" | "inputTokens" | "outputTokens" | "costMicroUsd") => rows.reduce((acc, r) => acc + r[k], 0);
  console.log(`\n${rows.length} questions: ${n("answered")} answered, ${n("code")} code answers, ${n("fallback")} fell back; calls ${sum("calls")}, input ${sum("inputTokens")}, output ${sum("outputTokens")}, usd ${(sum("costMicroUsd") / 1e6).toFixed(4)}`);
  const out = process.argv.indexOf("--json");
  if (out > 0 && process.argv[out + 1]) writeFileSync(process.argv[out + 1] as string, JSON.stringify(rows, null, 1));
}

void main();
