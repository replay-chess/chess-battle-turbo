// REVIEW_TEXT's pure parts on the claim catalogue (coach-catalogue; phase-07 plan §8.8 steps 4–7): the review's
// catalogues and facts message, the mock answer, each field rendered from the claims the model picked (unknown ids and
// connectives with chess words dropped; an empty or over-long field keeps P3's template), the ending always stated,
// the merge of a regenerate, the patch (READY only when every model field rendered; ask and plan are templates), the
// model step's one regenerate, the member's local day, the breaker rule, the answer schema, and the prompt version
// agreeing with the web's enqueue. Games: the design game G-01, the live-review fixture game and the staging
// fixtures. Postgres paths: review-text.int.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { BANK_29, B1_60, GAME_A_12, GAME_A_9, LEGEND_OPERA_10, RUN4_23, RUN4_9, RUN5_22 } from "@repo/chess-analysis/fixtures/coach/staging";
import type { CoachGameInput } from "@repo/chess-analysis/coach/facts";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { REVIEW_TEXT_PROMPT_VERSION } from "@repo/contracts/internal/jobs";
import { ReviewTextPatch } from "@repo/db/review-text";
import { responseSchema, type JsonResult } from "../llm";
import { REVIEW_PROMPT_VERSION, REVIEW_SYSTEM_V2, ReviewTextV2, regenerateMessage, type ReviewItem } from "../prompts/review-system-v2";
import {
  breakerTripped,
  coachInputOf,
  failuresOf,
  localDay,
  mergeRenders,
  mockAnswerOf,
  modelReview,
  patchOf,
  problemCode,
  renderReview,
  reviewCataloguesOf,
  reviewFactsOf,
  scopesOf,
  serverReview,
  templatePatch,
  withServer,
  templateText,
  toLoaded,
  verifiedMistakeTexts,
  withEndingClaim,
  type TemplateText,
  serverPlan,
  summaryKeys,
} from "./review-text";

const PLAN = { attack: "Attack.", defend: "Defend.", trade: "Trade.", improve: "Improve.", unsure: "Look first." };

/** A template for a game input with the given moments (the stored P3 text stands in for these unit tests). */
function templateFor(input: CoachGameInput, bestDecision: string | null = null): TemplateText {
  return {
    summary: [{ t: "A sharp game.", v: false }],
    coachLine: { t: "One move decided it.", v: false },
    bestDecision,
    moments: input.moments.map((m) => ({ ply: m.ply, ask: "What do you play?", why: [{ t: "Template why.", v: false }], plan: { ...PLAN } })),
  };
}

const c = (claim: string): ReviewItem => ({ claim, say: null });
const say = (s: string): ReviewItem => ({ claim: null, say: s });

/** Every v:true sentence of a patch passes the verifier on its field's scope (the backstop, by construction). */
function assertVerified(input: CoachGameInput, patch: ReviewTextPatch): void {
  const scopes = scopesOf(input);
  for (const s of [...(patch.summary ?? []), ...(patch.coachLine ? [patch.coachLine] : [])]) if (s.v) assert.ok(verifySentence(s.t, scopes.game).ok, s.t);
  for (const m of patch.moments ?? []) for (const s of m.why ?? []) if (s.v) assert.ok(verifySentence(s.t, scopes.moment(m.ply)).ok, s.t);
}

const G01_INPUT: CoachGameInput = { ...G01.game, moments: [{ ply: G01.askedPly }] };
const g01Template = templateFor(G01_INPUT);
const g01Cats = reviewCataloguesOf(G01_INPUT, g01Template);

const row = JSON.parse(readFileSync(new URL("../testing/live-review-game.json", import.meta.url), "utf8"));
const loaded = toLoaded(row);
const liveInput = coachInputOf(loaded, "w");
const liveTemplate = templateText(loaded, "w");
const liveCats = reviewCataloguesOf(liveInput, liveTemplate);

describe("REVIEW_TEXT catalogues and facts (coach catalogue)", () => {
  it("game claims g1…, each moment's own claims namespaced m<ply>.t…, unique ids, no meta claims", () => {
    for (const cats of [g01Cats, liveCats]) {
      assert.ok(cats.game.claims.length > 0);
      assert.ok(cats.game.claims.every((x) => /^g\d+$/.test(x.id)));
      assert.ok(cats.moments.size > 0);
      for (const [ply, cat] of cats.moments) {
        const ids = cat.claims.map((x) => x.id);
        assert.equal(new Set(ids).size, ids.length, "unique ids");
        assert.ok(cat.claims.filter((x) => x.group === "turn").every((x) => x.id.startsWith(`m${ply}.t`)));
        assert.ok(!cat.claims.some((x) => x.kind === "meta" || x.kind === "side_to_move"));
      }
    }
  });

  it("the facts message lists every claim as `id: text`, grouped by game and moment", () => {
    const facts = reviewFactsOf(liveInput, liveCats);
    assert.match(facts, /^<game_claims>\ng1: /);
    assert.match(facts, /<moment ply="24" move="13\.Nf1">/);
    for (const cat of [liveCats.game, ...liveCats.moments.values()]) for (const x of cat.claims) assert.ok(facts.includes(`${x.id}: ${x.text}`), x.id);
    assert.ok(!/tal_fan|knightowl/.test(facts), "no names (D15)");
  });

  it("the ending claim is found (the live fixture: you resigned)", () => {
    assert.equal(liveCats.ending?.text, "You resigned.");
  });

  it("a best decision gets its own b.t… claims only when the template has one and a move qualifies (Round 7: never a recapture or a miss)", () => {
    // 12.Bf4 was a miss: no best decision for it.
    const miss: CoachGameInput = { ...GAME_A_12, bestPly: 0, moments: [{ ply: 0 }] };
    assert.equal(reviewCataloguesOf(miss, templateFor(miss, "A template best decision.")).best, null);
    const input: CoachGameInput = { ...GAME_A_12, judgements: GAME_A_12.judgements.map((j, i) => (i === 2 ? 2 : j)), bestPly: 2, moments: [{ ply: 0 }] };
    const cats = reviewCataloguesOf(input, templateFor(input, "A template best decision."));
    assert.ok(cats.best && cats.best.claims.some((x) => x.id.startsWith("b.t")));
    assert.equal(reviewCataloguesOf(input, templateFor(input, null)).best, null);
    const render = renderReview(mockAnswerOf(cats, templateFor(input, "A template best decision.")), cats);
    assert.ok(render.bestDecision?.ok, render.bestDecision?.problems.join("; "));
  });
});

describe("REVIEW_TEXT rendering from claims", () => {
  it("the mock answer renders every field from claims: READY, v:true, every sentence verified, ask and plan are the templates", () => {
    for (const [input, template, cats] of [
      [G01_INPUT, g01Template, g01Cats],
      [liveInput, liveTemplate, liveCats],
    ] as const) {
      const render = renderReview(mockAnswerOf(cats, template), cats);
      withEndingClaim(render.summary, cats);
      assert.deepEqual(failuresOf(render, template), []);
      const plan = patchOf(render, template);
      assert.equal(plan.status, "READY");
      assert.equal(plan.source, "llm");
      assert.equal(plan.failedFields, 0);
      ReviewTextPatch.parse(plan.patch);
      assert.ok(plan.patch.summary!.every((s) => s.v));
      assert.ok(plan.patch.coachLine!.v && plan.patch.coachLine!.t.length <= 160);
      for (const [i, m] of plan.patch.moments!.entries()) {
        assert.equal(m.ask, template.moments[i]!.ask);
        assert.deepEqual(m.plan, template.moments[i]!.plan);
        assert.ok(m.why!.every((s) => s.v));
      }
      assertVerified(input, plan.patch);
    }
  });

  it("the staging games: the mock answer renders with no backstop drop and every stored sentence verifies", () => {
    for (const g of [GAME_A_9, GAME_A_12, BANK_29, RUN4_9, RUN4_23, B1_60]) {
      const template = templateFor(g);
      const cats = reviewCataloguesOf(g, template);
      const render = renderReview(mockAnswerOf(cats, template), cats);
      const problems = [render.summary, render.coachLine, ...render.moments.values()].flatMap((f) => f.problems);
      assert.ok(!problems.some((p) => p.startsWith("backstop")), problems.join("; "));
      assertVerified(g, patchOf(render, template).patch);
    }
  });

  it("an unknown id is dropped (the rest stays); a field of unknown ids only keeps its template → FALLBACK", () => {
    const ans = mockAnswerOf(liveCats, liveTemplate);
    const mixed = renderReview({ ...ans, summary: [c("g999"), ...ans.summary] }, liveCats);
    assert.ok(mixed.summary.ok);
    assert.match(mixed.summary.problems.join(), /unknown_claim: g999/);
    const bad = renderReview({ ...ans, summary: [c("g999"), c("m24.t999")] }, liveCats);
    assert.equal(bad.summary.ok, false);
    const failed = failuresOf(bad, liveTemplate);
    assert.deepEqual(failed.map((f) => f.field), ["summary"]);
    assert.deepEqual([...new Set(failed[0]!.problems.map(problemCode))].sort(), ["empty_field", "unknown_claim"]);
    const plan = patchOf(bad, liveTemplate);
    assert.equal(plan.status, "FALLBACK");
    assert.deepEqual(plan.patch.summary, liveTemplate.summary);
    assert.equal(plan.failedFields, 1);
    // a moment id in the summary is unknown there (the summary reads the game's claims only)
    const moment = [...liveCats.moments.values()][0]!.claims.find((x) => x.group === "turn")!;
    assert.match(renderReview({ ...ans, summary: [c(moment.id)] }, liveCats).summary.problems.join(), /unknown_claim/);
  });

  it("a connective with a chess word is dropped and never shown; plain connectives lead", () => {
    const ans = mockAnswerOf(liveCats, liveTemplate);
    const first = ans.summary[0]!.claim!;
    const r = renderReview({ ...ans, summary: [say("Your knight hangs, so"), c(first)] }, liveCats);
    assert.ok(r.summary.ok);
    assert.match(r.summary.problems.join(), /chess_in_say/);
    assert.ok(!r.summary.sentences.some((s) => /hangs/.test(s.text)));
    const led = renderReview({ ...ans, summary: [say("In short,"), c(first)] }, liveCats);
    assert.match(led.summary.sentences[0]!.text, /^In short, /);
  });

  it("a coach line stops at its one sentence; an empty field stores nothing unverified (Round 7: no template line)", () => {
    const ans = mockAnswerOf(liveCats, liveTemplate);
    const ids = liveCats.game.claims.map((x) => x.id);
    const r = renderReview({ ...ans, coachLine: [c(ids[0]!), c(ids[1]!)], moments: [{ ply: 24, why: [] }] }, liveCats);
    assert.ok(r.coachLine.ok);
    assert.equal(r.coachLine.sentences.length, 1, "the coach line stops at its one sentence");
    assert.match(r.coachLine.problems.join(), /limit/);
    assert.equal(r.moments.get(24)!.ok, false);
    const plan = patchOf(r, liveTemplate);
    assert.equal(plan.patch.coachLine!.v, true);
    assert.equal(plan.patch.moments![0]!.why, undefined);
    assert.equal(plan.status, "FALLBACK");
    // an empty coach line is left out (the job fills it from the server's claims before this: withServer)
    const empty = patchOf(renderReview({ ...ans, coachLine: [] }, liveCats), liveTemplate);
    assert.equal(empty.patch.coachLine, null);
  });

  it("moments the facts did not name are ignored; a missing moment keeps its template", () => {
    const ans = mockAnswerOf(liveCats, liveTemplate);
    const r = renderReview({ ...ans, moments: [{ ply: 3, why: ans.moments[0]!.why }] }, liveCats);
    assert.equal(r.moments.size, 0);
    assert.deepEqual(failuresOf(r, liveTemplate).map((f) => f.field), ["moments[ply 24].why"]);
  });

  it("the ending is always stated: appended to a summary without it, replacing the fourth sentence of a full one", () => {
    const ending = liveCats.ending!;
    // Four game claims that pass the game scope (the ones that do not are dropped by the backstop).
    const others = liveCats.game.claims.filter((x) => x.key !== ending.key && verifySentence(x.text, liveCats.game.verifyScope).ok).slice(0, 4);
    assert.equal(others.length, 4);
    const short = renderReview({ ...mockAnswerOf(liveCats, liveTemplate), summary: [c(others[0]!.id)] }, liveCats);
    withEndingClaim(short.summary, liveCats);
    assert.equal(short.summary.sentences.at(-1)!.text, "You resigned.");
    const full = renderReview({ ...mockAnswerOf(liveCats, liveTemplate), summary: others.map((x) => c(x.id)) }, liveCats);
    assert.equal(full.summary.sentences.length, 4);
    withEndingClaim(full.summary, liveCats);
    assert.equal(full.summary.sentences.length, 4);
    assert.equal(full.summary.sentences.at(-1)!.text, "You resigned.");
    // already there: nothing added
    const has = renderReview({ ...mockAnswerOf(liveCats, liveTemplate), summary: [c(ending.id)] }, liveCats);
    withEndingClaim(has.summary, liveCats);
    assert.equal(has.summary.sentences.length, 1);
  });

  it("a regenerate's fields replace only the ones that did not render", () => {
    const ans = mockAnswerOf(liveCats, liveTemplate);
    const first = renderReview({ ...ans, coachLine: [c("g999")] }, liveCats);
    const second = renderReview({ ...ans, summary: [c("g998")] }, liveCats);
    const merged = mergeRenders(first, second);
    assert.ok(merged.summary.ok && merged.coachLine.ok);
    assert.equal(merged.summary, first.summary);
    assert.equal(merged.coachLine, second.coachLine);
    assert.equal(patchOf(merged, liveTemplate).status, "READY");
  });
});

describe("REVIEW_TEXT model step (one regenerate, only for an unusable summary)", () => {
  const result = (value: ReviewTextV2 | null, outcome: JsonResult<ReviewTextV2>["outcome"] = "ok"): JsonResult<ReviewTextV2> => ({
    provider: "mock",
    outcome,
    value,
    raw: value ? JSON.stringify(value) : "",
    issues: [],
    model: "mock",
    requestedModel: "mock",
    usage: { promptTokens: 10, completionTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costUsd: null },
    cost: { microUsd: 1, source: "price" },
    capabilityFallbacks: [],
    attempts: 1,
    finishReason: "stop",
    nativeFinishReason: "stop",
    refusalCategory: outcome === "refusal" ? "content_filter" : null,
    generationId: null,
    latencyMs: 1,
  });
  const scopes = scopesOf(liveInput);
  const factsText = reviewFactsOf(liveInput, liveCats);
  const run = (answers: JsonResult<ReviewTextV2>[]) => {
    const seen: string[] = [];
    const out = modelReview({
      ask: async (messages) => {
        seen.push(messages.at(-1)!.content);
        return answers[Math.min(seen.length - 1, answers.length - 1)]!;
      },
      factsText,
      cats: liveCats,
      scopes,
      template: liveTemplate,
      ending: "You resigned.",
    });
    return { out, seen };
  };

  it("a good first answer: one call, READY", async () => {
    const { out, seen } = run([result(mockAnswerOf(liveCats, liveTemplate))]);
    const r = await out;
    assert.equal(seen.length, 1);
    assert.equal(r.plan.status, "READY");
    assert.equal(r.regenerated, false);
  });

  // Round 7 (job 4793 kept an unverified template line after unknown_claim / empty_field / too_many_sentences): a field
  // the model's answer does not render is composed by the server from its claims; nothing unverified is stored.
  const allVerified = (plan: { patch: ReviewTextPatch }) => {
    const p = plan.patch;
    assert.ok((p.summary ?? []).every((x) => x.v));
    assert.ok(p.coachLine === null || p.coachLine === undefined || p.coachLine.v);
    for (const m of p.moments ?? []) for (const w of m.why ?? []) assert.ok(w.v, w.t);
  };
  it("a bad coach line alone does not regenerate: the server's coach line, READY", async () => {
    const { out, seen } = run([result({ ...mockAnswerOf(liveCats, liveTemplate), coachLine: [c("g999")] })]);
    const r = await out;
    assert.equal(seen.length, 1);
    assert.equal(r.plan.status, "READY");
    assert.deepEqual(r.remaining, []);
    allVerified(r.plan);
  });

  it("the summary is the server's (its shape: the ending, the decisive move and what it allowed, the finest move, the counts last); a bad model summary needs no regenerate", async () => {
    const good = mockAnswerOf(liveCats, liveTemplate);
    const { out, seen } = run([result({ ...good, summary: [c("g999"), say("the queen is lost")] })]);
    const r = await out;
    assert.equal(seen.length, 1);
    assert.equal(r.regenerated, false);
    assert.equal(r.plan.status, "READY");
    const keys = r.render!.summary.sentences.flatMap((x) => x.keys);
    assert.match(keys[0]!, /^game\.(?:ending_eval|ending|result)$/);
    if (keys.includes("game.counts.you")) assert.equal(keys[keys.length - 1], "game.counts.you");
    allVerified(r.plan);
  });

  it("no JSON twice → one regenerate, then the server's text (FALLBACK, source template: the model wrote nothing; every line verified)", async () => {
    const { out, seen } = run([result(null, "invalid_json")]);
    const r = await out;
    assert.equal(seen.length, 2);
    assert.equal(r.plan.status, "FALLBACK");
    assert.equal(r.plan.source, "template");
    allVerified(r.plan);
  });

  it("a refusal → the server's text, no regenerate", async () => {
    const { out, seen } = run([result(null, "refusal")]);
    const r = await out;
    assert.equal(seen.length, 1);
    assert.equal(r.refused, "content_filter");
    assert.equal(r.plan.status, "FALLBACK");
    assert.equal(r.plan.source, "template");
    allVerified(r.plan);
  });

  it("the regenerate message", () => {
    const m = regenerateMessage([{ field: "summary", problems: ["unknown_claim: g99", "empty_field: no usable claim"] }]);
    assert.match(m, /- summary: unknown_claim: g99; empty_field/);
    assert.match(m, /Use only claim ids listed/);
  });
});

describe("REVIEW_TEXT server text (Round 7)", () => {
  const verifiedOn = (sentences: readonly { text: string }[], scope: Parameters<typeof verifySentence>[1]) => {
    for (const x of sentences) assert.ok(verifySentence(x.text, scope).ok, x.text);
  };
  it("a legend replay from move 10 (run 5's checkmate review, job 4793) gets every field from the server, verified", () => {
    const input: CoachGameInput = { ...LEGEND_OPERA_10, bestPly: 12 };
    const template = templateFor(input, "A template best decision.");
    const cats = reviewCataloguesOf(input, template);
    const r = withServer(null, serverReview(cats, template));
    assert.deepEqual(failuresOf(r, template), []);
    const plan = patchOf(r, template);
    assert.equal(plan.status, "READY");
    ReviewTextPatch.parse(plan.patch);
    verifiedOn(r.summary.sentences, cats.game.verifyScope);
    assert.match(r.summary.sentences[0]!.text, /checkmate/i);
    // The finest move: 16.Qb8+ (brilliant), not a recapture.
    assert.ok(r.summary.sentences.some((x) => x.text === "Your finest move of the game was 16.Qb8+, brilliant."), r.summary.sentences.map((x) => x.text).join(" | "));
    for (const [ply, f] of r.moments) {
      assert.ok(f.ok, `why@${ply}: ${f.problems.join("; ")}`);
      // The moment's label says the grade: the why never says it again.
      assert.ok(!f.sentences.some((x) => /\bwas (?:a |an )?(?:blunder|mistake|miss|inaccuracy|brilliant|great move|the best move)\b/.test(x.text)), f.sentences.map((x) => x.text).join(" | "));
    }
  });
  it("a resignation while winning says so first (run 5: \"You resigned\" while +9.8), and a forced recapture is never the best decision", () => {
    const input: CoachGameInput = { ...RUN5_22, judgements: RUN5_22.judgements.map((j, i) => (i === 2 ? 2 : j)), bestPly: 2, moments: [] };
    const template = templateFor(input, "Your 23.Nxe5 was a great move.");
    const cats = reviewCataloguesOf(input, template);
    // 23.Nxe5 recaptures on e5: never the best decision. Round 8 (run 6: no best decision at all): the BEST move that
    // gained most is picked instead, 24.Nf7+ (it punished 23…Bf4).
    assert.equal(cats.bestPly, 4);
    const r = withServer(null, serverReview(cats, template));
    assert.equal(r.summary.sentences[0]!.text, "You resigned after 24…Kg7, in a winning position (+9.8 for White).");
    assert.match(String(patchOf(r, template).patch.bestDecision), /24\.Nf7\+/);
  });
});

describe("REVIEW_TEXT round 8 (browser run 6 reviews)", () => {
  it("the summary's turning move is the member's largest win-chance drop, with what it allowed; the ending once; the count refers back", () => {
    const J = { BLUNDER: 12 } as const;
    const input: CoachGameInput = { ...RUN5_22, evals: [500, -200, -150, -150, 900, 980, 980], judgements: RUN5_22.judgements.map((j, i) => (i === 0 ? J.BLUNDER : j)), moments: [{ ply: 0 }] };
    const template = templateFor(input);
    const cats = reviewCataloguesOf(input, template);
    const r = withServer(null, serverReview(cats, template));
    withEndingClaim(r.summary, cats);
    const texts = r.summary.sentences.map((x) => x.text);
    assert.equal(texts[0], "You resigned after 24…Kg7, in a winning position (+9.8 for White).");
    assert.equal(texts[1], "The game turned on 22.d7.");
    assert.ok(texts.some((t) => /22…Nxe5 takes your queen on e5/.test(t)), texts.join(" | "));
    assert.equal(texts.filter((t) => /^You resigned/.test(t)).length, 1, "the ending once");
    assert.ok(!texts.some((t) => /including that one/.test(t)));
  });
});

describe("REVIEW_TEXT bank texts (P5's explainer, verified)", () => {
  it("each bank text is P5's own explainer text, kept only when every sentence passes the verifier at its ply", () => {
    const scopes = scopesOf(liveInput);
    const texts = verifiedMistakeTexts(loaded.mistakes, scopes);
    assert.equal(texts.length, 1);
    assert.equal(texts[0]!.ref, "live-mistake-24");
    assert.match(texts[0]!.correct, /^Nxe5 wins a pawn\./);
    for (const t of [texts[0]!.correct, texts[0]!.wrong!]) assert.ok(verifySentence(t, scopes.moment(24)).ok, t);
    // a bank text that does not pass is not stored
    const wrongPly = verifiedMistakeTexts([{ ...loaded.mistakes[0]!, ply: 2 }], scopes);
    assert.equal(wrongPly.length, 0);
  });
});

describe("REVIEW_TEXT schema, templates, version", () => {
  it("the answer schema: strict-friendly (every property required, nullable items), lenient on contents", () => {
    const ans = mockAnswerOf(liveCats, liveTemplate);
    assert.ok(ReviewTextV2.safeParse(ans).success);
    assert.ok(ReviewTextV2.safeParse({ ...ans, summary: [{ claim: "x".repeat(900), say: null }] }).success);
    assert.equal(ReviewTextV2.safeParse({ ...ans, bestDecision: undefined }).success, false);
    assert.equal(ReviewTextV2.safeParse({ ...ans, summary: ["a string"] }).success, false);
    assert.equal(responseSchema(ReviewTextV2).strict, true);
    assert.ok(REVIEW_SYSTEM_V2.includes("claim") && !/claude|anthropic/i.test(REVIEW_SYSTEM_V2));
  });

  it("templates-only patch: every text field is the template, source template", () => {
    const p = templatePatch(g01Template, "TEMPLATE");
    assert.equal(p.status, "TEMPLATE");
    assert.equal(p.source, "template");
    ReviewTextPatch.parse(p.patch);
    assert.ok(p.patch.summary!.every((s) => !s.v));
  });

  it("the member's local day and the breaker rule", () => {
    const at = Date.parse("2026-11-18T20:00:00Z");
    assert.equal(localDay(at, "Asia/Kolkata"), "2026-11-19");
    assert.equal(localDay(at, "America/Los_Angeles"), "2026-11-18");
    assert.equal(localDay(at, "Not/AZone"), "2026-11-18");
    assert.equal(breakerTripped(null, 5_000_000), false);
    assert.equal(breakerTripped({ spentMicroUsd: 5_000_000, budgetMicroUsd: null }, 5_000_000), true, "no row budget → the floor");
    assert.equal(breakerTripped({ spentMicroUsd: 4_000_000, budgetMicroUsd: 8_000_000 }, 5_000_000), false);
    assert.equal(breakerTripped({ spentMicroUsd: 8_000_000, budgetMicroUsd: 8_000_000 }, 5_000_000), true);
  });

  it("the prompt version is the contracts' REVIEW_TEXT_PROMPT_VERSION (8: round 11, the headline names the deciding moment and is rewritten with the text), which the web enqueue re-exports", () => {
    assert.equal(REVIEW_PROMPT_VERSION, REVIEW_TEXT_PROMPT_VERSION);
    assert.equal(REVIEW_PROMPT_VERSION, 8);
    const web = readFileSync(fileURLToPath(new URL("../../../web/lib/review/enqueue-review-text.ts", import.meta.url)), "utf8");
    assert.match(web, /import \{[^}]*\bREVIEW_TEXT_PROMPT_VERSION\b[^}]*\} from "@repo\/contracts\/internal\/jobs";/, "the web reads the contracts' constant");
    assert.match(web, /export \{ REVIEW_TEXT_PROMPT_VERSION \};/, "and re-exports it");
    assert.doesNotMatch(web, /const REVIEW_TEXT_PROMPT_VERSION\b/, "no second constant");
  });
});

describe("coach line from a key moment's claim (live review run 2: the model cited m<ply>.t…)", () => {
  it("renders on that moment's catalogue when the game claims do not hold the id", () => {
    const ply = G01.askedPly;
    const cat = g01Cats.moments.get(ply)!;
    const grade = cat.claims.find((x) => x.key === `move.${ply}.grade`)!;
    const answer: ReviewTextV2 = { summary: [], coachLine: [c(grade.id)], moments: [], bestDecision: null };
    const r = renderReview(answer, g01Cats);
    assert.equal(r.coachLine.ok, true);
    assert.equal(r.coachLine.sentences.length, 1);
    assert.equal(r.coachLine.sentences[0]!.text, grade.text);
  });
  it("an id that no catalogue holds still fails", () => {
    const answer: ReviewTextV2 = { summary: [], coachLine: [c(`m${G01.askedPly}.t999`)], moments: [], bestDecision: null };
    assert.equal(renderReview(answer, g01Cats).coachLine.ok, false);
  });
});

describe("round 9 item K: the summary's worst moment, no filler", () => {
  it("a server-composed job stores COMPOSED when every sentence is a verified claim (READY stays the model's)", () => {
    const plan = serverPlan(loaded, "w", liveTemplate, "COMPOSED");
    assert.ok(plan.status === "COMPOSED" || plan.status === "TEMPLATE");
    if (plan.status === "COMPOSED") for (const s2 of plan.patch.summary ?? []) assert.equal(s2.v, true);
    assert.equal(plan.source, "template");
  });
  it("the member's worst moment is in the summary when it is not the decisive move (run 8: headline vs summary)", () => {
    const input = coachInputOf(loaded, "w");
    const cats = reviewCataloguesOf(input, liveTemplate);
    const keys = summaryKeys(cats);
    const decisive = cats.game.claims.find((c) => /^game\.decisive\.\d+$/.test(c.key));
    const worst = cats.game.claims.find((c) => c.kind === "moment" && c.params.by === "you" && ["BLUNDER", "MISS", "MISTAKE"].includes(String(c.params.grade)));
    if (worst && (!decisive || decisive.params.ply !== worst.params.ply)) assert.ok(keys.some((k) => /^moment\.\d+$/.test(k)), keys.join(", "));
    // No filler: no lone "gives check" or "moves the king" sentence in the server's summary.
    const plan = serverPlan(loaded, "w", liveTemplate, "TEMPLATE");
    for (const s of plan.patch.summary ?? []) assert.doesNotMatch(s.t, /^\S+ gives check\.$|moves the (?:king|queen|rook|bishop|knight) to/, s.t);
  });
});

describe("coach round 11 (judge 9): the archive headline is rewritten with the text and names the summary's decisive move", () => {
  it("the template carries today's headline; the server's, the model's and the templates' patches write it", () => {
    const t = templateText(loaded, "w");
    assert.ok(t.headline, "rebuilt from the stored analysis");
    assert.equal(serverPlan(loaded, "w", t, "COMPOSED").patch.headline, t.headline);
    assert.equal(templatePatch(t, "TEMPLATE").patch.headline, t.headline);
    assert.equal(patchOf(withServer(null, serverReview(liveCats, t)), t).patch.headline, t.headline);
    // The move the summary's decisive claim names is the headline's (or the game had none).
    const decisive = liveCats.game.claims.find((x) => /^game\.decisive\.\d+$/.test(x.key));
    if (decisive && !decisive.params.turned) {
      const ply = Number(decisive.params.ply);
      assert.match(t.headline!, new RegExp(`· move ${Math.floor((liveInput.startPly + ply) / 2) + 1}$`), `${decisive.text} vs ${t.headline}`);
    }
  });
});
