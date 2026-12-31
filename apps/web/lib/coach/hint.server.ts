// CO-6 hint wording (phase-07 plan §5.7, §8.12; AP-37): two levels of help for a position and its best move.
//
//   level 1  "Look at your {piece} on {from}."             (template; highlight [from])
//   level 2  "{SAN} {motif phrase}." / "{SAN} is the engine’s move here."   (template; highlight [from, to])
//            With the `coach-hint-llm` flag, COACH_TEXT_MODEL rewords level 2 from the same facts (structured output
//            `{text}`); the wording is shown only when every sentence of it passes the verifier, else the template.
//
// Validation: a FEN chess.js rejects → 422 `illegal_position`; a `bestUci` not legal in it → 422 `illegal_moves`.
// `verified` = the verifier passed on the text served (templates pass by construction, CA hint.test.ts).
//
// Reuse comes from the Next data cache (`unstable_cache`, key sha1(fen|bestUci|level|version|wording), 30 days, tag
// `coach-hint`), shared across members because the input carries no member data; the HTTP answer has no `max-age`.
// The LLM path is cached under its own key only when it ran (a transient LLM failure throws inside the cached function
// so nothing is stored, and the template is served uncached); a tripped breaker never calls the model and uses the
// template key. The model's cost is charged to the member as background spend (`bgCostMicroUsd`, the cost cap) and to
// the org-wide day (the breaker), in `after()`.
import { createHash } from "node:crypto";
import type { CoachHint, CoachHintResponse } from "@repo/contracts/http/coach";
import type { TokenUsage } from "@repo/contracts/internal/openrouter";
import { extractJson } from "@repo/contracts/internal/openrouter";
import { encodeMove, J } from "@repo/chess-analysis/codec";
import { buildVerifyScope } from "@repo/chess-analysis/coach/facts";
import { HINT_TEXT_MAX, hintText } from "@repo/chess-analysis/coach/hint";
import { splitSentences } from "@repo/chess-analysis/text/sentences";
import { verifySentence, type VerifyScope } from "@repo/chess-analysis/verify/index";
import { absPlyOfFen } from "@repo/chess-analysis/verify/positions";
import { ApiError } from "@/lib/api/api-error";
import { cachedData } from "@/lib/api/context";
import type { Viewer } from "@/lib/auth/viewer";
import { rawTransaction } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { coachBreaker, type BreakerState } from "./breaker.server";
import { tracedLlm, type CoachTrace } from "./langfuse.server";
import type { LlmProvider } from "./llm/types";
import { answerCost, modelPrices, type AnswerCost } from "./pricing";
import { bgChargeSql, localDay, zoneOf } from "./quota.server";
import {
  captureCoachServerEvent,
  coachCount,
  coachDistribution,
  reportBreakerTripped,
  reportCostUnknown,
  reportPriceTableInvalid,
} from "./telemetry.server";

/** Bumped when the template or the LLM wording prompt changes (then `revalidateTag("coach-hint")`). */
export const HINT_PROMPT_VERSION = 1;
export const HINT_CACHE_TAG = "coach-hint";
export const HINT_CACHE_REVALIDATE_SEC = 2_592_000;
/** The LLM wording's own budget (§9.1 CO-6 LLM p95 ≤ 1.5 s); past it the template is served. */
export const HINT_LLM_TIMEOUT_MS = 2_500;
const HINT_LLM_MAX_TOKENS = 160;

export type HintWording = "template" | "llm";

/** The data-cache key of one hint (no member data in it). */
export function hintCacheKey(input: Pick<CoachHint, "fen" | "bestUci" | "level">, wording: HintWording): string {
  return createHash("sha1").update(`${input.fen}|${input.bestUci}|${input.level}|v${HINT_PROMPT_VERSION}|${wording}`).digest("hex");
}

/** The facts a hint is checked against: the position as a one-move game whose move is the engine's best. */
export function hintScope(fen: string, bestUci: string): VerifyScope {
  const color = fen.split(" ")[1] === "b" ? "b" : "w";
  return buildVerifyScope(
    {
      startFen: fen,
      startPly: absPlyOfFen(fen),
      moves: [bestUci],
      evals: [0, 0],
      best: [encodeMove(bestUci)],
      judgements: [J.BEST],
      lines: null,
      userColor: color,
      result: null,
      endMethod: null,
      timeClass: null,
      opening: null,
      userRating: null,
      moments: [],
    },
    { ply: 0, question: { kind: "typed", text: "hint" } },
  );
}

/** True when every sentence of `text` passes the verifier against the hint's facts. */
export function hintVerified(text: string, scope: VerifyScope): boolean {
  const sentences = splitSentences(text);
  return sentences.length > 0 && sentences.every((s) => verifySentence(s, scope).ok);
}

/** One model call of the wording (priced by WEB/lib/coach/pricing.ts on its served model). */
export type HintCall = { usage: TokenUsage; model: string };

export type HintServed = {
  response: CoachHintResponse;
  source: HintWording;
  /** True when the data cache answered (the hint function did not run in this request). */
  cached: boolean;
  /** The model call this request made (charged as background spend), if any. */
  call: HintCall | null;
};

const LLM_SYSTEM =
  "You reword one chess hint for a club player. Keep every move and square exactly as given, add no other move, " +
  "number or evaluation, and write one short sentence of at most 140 characters. Answer only with JSON {\"text\": \"…\"}.";

const HINT_JSON_SCHEMA = {
  type: "object",
  properties: { text: { type: "string", maxLength: HINT_TEXT_MAX } },
  required: ["text"],
  additionalProperties: false,
} as const;

/** The LLM wording of a level-2 template, or null when it does not pass (the caller serves the template). */
export async function llmWording(
  llm: LlmProvider,
  input: { fen: string; bestUci: string; template: string; highlight: string[] },
): Promise<{ text: string | null; call: HintCall }> {
  const facts = { hint: input.template, fen: input.fen, bestMove: input.bestUci, squares: input.highlight };
  const done = await llm.complete({
    purpose: "text",
    messages: [
      { role: "system", content: LLM_SYSTEM },
      { role: "user", content: JSON.stringify(facts) },
    ],
    responseFormat: { name: "coach_hint", schema: HINT_JSON_SCHEMA, strict: true },
    maxTokens: HINT_LLM_MAX_TOKENS,
    signal: AbortSignal.timeout(HINT_LLM_TIMEOUT_MS),
    hints: { json: { text: input.template }, fen: input.fen },
  });
  const call: HintCall = { usage: done.usage, model: done.model };
  if (done.stop !== "end_turn") return { text: null, call };
  const parsed = extractJson(done.text) as { text?: unknown } | null;
  const text = typeof parsed?.text === "string" ? parsed.text.trim() : "";
  if (!text || text.length > HINT_TEXT_MAX) return { text: null, call };
  return { text: hintVerified(text, hintScope(input.fen, input.bestUci)) ? text : null, call };
}

export type HintDeps = {
  /** The text model (lazy: the LLM module is server-only and loaded only when the wording runs). */
  llm: () => Promise<LlmProvider>;
};

const defaultDeps: HintDeps = {
  llm: async () => (await import("./llm")).getLlm(),
};

/**
 * CO-6: the hint for `input` (throws 422 `illegal_position` / `illegal_moves`). `wording` = `llm` only for level 2 with
 * the `coach-hint-llm` flag on and the breaker not tripped.
 */
export async function serveHint(input: CoachHint, opts: { llm: boolean; deps?: HintDeps; trace?: CoachTrace | null }): Promise<HintServed> {
  const template = hintText({ fen: input.fen, bestUci: input.bestUci, level: input.level });
  if (!template.ok) throw new ApiError(template.code);
  const deps = opts.deps ?? defaultDeps;
  const wording: HintWording = opts.llm && input.level === 2 ? "llm" : "template";
  let ran = false;
  let call: HintCall | null = null;

  const compute = async (): Promise<{ response: CoachHintResponse; source: HintWording }> => {
    ran = true;
    const templateResponse = {
      text: template.hint.text,
      verified: hintVerified(template.hint.text, hintScope(input.fen, input.bestUci)),
      highlight: template.hint.highlight,
    };
    if (wording === "template") return { response: templateResponse, source: "template" };
    // A failure here (provider down, timeout, misconfigured) throws: nothing is cached and the caller serves the template.
    const out = await llmWording(tracedLlm(await deps.llm(), opts.trace ?? null, () => ({ name: "hint-wording" })), { fen: input.fen, bestUci: input.bestUci, template: template.hint.text, highlight: template.hint.highlight });
    call = out.call;
    if (!out.text) return { response: templateResponse, source: "template" };
    return { response: { text: out.text, verified: true, highlight: template.hint.highlight }, source: "llm" };
  };

  try {
    const cachedFn = cachedData(compute, ["coach-hint", hintCacheKey(input, wording)], {
      tags: [HINT_CACHE_TAG],
      revalidate: HINT_CACHE_REVALIDATE_SEC,
    });
    const result = await cachedFn();
    return { ...result, cached: !ran, call };
  } catch (err) {
    if (wording === "template") throw err;
    const fallback = await serveHint(input, { llm: false, deps });
    opts.trace?.meta({ wording_failed: err instanceof Error ? err.name : "error" });
    return { ...fallback, call };
  }
}

// ── After the response (route `after()`) ─────────────────────────────────────────────────────────────────────────
export type ChargeDeps = { run: (statements: ReturnType<typeof bgChargeSql>) => Promise<unknown> };

const defaultChargeDeps: ChargeDeps = { run: (statements) => rawTransaction(prisma)(statements) };

/**
 * Charges the wording's model call as the member's background spend (their local day; the cost cap counts it) and the
 * org-wide UTC day (the breaker), in one transaction. Cost from OpenRouter's `usage.cost`, else COACH_MODEL_PRICES,
 * else UNKNOWN_MODEL_PRICE (CT/internal/openrouter.ts: a conservative $15/$75 per MTok) × tokens with a `coach.cost_unknown` warning (never blocks).
 */
export async function chargeHint(viewer: Pick<Viewer, "id" | "user">, call: HintCall, now: Date, deps: ChargeDeps = defaultChargeDeps): Promise<AnswerCost> {
  const prices = modelPrices();
  if (prices.error) reportPriceTableInvalid(prices.error);
  const cost = answerCost([call], prices.table);
  if (cost.source === "unknown") reportCostUnknown(cost.unknownModels, "hint");
  if (cost.microUsd <= 0) return cost;
  await deps.run(bgChargeSql({ userId: viewer.id, day: localDay(now, zoneOf(viewer.user.timeZone)), now, costMicroUsd: cost.microUsd }));
  coachBreaker.recordSpend(cost.microUsd, now);
  return cost;
}

/** `coach_hint_served` (+ the hint metrics, and the breaker report the first time this instance saw it tripped). */
export async function hintTelemetry(viewer: Pick<Viewer, "ref">, level: 1 | 2, served: HintServed, ms: number, breaker: BreakerState | null): Promise<void> {
  coachDistribution("coach.hint_ms", ms, { source: served.source, cached: String(served.cached) });
  coachCount("coach.hint", { level: String(level), source: served.source });
  await captureCoachServerEvent("coach_hint_served", { level, source: served.source, cached: served.cached }, viewer.ref);
  if (breaker?.firstTrip) {
    await reportBreakerTripped({ spentMicroUsd: breaker.spentMicroUsd, budgetMicroUsd: breaker.budgetMicroUsd, distinctId: viewer.ref });
  }
}
