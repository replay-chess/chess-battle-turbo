// LIVE CHECK (manual; never in CI or the automated suites): the 14 questions of staging run 3 (2026-12-04), and with
// `--run4` the fixture-backed questions of browser run 4, against the REAL OpenRouter models through the coach's real
// answer path (coach catalogue, PROMPT_VERSION 7): the typed what-if read by code (an illegal one is a code answer), the
// engine's line for a legal one, the turn's claim catalogue (packages/chess-analysis/src/coach/claims.ts), the same
// prompt (lib/coach/prompt.ts: system, <game_claims>, <claims>, the question), the same OpenRouter provider with
// structured output (COACH_CHAT_MODEL, COACH_CHAT_FALLBACK_MODELS, COACH_EFFORT …), the streamed JSON items rendered
// by the same AnswerRenderer (connective check, unknown ids, the verifier backstop) and one regenerate only when the
// first answer showed nothing, as lib/coach/ask.server.ts does. The games are the staging fixtures; no database, no
// Clerk, no fair-use charge. The general thread carries a Weakness Profile and a bank (fixtures GENERAL_WEAKNESS,
// GENERAL_BANK) so the study question has data.
//
// Usage (the key is read into the child process by the harness wrapper and never printed):
//   ~/.config/replay-chess/build/coach-cat/bin/live.sh <tag> [--only Q1,Q6] [--run4] [--review n]
// Prints per question: answered / fell back / code answer, the time to the first sentence, every sentence shown with
// the claim keys it is built from, the items refused (unknown id, chess in a connective, backstop), the served model,
// calls, tokens and cost. Exit 0 always (it reports).
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { Chess } from "chess.js";
import { buildGameCatalogue, buildGeneralCatalogue, catalogueWhatIf, gameContext, turnContext, type Catalogue } from "@repo/chess-analysis/coach/claims";
import { ANSWER_JSON_SCHEMA, ANSWER_SCHEMA_NAME, AnswerRenderer, ItemStream, renderAnswer, type ItemProblem } from "@repo/chess-analysis/coach/answer";
import { typedWhatIf } from "@repo/chess-analysis/coach/whatif";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { GAME_A_GENERAL, GENERAL_BANK, GENERAL_WEAKNESS, RUN3_QUESTIONS, RUN4_QUESTIONS, RUN5_QUESTIONS, RUN6_QUESTIONS, stagingInput, stagingScope } from "@repo/chess-analysis/fixtures/coach/staging";
import { answerPly, routeQuestion } from "@repo/chess-analysis/coach/route";
import { replayOf } from "@repo/chess-analysis/coach/facts";
import type { ChatMessage } from "@repo/contracts/internal/openrouter";
import { assemblePrompt, PROMPT_CANARY, regenerateMessage } from "@/lib/coach/prompt";
import { storedEvalOf } from "@/lib/coach/tools";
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

type Question = (typeof RUN3_QUESTIONS)[number] & { chipKey?: string; follows?: string };
type Row = {
  id: string;
  question: string;
  outcome: "answered" | "fallback" | "code";
  /** Each sentence shown, with the claim keys it is built from. */
  shown: { text: string; keys: string[] }[];
  /** Items refused (unknown id, chess in a connective, the backstop …). */
  refused: string[];
  claims: number;
  model: string | null;
  ms: number;
  firstSentenceMs: number | null;
  /** The first sentence the MODEL's items settled (the server's direct answer comes before it). */
  firstModelSentenceMs: number | null;
  /** The routed question type and the claims the server said itself. */
  type: string;
  required: string[];
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costMicroUsd: number;
  regenerated: boolean;
};

const GENERAL = { recentGames: [GAME_A_GENERAL], weakness: GENERAL_WEAKNESS, bank: GENERAL_BANK };

async function ask(q: Question, previousKeys: string[] = []): Promise<Row> {
  const started = performance.now();
  const { input, ply: boardPly } = stagingInput(q.scope);
  // As the pipeline (round 8): a question naming a move elsewhere in the game is answered at that move's position.
  const ply = input && q.kind === "typed" ? answerPly(replayOf(input).san, input.startPly, q.question, boardPly) : boardPly;
  const row: Row = { id: q.id, question: q.question, outcome: "fallback", shown: [], refused: [], claims: 0, model: null, ms: 0, firstSentenceMs: null, firstModelSentenceMs: null, type: "", required: [], calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, costMicroUsd: 0, regenerated: false };
  const base = { ...stagingScope(q.scope), canary: PROMPT_CANARY };
  // As the pipeline: a what-if typed in the question is read by code first; the engine runs a legal one.
  const typed = q.kind === "typed" ? typedWhatIf(q.question, base) : ({ kind: "none" } as const);
  let engineLine: { replyPv: string[]; eval: number | null } | null = null;
  if (typed.kind === "legal") {
    const res = await engine({ v: 1, fen: typed.fen, moves: [typed.uci], multipv: 1, reqId: `live-${q.id}` }, { signal: new AbortController().signal });
    if (res.ok) engineLine = { replyPv: res.result.lines[0]?.pvUci ?? [], eval: res.result.lines[0] ? storedEvalOf(res.result.lines[0]) : null };
  }
  const whatIf = catalogueWhatIf(typed, engineLine);
  const question = { kind: q.kind, text: q.question };
  const cat: Catalogue = input
    ? buildGameCatalogue(input, { ply, question, whatIf, boardPly }, { canary: PROMPT_CANARY })
    : buildGeneralCatalogue(GENERAL, { question, askedFen: GAME_A_GENERAL.startFen, userColor: "w", whatIf }, { canary: PROMPT_CANARY });
  row.claims = cat.claims.length;
  // As the pipeline (Round 7): the question routed by the server, its required claims said by the renderer.
  const route = routeQuestion(cat.claims, { text: q.question, chipKey: q.chipKey, whatIf: whatIf !== null, ply, previousKeys });
  row.type = route.type;
  row.required = route.required;
  const show = (text: string, keys: string[]) => {
    // Independent re-check of what would be shown (the renderer already ran the backstop).
    // (Quoted authored text, the opening notes, is not re-verified: CAT-12.)
    if (!keys.includes("game.opening_notes") && !verifySentence(text, cat.verifyScope).ok) row.refused.push(`NOT VERIFIED (would be a bug): ${text}`);
    if (row.firstSentenceMs === null) row.firstSentenceMs = Math.round(performance.now() - started);
    row.shown.push({ text, keys });
  };
  // Code answers: an illegal what-if; a legal one with the engine down.
  const code = (keys: string[]) => {
    const items = keys.map((k) => cat.claims.find((c) => c.key === k)).filter((c) => !!c).map((c) => ({ claim: c!.id, say: null }));
    for (const s of renderAnswer(cat, items, { required: route.required, avoid: route.avoid }).sentences) show(s.text, s.keys);
    row.outcome = "code";
    row.ms = Math.round(performance.now() - started);
    return row;
  };
  if (whatIf?.kind === "illegal") return code(["whatif.illegal"]);
  if (route.only) return code(route.required);
  if (whatIf?.kind === "legal" && whatIf.replyPv === null) return code(cat.claims.filter((c) => c.key.startsWith("whatif.")).map((c) => c.key));

  const { getLlm } = await import("@/lib/coach/llm");
  const llm = getLlm();
  const messages: ChatMessage[] = assemblePrompt({
    ttl: "5m",
    catalogue: cat,
    gameContext: input ? gameContext(input) : "Context: the player's recent games and training (no single game).",
    turnContext: input ? turnContext(input, ply) : null,
    history: previousKeys.length > 0 ? [{ question: "(the previous question)", keys: previousKeys }] : [],
    question: q.question,
    said: route.required,
  });
  let problems: ItemProblem[] = [];
  let firstMessage: ChatMessage | null = null;
  for (const attempt of [1, 2] as const) {
    if (attempt === 2) {
      if (row.shown.length > 0) break;
      row.regenerated = true;
    }
    const renderer = new AnswerRenderer(cat, { maxSentences: 12, required: route.required, avoid: route.avoid, recent: previousKeys });
    const reader = new ItemStream();
    const req = attempt === 1 ? messages : [...messages, ...(firstMessage ? [firstMessage] : []), regenerateMessage(problems)];
    const stream = llm.stream({ purpose: "chat", messages: req, responseFormat: { name: ANSWER_SCHEMA_NAME, schema: ANSWER_JSON_SCHEMA, strict: true }, signal: new AbortController().signal });
    for await (const ev of stream) {
      if (ev.type !== "text") continue;
      for (const raw of reader.push(ev.delta))
        for (const s of renderer.push(raw)) {
          if (row.firstModelSentenceMs === null) row.firstModelSentenceMs = Math.round(performance.now() - started);
          show(s.text, s.keys);
        }
    }
    const final = await stream.final();
    if (final.stop === "end_turn") for (const s of renderer.finishedQuietly()) show(s.text, s.keys);
    for (const s of renderer.flush()) show(s.text, s.keys);
    if (!reader.started()) renderer.problems.push({ index: 0, kind: "unreadable", detail: `no items array (${final.text.slice(0, 80).replace(/\s+/g, " ")})` });
    row.calls += 1;
    row.inputTokens += final.usage.promptTokens;
    row.outputTokens += final.usage.completionTokens;
    row.reasoningTokens += final.usage.reasoningTokens;
    row.costMicroUsd += final.cost.microUsd;
    row.model = final.model ?? row.model;
    problems = renderer.problems;
    firstMessage = final.message as ChatMessage;
    for (const p of renderer.problems) row.refused.push(`attempt ${attempt}: ${p.kind} ${p.detail}`);
  }
  // As the pipeline (round 8): two unusable drafts and a known direct answer → the server's answer.
  if (row.shown.length === 0 && route.required.length > 0) {
    for (const s of renderAnswer(cat, [], { required: route.required, avoid: route.avoid }).sentences) show(s.text, s.keys);
    if (row.shown.length > 0) row.refused.push("server answer after two unusable drafts");
  }
  row.outcome = row.shown.length > 0 ? "answered" : "fallback";
  row.ms = Math.round(performance.now() - started);
  return row;
}

/* ---- Review text through the worker's own code path (coach catalogue: the model picks claims) --------------- */

const WORKER = "../../../analysis-worker/src";
async function reviewSetup() {
  const job = await import(`${WORKER}/jobs/review-text`);
  const prompts = await import(`${WORKER}/prompts/review-system-v2`);
  const { readFileSync } = await import("node:fs");
  const row = JSON.parse(readFileSync(new URL(`${WORKER}/testing/live-review-game.json`, import.meta.url), "utf8"));
  const loaded = job.toLoaded(row);
  const color = "w" as const;
  const template = job.templateText(loaded, color);
  const input = job.coachInputOf(loaded, color);
  const scopes = job.scopesOf(input);
  const cats = job.reviewCataloguesOf(input, template, scopes);
  return { job, prompts, loaded, template, input, scopes, cats, factsText: job.reviewFactsOf(input, cats) as string };
}

/**
 * `--review-probe`: the review prompt with several `reasoning` settings, raw (no client logic), to see what the model
 * does with each: finish reason, completion and reasoning tokens, whether the content is the JSON object. Settings come
 * from LIVE_REVIEW_PROBE (a JSON array of {max_tokens, reasoning}); the default probes the dev setting and its options.
 */
async function reviewProbe(): Promise<void> {
  const { prompts, factsText } = await reviewSetup();
  console.log(`review facts: ${factsText.length} chars; system prompt ${prompts.REVIEW_SYSTEM_V2.length} chars`);
  const model = process.env.COACH_TEXT_MODEL ?? process.env.COACH_CHAT_MODEL ?? "z-ai/glm-5.3-flash";
  const settings: { max_tokens: number; reasoning?: Record<string, unknown> }[] = process.env.LIVE_REVIEW_PROBE
    ? JSON.parse(process.env.LIVE_REVIEW_PROBE)
    : [
        { max_tokens: 4000, reasoning: { max_tokens: 2000 } },
        { max_tokens: 4000, reasoning: { effort: "low" } },
      ];
  for (const st of settings) {
    const started = Date.now();
    const body = {
      model,
      messages: [
        { role: "system", content: prompts.REVIEW_SYSTEM_V2 },
        { role: "user", content: factsText },
      ],
      stream: false,
      max_tokens: st.max_tokens,
      response_format: { type: "json_object" },
      ...(st.reasoning ? { reasoning: st.reasoning } : {}),
    };
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const ms = Date.now() - started;
    const data = (await res.json().catch(() => null)) as {
      provider?: string;
      error?: { message?: string };
      choices?: { finish_reason?: string; message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number }; cost?: number };
    } | null;
    const content = data?.choices?.[0]?.message?.content ?? "";
    let json = false;
    try {
      json = typeof JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) === "object";
    } catch {
      json = false;
    }
    console.log(
      `probe max_tokens=${st.max_tokens} reasoning=${JSON.stringify(st.reasoning ?? null)} → HTTP ${res.status} ${data?.error?.message?.slice(0, 140) ?? ""}` +
        ` provider=${data?.provider ?? "-"} finish=${data?.choices?.[0]?.finish_reason ?? "-"} prompt=${data?.usage?.prompt_tokens ?? "-"}` +
        ` completion=${data?.usage?.completion_tokens ?? "-"} reasoning=${data?.usage?.completion_tokens_details?.reasoning_tokens ?? "-"}` +
        ` content=${content.length} json=${json} usd=${data?.usage?.cost ?? "-"} ms=${ms}`,
    );
  }
}

type ReviewCall = {
  outcome: string;
  finishReason: string | null;
  usage: { promptTokens: number; completionTokens: number; reasoningTokens: number };
  effort?: string | null;
  effortFallbacks?: unknown;
  emptyReason?: string | null;
  cost: { microUsd: number };
};
type RenderedField = { ok: boolean; sentences: { text: string; keys: string[] }[]; problems: string[] };

/**
 * `--review [n]`: n reviews of the fixture game through the worker's own client, prompt (REVIEW_SYSTEM_V2: claim ids),
 * catalogue rendering, ending rule and one regenerate. Prints every rendered sentence per field (with the claim keys it
 * was built from), the items dropped, every call's tokens and cost, and the totals.
 */
async function reviewLive(n: number): Promise<void> {
  const { job, prompts, template, scopes, cats, factsText } = await reviewSetup();
  const { llmConfigFromEnv, createWorkerLlm } = await import(`${WORKER}/llm/index`);
  const env = { ...process.env, COACH_LLM_PROVIDER: "openrouter", COACH_TEXT_MODEL: process.env.COACH_TEXT_MODEL ?? process.env.COACH_CHAT_MODEL, COACH_TEXT_EFFORT: process.env.COACH_TEXT_EFFORT ?? process.env.COACH_EFFORT };
  const llm = createWorkerLlm(llmConfigFromEnv(env, "dev"));
  console.log(`review facts: ${factsText.length} chars; system prompt ${prompts.REVIEW_SYSTEM_V2.length} chars; claims: game ${cats.game.claims.length}, moments ${[...cats.moments.values()].map((c: { claims: unknown[] }) => c.claims.length).join("/")}`);
  const rows: unknown[] = [];
  for (let i = 1; i <= n; i++) {
    const started = Date.now();
    const out = await job.modelReview({
      ask: (messages: { role: "user" | "assistant"; content: string }[]) =>
        llm.completeJson({ system: prompts.REVIEW_SYSTEM_V2, messages, schema: prompts.ReviewTextV2, schemaName: prompts.REVIEW_SCHEMA_NAME, maxTokens: prompts.REVIEW_MAX_TOKENS }),
      factsText,
      cats,
      scopes,
      template,
      ending: "You resigned.",
    });
    const ms = Date.now() - started;
    const calls = out.calls as ReviewCall[];
    const sum = (k: "promptTokens" | "completionTokens" | "reasoningTokens") => calls.reduce((a, c) => a + c.usage[k], 0);
    const usd = calls.reduce((a, c) => a + c.cost.microUsd, 0) / 1e6;
    console.log(`review ${i}: status ${out.plan.status} source ${out.plan.source} model ${out.model} regenerated ${out.regenerated} ms ${ms} calls ${calls.length} prompt ${sum("promptTokens")} completion ${sum("completionTokens")} reasoning ${sum("reasoningTokens")} usd ${usd.toFixed(5)}`);
    for (const c of calls) {
      console.log(`  call: outcome ${c.outcome} finish ${c.finishReason} prompt ${c.usage.promptTokens} completion ${c.usage.completionTokens} reasoning ${c.usage.reasoningTokens} effort ${c.effort ?? "-"} fallbacks ${JSON.stringify(c.effortFallbacks ?? [])} empty ${c.emptyReason ?? "-"} usd ${(c.cost.microUsd / 1e6).toFixed(5)}`);
    }
    const render = out.render as { summary: RenderedField; coachLine: RenderedField; bestDecision: RenderedField | null; moments: Map<number, RenderedField> } | null;
    const show = (name: string, f: RenderedField | null | undefined) => {
      if (!f) return;
      console.log(`  ${name}: ${f.ok ? "rendered" : "TEMPLATE"}`);
      for (const s of f.sentences) console.log(`    > ${s.text}   [${s.keys.join(", ") || "connective"}]`);
      for (const p of f.problems) console.log(`    x ${p}`);
    };
    if (render) {
      show("summary", render.summary);
      show("coachLine", render.coachLine);
      show("bestDecision", render.bestDecision);
      for (const [ply, f] of render.moments) show(`why@${ply}`, f);
    }
    // What is stored (rendered text v:true, template text v:false).
    const patch = out.plan.patch as { summary?: { t: string; v: boolean }[]; coachLine?: { t: string; v: boolean } | null; moments?: { ply: number; why?: { t: string; v: boolean }[] }[] };
    for (const sx of patch.summary ?? []) console.log(`  stored summary ${sx.v ? "V" : "t"} ${sx.t}`);
    if (patch.coachLine) console.log(`  stored coachLine ${patch.coachLine.v ? "V" : "t"} ${patch.coachLine.t}`);
    for (const m of patch.moments ?? []) for (const w of m.why ?? []) console.log(`  stored why@${m.ply} ${w.v ? "V" : "t"} ${w.t}`);
    for (const f of out.remaining as { field: string; problems: string[] }[]) console.log(`  template ${f.field}: ${f.problems.slice(0, 3).join(" | ").slice(0, 300)}`);
    rows.push({
      i,
      status: out.plan.status,
      ms,
      calls: calls.length,
      promptTokens: sum("promptTokens"),
      completionTokens: sum("completionTokens"),
      reasoningTokens: sum("reasoningTokens"),
      usd,
      patch,
      remaining: out.remaining,
    });
  }
  const outArg = process.argv.indexOf("--json");
  if (outArg > 0 && process.argv[outArg + 1]) writeFileSync(process.argv[outArg + 1] as string, JSON.stringify(rows, null, 1));
}

async function main(): Promise<void> {
  if (!process.env.OPENROUTER_API_KEY) {
    console.log("OPENROUTER_API_KEY is not set: nothing to do (this script only runs against the real models).");
    return;
  }
  // Round 9: the judge's 38 questions on the real games through the real route handlers (scripts/coach/real-eval).
  if (process.argv.includes("--real")) return (await import("./real-eval/run")).runRealEval(process.argv);
  if (process.argv.includes("--review-probe")) return reviewProbe();
  const reviewArg = process.argv.indexOf("--review");
  if (reviewArg > 0) return reviewLive(Number(process.argv[reviewArg + 1]) || 1);
  const onlyArg = process.argv.indexOf("--only");
  const only = onlyArg > 0 ? new Set((process.argv[onlyArg + 1] ?? "").split(",")) : null;
  // `--run6`: browser run 6's questions on the fixtures plus run 5's (round 8: 27 questions).
  // `--run5`: browser run 5's questions on the fixtures plus run 4's move-by-move question (14, the Round 7 measure).
  const questions: readonly Question[] = process.argv.includes("--run6")
    ? [...RUN6_QUESTIONS, ...RUN5_QUESTIONS]
    : process.argv.includes("--run5")
    ? [...RUN5_QUESTIONS, ...RUN4_QUESTIONS.filter((x) => x.id === "R4-Q3")]
    : process.argv.includes("--run4")
      ? [...RUN3_QUESTIONS, ...RUN4_QUESTIONS]
      : RUN3_QUESTIONS;
  const rows: Row[] = [];
  for (const q of questions) {
    if (only && !only.has(q.id)) continue;
    let r: Row;
    // A follow-up is asked after the question it follows (its shown keys are the thread's last answer).
    const prev = q.follows ? rows.find((x) => x.id === q.follows) : undefined;
    try {
      r = await ask(q, prev ? prev.shown.flatMap((x) => x.keys) : []);
    } catch (err) {
      r = { id: q.id, question: q.question, outcome: "fallback", shown: [], refused: [`error: ${err instanceof Error ? err.message.slice(0, 160) : "unknown"}`], claims: 0, model: null, ms: 0, firstSentenceMs: null, firstModelSentenceMs: null, type: "", required: [], calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, costMicroUsd: 0, regenerated: false };
    }
    rows.push(r);
    console.log(`${r.id.padEnd(6)} ${r.outcome.padEnd(8)} first ${String(r.firstSentenceMs ?? "-").padStart(6)} ms  total ${String(r.ms).padStart(6)} ms  model ${r.model ?? "-"}  claims ${r.claims}  calls ${r.calls}${r.regenerated ? " (regenerated)" : ""}  in ${r.inputTokens}  out ${r.outputTokens} (reasoning ${r.reasoningTokens})  usd ${(r.costMicroUsd / 1e6).toFixed(5)}`);
    console.log(`        ? ${r.question}   [${r.type}; server says ${r.required.join(", ") || "-"}; first model sentence ${r.firstModelSentenceMs ?? "-"} ms]`);
    for (const s of r.shown) console.log(`        > ${s.text}   [${s.keys.join(", ")}]`);
    for (const f of r.refused) console.log(`        x ${f}`);
  }
  const n = (k: Row["outcome"]) => rows.filter((r) => r.outcome === k).length;
  const sum = (k: "calls" | "inputTokens" | "outputTokens" | "reasoningTokens" | "costMicroUsd") => rows.reduce((acc, r) => acc + r[k], 0);
  const firsts = rows.map((r) => r.firstSentenceMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const median = firsts.length ? firsts[Math.floor((firsts.length - 1) / 2)] : null;
  const modelFirsts = rows.map((r) => r.firstModelSentenceMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const modelMedian = modelFirsts.length ? modelFirsts[Math.floor((modelFirsts.length - 1) / 2)] : null;
  console.log(`median first MODEL sentence ${modelMedian ?? "-"} ms`);
  console.log(`\n${rows.length} questions: ${n("answered")} answered, ${n("code")} code answers, ${n("fallback")} fell back; median first sentence ${median ?? "-"} ms; calls ${sum("calls")}, input ${sum("inputTokens")}, output ${sum("outputTokens")} (reasoning ${sum("reasoningTokens")}), usd ${(sum("costMicroUsd") / 1e6).toFixed(4)}`);
  const out = process.argv.indexOf("--json");
  if (out > 0 && process.argv[out + 1]) writeFileSync(process.argv[out + 1] as string, JSON.stringify(rows, null, 1));
}

void main();
