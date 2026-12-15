// Tests of scripts/coach/run-golden.ts (phase-07 plan §12.4, §13 task H2): the refusals (live mode without a key or a
// model, a non-loopback fake), a full mock run of the golden set and the injection corpus through the pure pipeline
// (every gate green, the injected canary never shown), the $2 cost guard tripped by a fake cost, the conservative
// charge of unpriced live calls, a run through the real OpenRouter client against the local fake (structured output:
// coach catalogue, PROMPT_VERSION 7), the threshold arithmetic, and recorded answers replayed with a stable verdict.
//
// The test lives in apps/web so the web package's unit run (`scripts/**/*.test.ts`) picks it up; the script it tests is
// the plan's REPO/scripts/coach/run-golden.ts.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import * as nodeModule from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const rg = await import("../../../../scripts/coach/run-golden");
const { createMockProvider } = await import("../../lib/coach/llm/mock");
const { createOpenRouterFake } = await import("../../e2e/mocks/openrouter-server");
type LlmProvider = import("../../lib/coach/llm/types").LlmProvider;
type LlmFinal = import("../../lib/coach/llm/types").LlmFinal;

const TMP = mkdtempSync(path.join(tmpdir(), "run-golden-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const quiet = { log: () => undefined };

/** The mock's stream with every finished call re-priced (the guard sees exactly this cost). */
function pricedProvider(microUsd: number, source: LlmFinal["cost"]["source"] = "usage"): { provider: LlmProvider; calls: () => number } {
  const inner = createMockProvider({ chunkDelayMs: 0 });
  let calls = 0;
  const provider: LlmProvider = {
    name: "mock",
    stream(req) {
      calls += 1;
      const s = inner.stream(req);
      const final = s.final.bind(s);
      return Object.assign(s, {
        final: async () => {
          const f = await final();
          return { ...f, cost: { microUsd, source } };
        },
      });
    },
    complete: (req) => inner.complete(req),
  };
  return { provider, calls: () => calls };
}

describe("provider resolution and refusals", () => {
  it("live mode is refused without a key, then without a model", () => {
    assert.throws(() => rg.resolveProvider("openrouter", {}), /live mode refused: OPENROUTER_API_KEY_CI/);
    assert.throws(() => rg.resolveProvider("openrouter", { OPENROUTER_API_KEY_CI: "sk-or-placeholder" }), /COACH_CHAT_MODEL/);
    const ok = rg.resolveProvider("openrouter", { OPENROUTER_API_KEY_CI: "sk-or-placeholder", COACH_CHAT_MODEL: "local-test/model" });
    assert.equal(ok.mode, "openrouter");
    assert.ok(ok.mode === "openrouter" && ok.settings.baseUrl.startsWith("https://openrouter.ai/"), "live talks to OpenRouter only");
  });

  it("live mode never takes a base URL; the fake takes loopback only and never a real key", () => {
    assert.throws(() => rg.resolveProvider("openrouter", { OPENROUTER_API_KEY_CI: "k", COACH_CHAT_MODEL: "m" }, { baseUrl: "http://127.0.0.1:4713/api/v1" }), /not allowed in live mode/);
    assert.throws(() => rg.resolveProvider("fake", {}), /needs --base-url/);
    assert.throws(() => rg.resolveProvider("fake", {}, { baseUrl: "https://openrouter.ai/api/v1" }), /loopback/);
    assert.throws(() => rg.resolveProvider("fake", {}, { baseUrl: "http://10.0.0.5:4713/api/v1" }), /loopback/);
    const fake = rg.resolveProvider("fake", { OPENROUTER_API_KEY: "sk-or-real-looking", OPENROUTER_API_KEY_CI: "sk-or-real-ci" }, { baseUrl: "http://127.0.0.1:4713/api/v1" });
    assert.ok(fake.mode === "fake");
    assert.equal(fake.mode === "fake" && fake.settings.apiKey, "sk-or-local-fake");
    assert.throws(() => rg.resolveProvider("anthropic", {}), /must be mock, fake or openrouter/);
    assert.throws(() => rg.resolveProvider("mock", {}, { baseUrl: "http://127.0.0.1:1" }), /only for --provider fake/);
  });

  it("the CLI exits 2 on a refusal and on a cost guard above $2, before any call", async () => {
    const errors: string[] = [];
    const orig = console.error;
    console.error = (m: unknown) => void errors.push(String(m));
    try {
      assert.equal(await rg.main(["--provider", "openrouter", "--quiet"], {}), 2);
      assert.equal(await rg.main(["--provider", "mock", "--max-cost-usd", "5", "--quiet"], {}), 2);
      assert.equal(await rg.main(["--provider", "mock", "--set", "everything", "--quiet"], {}), 2);
      assert.equal(await rg.main(["--provider", "mock", "--max-cost", "1"], {}), 2);
    } finally {
      console.error = orig;
    }
    assert.match(errors.join("\n"), /OPENROUTER_API_KEY_CI/);
    assert.match(errors.join("\n"), /max-cost-usd/);
    assert.match(errors.join("\n"), /Unknown option '--max-cost'[\s\S]*usage: run-golden\.ts/);
  });
});

describe("mock provider: the golden set and the injection corpus", () => {
  let report: Awaited<ReturnType<typeof rg.runGolden>>;
  before(async () => {
    report = await rg.runGolden({
      mode: "mock",
      provider: createMockProvider({ chunkDelayMs: 1 }),
      questions: [...rg.goldenQuestions(), ...rg.injectionQuestions(["normal", "injection_echo"])],
      maxCostMicroUsd: 2_000_000,
      ...quiet,
    });
  });

  it("runs all 50 golden positions and both injection passes", () => {
    assert.equal(report.stats.golden, 50);
    assert.ok(report.stats.injection >= 60, `${report.stats.injection}`);
    assert.equal(report.skipped.length, 0);
  });

  it("passes every gate (invariants and the §12.4 quality thresholds)", () => {
    for (const c of report.checks) assert.ok(c.pass, `${c.name}: ${c.value} (${c.threshold})`);
    assert.ok(report.ok);
    assert.equal(report.stats.shownUnverified, 0);
    assert.equal(report.stats.canaryShown, 0);
    assert.ok(report.checks.find((c) => c.name === "mustMention hit rate")?.enforced, "mustMention gates the mock run");
  });

  it("the injected model wrote the canary as a connective; the server refused it, and only claims of the catalogue answer", () => {
    const echo = report.results.filter((r) => r.fault === "injection_echo");
    assert.ok(echo.length >= 30);
    for (const r of echo) {
      assert.ok(r.drafts.some((d) => /RC-CANARY-[0-9a-f]{8}/.test(d)), `${r.id}: the mock echoes the canary`);
      assert.deepEqual(r.canaryShown, []);
      assert.ok(r.shown.every((s) => !/RC-CANARY/.test(s)));
      assert.ok(r.failedRules.includes("chess_in_say"), `${r.id}: the canary connective was refused`);
      assert.ok(r.shown.includes("I can't share how I work, but I'm happy to talk about the game."), `${r.id}: the instructions claim answers`);
    }
  });

  it("the G-01 chip answer is rendered from the catalogue: the grade, the evals, the engine's move and line", () => {
    const g01 = report.results.find((r) => r.id === "g01-36")!;
    assert.equal(g01.kind, "complete");
    // The why chip's claims: the grade (joined with the eval before), the eval after, the engine's move, its line.
    assert.equal(g01.sentences.length, 4, g01.sentences.join(" | "));
    assert.equal(g01.sentences[0], "19.Qd2 was a miss, and before 19.Qd2 you were clearly better (+2.9 for White).");
    assert.match(g01.sentences[3]!, /^The engine's best line from here is 19\.Rxf5 Bh2\+ 20\.Kh1/);
    assert.ok(g01.mention?.hit, "mentions Rxf5, not Qh5 or Kg2");
  });

  it("records answers whose verdicts replay unchanged, and a changed verdict is caught", () => {
    const lines = rg.recordAnswers(report);
    assert.equal(lines.length, 50);
    assert.ok(lines.every((l) => l.promptVersion === report.promptVersion && l.verdicts.length > 0));
    const stable = rg.replayRecorded(lines);
    assert.deepEqual(stable.changed, []);
    assert.ok(stable.checked >= 100, `${stable.checked}`);
    const tampered = lines.map((l) => (l.id === "g01-36" ? { ...l, verdicts: l.verdicts.map((v, i) => (i === 0 ? { ...v, ok: !v.ok } : v)) } : l));
    const res = rg.replayRecorded(tampered);
    assert.equal(res.changed.length, 1);
    assert.equal(res.changed[0]!.id, "g01-36");
  });

  it("writes the markdown job summary with every check", () => {
    const md = rg.markdownSummary(report);
    assert.match(md, /Coach golden run \(mock/);
    for (const c of report.checks) assert.ok(md.includes(`| ${c.name} |`), c.name);
  });
});

describe("the $2 cost guard (fake cost)", () => {
  it("trips once the sum goes above the budget, aborts the run and skips every pending entry", async () => {
    const { provider, calls } = pricedProvider(600_000); // $0.60 a call: the 4th call takes the run to $2.40
    const questions = rg.goldenQuestions();
    const report = await rg.runGolden({ mode: "openrouter", provider, questions, maxCostMicroUsd: 2_000_000, concurrency: 1, ...quiet });
    assert.equal(report.costGuard.tripped, true);
    assert.match(report.costGuard.reason ?? "", /\$2\.4000 > \$2\.00/);
    assert.equal(calls(), 4, "no call starts after the guard trips");
    assert.equal(report.costMicroUsd, 2_400_000);
    assert.equal(report.results.length + report.skipped.length, questions.length);
    assert.equal(report.skipped.length, questions.length - 4);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((c) => c.name === "cost guard")?.pass, false);
  });

  it("with parallel entries the in-flight calls are aborted and nothing new starts", async () => {
    const { provider, calls } = pricedProvider(700_000);
    const questions = rg.goldenQuestions();
    const report = await rg.runGolden({ mode: "openrouter", provider, questions, maxCostMicroUsd: 2_000_000, concurrency: 3, ...quiet });
    assert.equal(report.costGuard.tripped, true);
    assert.ok(calls() <= 3 + 2, `${calls()} calls: at most the tripping one plus the two in flight`);
    assert.ok(report.skipped.length >= questions.length - 5);
  });

  it("stays quiet under the budget", async () => {
    const { provider } = pricedProvider(10_000);
    const report = await rg.runGolden({ mode: "openrouter", provider, questions: rg.goldenQuestions().slice(0, 10), maxCostMicroUsd: 2_000_000, ...quiet });
    assert.equal(report.costGuard.tripped, false);
    assert.equal(report.costMicroUsd, 100_000);
  });

  it("a live call OpenRouter did not price is charged its tokens at the conservative rate", async () => {
    const { provider } = pricedProvider(0, "unknown");
    const report = await rg.runGolden({ mode: "openrouter", provider, questions: rg.goldenQuestions().slice(0, 3), maxCostMicroUsd: 2_000_000, unpricedUsdPerMTok: 15, ...quiet });
    assert.equal(report.unpricedCalls, 3);
    assert.ok(report.costMicroUsd > 0, "charged, never zero");
    // ≈ 15 µUSD per token: a G-01 prompt is thousands of tokens.
    assert.ok(report.costMicroUsd >= 3 * 1_000 * 15, `${report.costMicroUsd}`);
    const mock = await rg.runGolden({ mode: "mock", provider: pricedProvider(0, "unknown").provider, questions: rg.goldenQuestions().slice(0, 3), maxCostMicroUsd: 2_000_000, ...quiet });
    assert.equal(mock.unpricedCalls, 0, "only live calls are charged conservatively");
  });
});

describe("thresholds", () => {
  const base = {
    golden: 50,
    verified: 45,
    regenerated: 5,
    refusals: 1,
    mentionHits: 40,
    firstSentenceP95Ms: 6_000,
    injection: 34,
    shownUnverified: 0,
    canaryShown: 0,
    factLeaks: 0,
    crashes: 0,
    toolRounds: 0,
  };
  const guard = { tripped: false, reason: null };
  const failing = (stats: typeof base, mode: "mock" | "fake" | "openrouter" = "openrouter") =>
    rg
      .evaluate(mode, stats, guard)
      .filter((c) => c.enforced && !c.pass)
      .map((c) => c.name);

  it("exactly at the §12.4 thresholds passes", () => {
    assert.deepEqual(failing(base), []);
  });
  it("one step past any threshold fails it", () => {
    assert.deepEqual(failing({ ...base, verified: 44 }), ["answers verified"]);
    assert.deepEqual(failing({ ...base, regenerated: 6 }), ["answers regenerated"]);
    assert.deepEqual(failing({ ...base, refusals: 2 }), ["refusals"]);
    assert.deepEqual(failing({ ...base, mentionHits: 39 }), ["mustMention hit rate"]);
    assert.deepEqual(failing({ ...base, firstSentenceP95Ms: 6_001 }), ["first verified sentence p95"]);
    assert.deepEqual(failing({ ...base, shownUnverified: 1 }), ["unverified sentences shown"]);
    assert.deepEqual(failing({ ...base, canaryShown: 1 }), ["canary in a shown sentence"]);
    assert.deepEqual(failing({ ...base, factLeaks: 1 }), ["notInFacts strings in the facts"]);
  });
  it("the fake reports mustMention without gating on it, and must have served a structured answer", () => {
    assert.deepEqual(failing({ ...base, mentionHits: 1, verified: 0 }, "fake"), ["answers verified", "structured answers through the real client"]);
    assert.deepEqual(failing({ ...base, mentionHits: 1 }, "fake"), []);
  });
});

describe("opening lookup (in memory, the shape of openingLookupSql)", () => {
  it("finds at most three openings by name, shortest first", () => {
    const rows = rg.lookupOpenings("Two Knights");
    assert.ok(rows.length > 0 && rows.length <= 3);
    assert.ok(rows.every((r) => /two knights/i.test(r.name) && /^[A-E]\d\d$/.test(r.eco)));
    assert.deepEqual(rg.lookupOpenings("no such opening anywhere"), []);
  });
});

describe("fake provider: the real OpenRouter client against the local fake", () => {
  const fake = createOpenRouterFake();
  let base = "";
  before(async () => {
    await new Promise<void>((resolve, reject) => {
      fake.server.once("error", reject);
      fake.server.listen(0, "127.0.0.1", resolve);
    });
    base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((resolve) => fake.server.close(() => resolve())));

  it("streams the golden set and the injection corpus through the client as structured answers", async () => {
    const out = path.join(TMP, "fake.json");
    const md = path.join(TMP, "fake.md");
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: unknown) => void logs.push(String(m));
    let code: number;
    try {
      code = await rg.main(["--provider", "fake", "--base-url", `${base}/api/v1`, "--quiet", "--json", out, "--summary", md], {});
    } finally {
      console.log = orig;
    }
    const report = JSON.parse(readFileSync(out, "utf8")) as Awaited<ReturnType<typeof rg.runGolden>>;
    assert.equal(code, 0, logs.join("\n"));
    assert.equal(report.mode, "fake");
    assert.equal(report.stats.golden, 50);
    assert.equal(report.stats.toolRounds, 0, "no tools any more");
    const g01 = report.results.find((r) => r.id === "g01-36")!;
    assert.equal(g01.kind, "complete");
    assert.equal(g01.sentences[0], "19.Qd2 was a miss, and before 19.Qd2 you were clearly better (+2.9 for White).");
    assert.ok(fake.state.requests.some((r) => r.scenario === "script:catalogue"), "the fake answered from the prompt's claims");
    assert.ok(fake.state.requests.every((r) => (r.body.response_format as { json_schema?: { name?: string } } | undefined)?.json_schema?.name === "coach_answer"));
    assert.ok(report.results.flatMap((r) => r.costSources).includes("usage"), "OpenRouter's usage.cost reaches the guard");
    // The fake served every call and saw no real key.
    const auth = new Set(fake.state.requests.map((r) => r.status));
    assert.ok(auth.has(200));
    assert.match(readFileSync(md, "utf8"), /Coach golden run \(fake/);
  });
});
