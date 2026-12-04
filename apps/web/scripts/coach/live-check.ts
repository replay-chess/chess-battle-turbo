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
import { writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { buildGameFacts, buildGeneralFacts, buildTurnFacts, type CoachGameInput } from "@repo/chess-analysis/coach/facts";
import { typedWhatIf } from "@repo/chess-analysis/coach/whatif";
import { SentenceSplitter } from "@repo/chess-analysis/text/sentences";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { GAME_A_GENERAL, RUN3_QUESTIONS, stagingInput, stagingScope } from "@repo/chess-analysis/fixtures/coach/staging";
import type { ChatMessage } from "@repo/contracts/internal/openrouter";
import { assemblePrompt, generalTurnMessage, PROMPT_CANARY, regenerateMessage, turnMessage } from "@/lib/coach/prompt";
import { appendToolRound, COACH_TOOLS, runTools, type ToolContext } from "@/lib/coach/tools";
import { workerEngine } from "@/lib/coach/engine-client";

// The LLM layer imports `server-only` (a Next.js guard): outside Next it resolves to an empty module here, and the
// layer is imported only after the hook is in place.
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: "data:text/javascript,export%20%7B%7D", shortCircuit: true } : next(specifier, context)),
});

type Row = {
  id: string;
  outcome: "answered" | "fallback" | "code";
  shown: string[];
  checked: string[];
  rejected: string[];
  model: string | null;
  ms: number;
};

async function ask(q: (typeof RUN3_QUESTIONS)[number]): Promise<Row> {
  const started = performance.now();
  const { input, ply } = stagingInput(q.scope);
  const scope = { ...stagingScope(q.scope), canary: PROMPT_CANARY };
  const row: Row = { id: q.id, outcome: "fallback", shown: [], checked: [], rejected: [], model: null, ms: 0 };
  const typed = typedWhatIf(q.question, scope);
  if (typed.kind === "illegal") {
    row.outcome = "code";
    row.shown.push(typed.text);
    row.ms = Math.round(performance.now() - started);
    return row;
  }
  const general = { recentGames: [GAME_A_GENERAL], weakness: null, bank: null };
  const facts = input ? buildGameFacts(input) : buildGeneralFacts(general);
  const turn = input
    ? turnMessage(buildTurnFacts(input as CoachGameInput, { ply, question: { kind: q.kind, text: q.question } }))
    : generalTurnMessage({ question: q.question, kind: q.kind });
  const { getLlm } = await import("@/lib/coach/llm");
  const llm = getLlm();
  const toolCtx: ToolContext = {
    knownEpds: new Set(),
    scope: input ? "game" : "general",
    game: input,
    generalFacts: input ? null : buildGeneralFacts(general),
    userColor: scope.userColor,
    engine: workerEngine,
    openings: async () => [],
    signal: new AbortController().signal,
  };
  let messages: ChatMessage[] = assemblePrompt({ ttl: "5m", facts, history: [], turn });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const shown: string[] = [];
    let failed: string[] | null = null;
    for (let round = 0; round < 3 && !failed; round++) {
      const splitter = new SentenceSplitter();
      const stream = llm.stream({ purpose: "chat", messages, tools: [...COACH_TOOLS[toolCtx.scope]], toolChoice: round < 2 ? "auto" : "none", signal: new AbortController().signal });
      const take = (s: string) => {
        const r = verifySentence(s, scope);
        if (!r.ok) {
          failed = r.failures.map((f) => `${f.rule}: ${f.token} (${f.reason})`);
          return false;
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
      row.model = final.model ?? row.model;
      if (failed) break;
      if (final.stop === "tool_calls" && final.toolCalls.length) {
        const outcomes = await runTools(final.toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })), toolCtx);
        messages = appendToolRound(messages, final.message, outcomes);
        continue;
      }
      for (const s of splitter.flush()) if (!take(s)) break;
      break;
    }
    if (!failed && shown.length > 0) {
      row.outcome = "answered";
      row.shown = shown;
      break;
    }
    if (failed) row.rejected.push(...(failed as string[]).map((f) => `draft ${attempt}: ${f}`));
    messages = [...messages, regenerateMessage((failed ?? ["no text"]).map((f) => ({ rule: "V1", token: f.slice(0, 40), reason: "failed" })))];
  }
  row.ms = Math.round(performance.now() - started);
  return row;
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
      r = { id: q.id, outcome: "fallback", shown: [], checked: [], rejected: [`error: ${err instanceof Error ? err.message.slice(0, 120) : "unknown"}`], model: null, ms: 0 };
    }
    rows.push(r);
    console.log(`${r.id.padEnd(5)} ${r.outcome.padEnd(8)} ${String(r.ms).padStart(6)} ms  model ${r.model ?? "-"}  checked ${r.checked.length}  rejected ${r.rejected.length}`);
    for (const s of r.shown) console.log(`        > ${s}`);
    for (const f of r.rejected) console.log(`        x ${f}`);
  }
  const n = (k: Row["outcome"]) => rows.filter((r) => r.outcome === k).length;
  console.log(`\n${rows.length} questions: ${n("answered")} answered, ${n("code")} code answers, ${n("fallback")} fell back`);
  const out = process.argv.indexOf("--json");
  if (out > 0 && process.argv[out + 1]) writeFileSync(process.argv[out + 1] as string, JSON.stringify(rows, null, 1));
}

void main();
