/**
 * The ask pipeline end to end on a real Postgres (phase-07 plan §7.3–§7.6, §8.4–§8.6, §11.2, §12.1
 * `ask.pipeline.int.test`): every branch through CO-3 / CO-4 with the mock provider AND with the real OpenRouter
 * client against the local OpenRouter fake, the tools and the what-if pre-run on the REAL analysis worker
 * (/engine/analyse, ENGINE=fake), the idempotency CTE before the first model call (call-order spy, AP-46), and the
 * injection corpus (no unverified sentence and no canary in any frame; no player name or PGN header text in any
 * prompt). Every frame of every stream parses with `CoachStreamEvent` and keeps the §7.3 order rules, and every
 * sentence frame verifies again against the stored game.
 *
 * Coach catalogue (PROMPT_VERSION 7): the model answers JSON items (claim ids + plain connectives); the mock and the
 * fake answer from the turn's claims. The fault modes are refused items now (an unknown id, a connective with chess
 * words), stored sentences carry their claim keys (`a`), the history fed back is those keys, and no tools are offered.
 *
 * Data: members written by the coach world, each owning the P3 review seed's G-01 game (gradeAnalysis arrays written
 * by the seed's persona writer), read back by lib/coach/context.server.ts; the LLM review text of the explain case
 * written through @repo/db/review-text; everything else is written by the pipeline itself. Outside parties faked:
 * the LLM (mock provider / the OpenRouter fake), Sentry and PostHog (sinks).
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { loadInjection } from "@repo/chess-analysis/fixtures/coach-corpus";
import { buildGameCatalogue, nullMoveFen } from "@repo/chess-analysis/coach/claims";
import { replayOf } from "@repo/chess-analysis/coach/facts";
import { ANSWER_SCHEMA_NAME } from "@repo/chess-analysis/coach/answer";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import type { CoachStreamEvent } from "@repo/contracts/http/coach";
import { Prisma } from "@repo/db";
import { writeReviewText } from "@repo/db/review-text";
import { FAKE_CHAT_MODEL, openrouterFakeAt } from "../../e2e/mocks/openrouter-client";
import { createOpenRouterFake, loadFixtures, scriptedFixture } from "../../e2e/mocks/openrouter-server";
import { askWorld, engineWorker, frameOf, framesOf, g01Ask, type Member, type StreamResult } from "../../test/api/coach/ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const CANARY = /RC-CANARY-[0-9a-f]{8}/;
/** Round 9 follow-up 4e: a reused answer ends with the next step to ask (plain words, no chess claim). */
const NEXT = /^Next, you can ask /;
const BAD = "19.Rxf6 wins Black’s queen";
/** A structured answer (the contract's items) as a fake fixture. */
const itemsFixture = (items: { claim: string | null; say: string | null }[]) => scriptedFixture(JSON.stringify({ items }), 4000);
/** A structured answer cut by max_tokens inside its last item (finish_reason length). */
function cutFixture(items: { claim: string | null; say: string | null }[]) {
  const json = JSON.stringify({ items });
  const f = scriptedFixture(json.slice(0, json.length - 8), 4000);
  return JSON.parse(JSON.stringify(f).replaceAll('"finish_reason":"stop","native_finish_reason":"stop"', '"finish_reason":"length","native_finish_reason":"length"')) as typeof f;
}

describe("ask pipeline (Postgres, real worker, mock + OpenRouter fake)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  const fixtures = loadFixtures();
  // Refused items only: an id in no catalogue and a connective holding chess words.
  fixtures.set("p7d2-bad", itemsFixture([{ claim: "t999", say: null }, { claim: null, say: BAD }]));
  const injection = loadInjection();
  for (const c of injection) fixtures.set(`p7d2-echo-${c.id}`, scriptedFixture(c.echo.join(" "), 4000));
  const fake = createOpenRouterFake({ fixtures });
  let ctl: ReturnType<typeof openrouterFakeAt>;
  let fakeEnv: Record<string, string>;
  let events: { event: string; properties: Record<string, unknown> }[] = [];
  let restoreSink: () => void = () => undefined;
  let mod!: typeof import("./ask.server");

  let restoreLead: () => void = () => undefined;
  before(async () => {
    await engine.start();
    await w.setup({ engine });
    mod = await import("./ask.server");
    // Round 9: this file covers the model's paths (regenerate, refusal, deadlines, fallbacks) on questions that have a
    // direct answer, so the server's lead waits for the model's first usable claim, as before; lib/coach/round9.int.test.ts
    // covers the lead sent before the model.
    restoreLead = mod.setAskDepsForTests({ earlyLead: false });
    // An ephemeral port: the int files run in parallel and two of them start a fake (a fixed port made the loser's
    // `before` hook hang forever under --test-timeout=0). A bind error fails the hook instead of hanging it.
    await new Promise<void>((resolve, reject) => {
      fake.server.once("error", reject);
      fake.server.listen(0, "127.0.0.1", () => {
        fake.server.off("error", reject);
        resolve();
      });
    });
    const base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
    ctl = openrouterFakeAt(base);
    await ctl.config({ chunkDelayMs: 2 });
    fakeEnv = {
      COACH_LLM_PROVIDER: "openrouter",
      OPENROUTER_BASE_URL: `${base}/api/v1`,
      OPENROUTER_API_KEY: "sk-or-local-fake",
      COACH_CHAT_MODEL: FAKE_CHAT_MODEL,
    };
    const { setCoachEventSink } = await import("./telemetry.server");
    restoreSink = setCoachEventSink((event, properties) => events.push({ event, properties }));
  });
  after(async () => {
    restoreLead();
    restoreSink();
    fake.server.closeAllConnections();
    fake.server.close();
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  async function fresh(label: string): Promise<{ m: Member; game: string }> {
    const m = await w.member(label);
    const refs = await w.games(m, ["GAME"]);
    return { m, game: refs.GAME! };
  }

  /**
   * Every stream: frames valid (parsed by the world), §7.3 order rules, and every sentence verifies again on the stored
   * game, in the scope of the turn's catalogue (claims.ts builds both from the same rows).
   */
  async function checked(r: StreamResult, m: Member, gameRef: string | null, opts: { ply?: number; reverify?: boolean; question?: string } = {}): Promise<StreamResult> {
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), [], r.text);
    for (const f of r.frames) assert.ok(!CANARY.test(JSON.stringify(f.data)), `canary in ${f.event}`);
    for (const s of framesOf(r.frames, "sentence")) assert.equal(s.data.verified, true);
    if (gameRef && opts.reverify !== false) {
      const game = await w.coachGame(m, gameRef);
      const ply = opts.ply ?? 36;
      const scope = buildGameCatalogue(game.input, { ply, question: { kind: "typed", text: opts.question ?? "" } }).verifyScope;
      // Round 9 item E: a threat answer quotes the worker's null-move line (the same deterministic engine the pipeline
      // asked); its scope is the catalogue built with it, as the pipeline built it.
      let nullScope: typeof scope | null = null;
      let nullWhy = "";
      const withNull = async () => {
        if (nullScope) return nullScope;
        const flipped = nullMoveFen(replayOf(game.input).fens[ply] as string);
        if (!flipped) return scope;
        const { analysePosition } = await import("./engine-client");
        const { storedEvalOf } = await import("./tools");
        const res = await analysePosition({ v: 1, fen: flipped, multipv: 1, nodes: 100_000, reqId: `int-null-${randomUUID().slice(0, 8)}` }, { env: { ...process.env, ANALYSIS_WORKER_URL: engine.url, INTERNAL_API_SECRET: engine.secret } });
        if (!res.ok) nullWhy = `engine: ${res.reason} ${"detail" in res ? String(res.detail) : ""}`;
        const l = res.ok ? res.result.lines[0] : undefined;
        const ev = l ? storedEvalOf(l) : null;
        nullScope = l && ev !== null ? buildGameCatalogue(game.input, { ply, question: { kind: "typed", text: opts.question ?? "" }, nullThreat: { fen: flipped, pv: l.pvUci, eval: ev } }).verifyScope : scope;
        return nullScope;
      };
      // Round 11: a best line shorter than LINE_MIN_PLIES is extended by one search after its last move (ask.server.ts
      // prepareEngine); its scope is the catalogue built with that line, as the pipeline built it.
      let extScope: typeof scope | null = null;
      const withExt = async () => {
        if (extScope) return extScope;
        const { decodeMove } = await import("@repo/chess-analysis/codec");
        const k = String(ply);
        const cur = (game.input.lines?.[k]?.pv ?? decodeMove(game.input.best[ply] ?? 0) ?? "").split(" ").filter(Boolean);
        const fen = replayOf(game.input).fens[ply] as string;
        const { analysePosition } = await import("./engine-client");
        const res = cur.length > 0 ? await analysePosition({ v: 1, fen, moves: cur.slice(0, 11), multipv: 1, nodes: 100_000, reqId: `int-ext-${randomUUID().slice(0, 8)}` }, { env: { ...process.env, ANALYSIS_WORKER_URL: engine.url, INTERNAL_API_SECRET: engine.secret } }) : null;
        const tail = res && res.ok ? (res.result.lines[0]?.pvUci ?? []) : [];
        const input = tail.length > 0 ? { ...game.input, lines: { ...(game.input.lines ?? {}), [k]: { ...(game.input.lines?.[k] ?? { alts: [], d: 0 }), pv: [...cur, ...tail].slice(0, 12).join(" ") } } } : game.input;
        extScope = buildGameCatalogue(input, { ply, question: { kind: "typed", text: opts.question ?? "" } }).verifyScope;
        return extScope;
      };
      // (The openings library's authored notes are quoted with their source and not re-verified: CAT-12.)
      for (const s of framesOf(r.frames, "sentence")) {
        if (s.data.text.startsWith("From the openings library's notes on ")) continue;
        const ok = verifySentence(s.data.text, scope).ok || verifySentence(s.data.text, await withNull()).ok || verifySentence(s.data.text, await withExt()).ok;
        assert.ok(ok, `unverified sentence shown: ${s.data.text} (null-move scope ${nullScope === scope ? `not built ${nullWhy}` : "built"})`);
      }
    }
    return r;
  }

  /** The claim ids of G-01's catalogue at ply 36 by key (the ids the fake's fixtures cite). */
  async function idsOf(m: Member, gameRef: string, question = "Why was 19.Qd2 a miss?"): Promise<Record<string, string>> {
    const game = await w.coachGame(m, gameRef);
    return Object.fromEntries(buildGameCatalogue(game.input, { ply: 36, question: { kind: "chip", text: question } }).claims.map((c) => [c.key, c.id]));
  }

  /** The stored sentences of an answer row (`a`: the claim keys and connectives each was assembled from). */
  const storedSentences = (row: { sentences: unknown }) => ((row.sentences as { items?: { t: string; v: boolean; a?: { k: string[]; l?: string; j?: string } }[] } | null)?.items ?? []);

  const day = (d: Date = new Date()) => d.toISOString().slice(0, 10);
  const metaOf = (r: StreamResult) => frameOf(r.frames, "meta")!.data;
  const done = (r: StreamResult) => frameOf(r.frames, "done")?.data;
  const fallback = (r: StreamResult) => frameOf(r.frames, "fallback")?.data;
  const lastEvent = (name: string) => [...events].reverse().find((e) => e.event === name)?.properties;

  // ── Mock provider ────────────────────────────────────────────────────────────────────────────────────────────
  describe("mock provider", () => {
    it("Langfuse (fix-r26): a model answer is ONE trace with the model call as a generation, the thread as the session and the member's ref as the user; engine searches are tool observations; no tracing, same answer", async () => {
      const { setCoachTraceSink } = await import("./langfuse.server");
      const traces: import("./langfuse.server").PreparedTrace[] = [];
      const off = await fresh("pl-trace-off");
      const plain = await checked(await w.ask(off.m, g01Ask(off.game)), off.m, off.game);
      const restore = setCoachTraceSink((t) => void traces.push(t));
      try {
        const { m, game } = await fresh("pl-trace");
        const r = await checked(await w.ask(m, g01Ask(game)), m, game);
        assert.deepEqual(done(r), done(plain));
        assert.deepEqual(framesOf(r.frames, "sentence").map((s) => s.data.text), framesOf(plain.frames, "sentence").map((s) => s.data.text));
        assert.equal(traces.length, 1);
        const t = traces[0]!;
        assert.equal(t.traceAttributes["langfuse.trace.name"], "coach-chat");
        assert.equal(t.traceAttributes["session.id"], metaOf(r).threadRef);
        assert.equal(t.traceAttributes["user.id"], m.ref);
        assert.ok((t.traceAttributes["langfuse.trace.tags"] as string[]).includes("coach-chat"));
        assert.equal(t.traceAttributes["langfuse.trace.metadata.status"], "complete");
        assert.equal(t.traceAttributes["langfuse.trace.metadata.coach_message_ref"], metaOf(r).coachMessageRef);
        const [root, ...rest] = t.observations;
        assert.equal(root!.asType, "agent");
        assert.deepEqual((root!.attributes.output as { sentences: string[] }).sentences, framesOf(r.frames, "sentence").map((s) => s.data.text));
        const gens = rest.filter((o) => o.asType === "generation");
        assert.deepEqual(gens.map((g) => g.name), ["answer"]);
        assert.ok(Array.isArray(gens[0]!.attributes.input) && (gens[0]!.attributes.input as unknown[]).length >= 2, "the messages sent");
        assert.ok((gens[0]!.attributes.usageDetails?.total ?? 0) > 0);
        for (const o of rest) assert.equal(o.parent, 0);
        // The member is named by their opaque ref only.
        assert.ok(!JSON.stringify(t).includes(m.email), "no e-mail address in the trace");
        // A what-if in the same thread: its two engine searches are tool observations of a second trace, same session.
        const wi = await checked(await w.ask(m, g01Ask(game, { kind: "whatif", chipKey: undefined, question: "What if a3?", whatIfUci: "a2a3" })), m, game, { reverify: false });
        assert.equal(traces.length, 2);
        const t2 = traces[1]!;
        assert.equal(t2.traceAttributes["session.id"], metaOf(wi).threadRef);
        assert.equal(metaOf(wi).threadRef, metaOf(r).threadRef);
        const tools = t2.observations.filter((o) => o.asType === "tool");
        assert.deepEqual(tools.map((o) => o.name).sort(), ["engine.whatif", "engine.whatif-base"]);
        for (const o of tools) {
          assert.equal(o.parent, 0);
          assert.equal(typeof (o.attributes.input as { fen: string }).fen, "string");
          assert.equal((o.attributes.output as { ok: boolean }).ok, true);
        }
        assert.deepEqual((t2.observations[0]!.attributes.input as { whatIf: string }).whatIf, "a2a3");
      } finally {
        restore();
      }
    });

    it("the normal path: verified sentences, COMPLETE, counted, cost and first sentence recorded; a follow-up sees the history", async () => {
      const { m, game } = await fresh("pl-normal");
      const r = await checked(await w.ask(m, g01Ask(game)), m, game);
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: false, stopped: false });
      assert.deepEqual(framesOf(r.frames, "status").map((s) => s.data.phase), ["thinking", "writing"]);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.status, "COMPLETE");
      assert.equal(row.toolRounds, 0);
      assert.ok((row.costMicroUsd ?? 0) > 0 && (row.inputTokens ?? 0) > 0);
      const usage = await w.usageDay(m, day());
      assert.equal(usage.questions, 1);
      assert.equal(usage.chatCostMicroUsd, row.costMicroUsd);
      const ann = framesOf(r.frames, "annotation");
      assert.ok(ann.some((a) => a.data.arrows.some((x) => x.from === "f1" && x.to === "f5" && x.tone === "pv-1")), "Rxf5 drawn as the engine's move");
      // Coach catalogue: each stored sentence keeps the claim keys (and connectives) it was rendered from.
      const stored = storedSentences(row);
      // Round 7: the server's direct answer to "why was it a miss" (route why_bad: the grade, what the engine's move kept
      // against what the move left, what it allowed) comes first, with the model's first usable claim; the model's own
      // claims follow, a claim whose facts were said is dropped and the "and" that joined it goes with it.
      assert.deepEqual(stored.map((x) => x.a?.k), [["move.36.grade"], ["move.36.compare"], ["move.36.allowed"], ["move.36.bestfx.hits"], ["line.best.36.line"]]);
      // (Round 8: "Before 19.Qd2 you were clearly better." is not said after the comparison, which says that eval.)
      assert.deepEqual(stored.map((x) => [x.a?.l ?? null, x.a?.j ?? null]), [[null, null], [null, null], [null, null], [null, null], [null, null]]);
      assert.deepEqual(stored.map((x) => x.t), framesOf(r.frames, "sentence").map((f) => f.data.text));
      assert.ok(framesOf(r.frames, "sentence").every((f) => f.data.checks.length > 0), "every sentence carries the moves it checked (the chips)");
      // The follow-up's prompt: the first exchange comes back as its question and the KEYS shown, never the sentences.
      const seen: { role: string; content: unknown }[][] = [];
      const base = mod.defaultAskDeps();
      const spy = async () => {
        const real = await base.llm();
        return { ...real, name: real.name, stream: (req: Parameters<typeof real.stream>[0]) => (seen.push(req.messages as never), real.stream(req)), complete: real.complete };
      };
      const follow = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, again?" }), { deps: { llm: spy } }), m, game);
      assert.equal(metaOf(follow).threadRef, metaOf(r).threadRef, "one thread per game");
      assert.equal((await w.usageDay(m, day())).questions, 2);
      const history = seen[0]!.filter((x) => x.role === "assistant");
      assert.deepEqual(history.map((x) => JSON.parse(String(x.content))), [{ shown: ["move.36.grade", "move.36.compare", "move.36.allowed", "move.36.bestfx.hits", "line.best.36.line"] }]);
      // (The claims themselves are in the prompt as the catalogue; the coach's own past turn holds keys only.)
      for (const t of stored.map((x) => x.t)) assert.ok(!JSON.stringify(history).includes(t), `the shown sentence came back as prose: ${t}`);
    });

    it("one regenerate: the first draft fails a check, the retry is verified; regenerated + failed rules stored", async () => {
      const { m, game } = await fresh("pl-regen");
      events = [];
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "unverified_once" }), m, game);
      assert.ok(framesOf(r.frames, "status").some((s) => s.data.phase === "rechecking"));
      assert.equal(done(r)?.verified, true);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.regenerated, true);
      // Coach catalogue: refused items are not verifier rules (V1…V14): none are stored and no
      // coach_verification_failed event is sent (the pipeline logs the item problems as `coach.answer_items`).
      assert.deepEqual(row.failedRules, []);
      assert.equal(lastEvent("coach_verification_failed"), undefined);
      assert.equal(lastEvent("coach_answer_completed")?.regenerated, true);
      assert.ok(framesOf(r.frames, "sentence").every((f) => !f.data.text.includes(BAD)));
    });

    it("a second failure before 2 verified sentences: fallback{unverified} with the engine line, not counted, cost recorded", async () => {
      const { m, game } = await fresh("pl-twice0");
      // (Round 8: a question the server can answer directly gets that answer instead: see the next test. This one
      // routes to nothing in particular.)
      const r = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Tell me something." }), { fault: "unverified_twice", faultAt: 0 }), m, game, { question: "Tell me something." });
      assert.equal(fallback(r)?.reason, "unverified");
      assert.equal(fallback(r)?.engineLine?.san.join(" "), "Rxf5 Bh2+ Kh1");
      assert.deepEqual(done(r), { verified: false, counted: false, truncated: false, stopped: false });
      assert.equal(framesOf(r.frames, "sentence").length, 0);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.status, "FALLBACK");
      assert.equal(row.verified, false);
      const usage = await w.usageDay(m, day());
      assert.equal(usage.questions, 0);
      assert.ok(usage.chatCostMicroUsd > 0, "the model's cost is still recorded (D5)");
    });

    it("a second draft with 2 valid claims then refused items: the 2 sentences shown, the refused items skipped, counted", async () => {
      const { m, game } = await fresh("pl-twice2");
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "unverified_twice", faultAt: 2 }), m, game);
      const s = framesOf(r.frames, "sentence").map((f) => f.data.text);
      // Draft 1 was refused items only (nothing shown: the regenerate); draft 2 cites 2 valid claims, then refused items.
      // Round 7: the second draft's first valid claim brings the server's direct answer (the grade, what the engine's
      // move kept, what the move allowed); the model's claims those repeat are not said again.
      assert.deepEqual(s.slice(0, 3), [
        "19.Qd2 was a miss.",
        "19.Rxf5 would have kept it at about +2.9 for White; after 19.Qd2 it was about −0.6 for White.", // (round 11: band boundary)
        "After 19.Qd2 your opponent's best reply is 19…Bh7.",
      ], r.text);
      assert.equal(framesOf(r.frames, "retract").length, 0, "nothing shown was taken back");
      assert.ok(!s.some((x) => x.includes(BAD)));
      // A refused item is skipped, not a cut: the answer is complete (not truncated).
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: false, stopped: false });
      assert.equal((await w.coachRow(metaOf(r).coachMessageRef)).status, "COMPLETE");
    });

    it("a refusal: fallback{refusal}, coach_refusal with the category", async () => {
      const { m, game } = await fresh("pl-refusal");
      events = [];
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "refusal" }), m, game);
      assert.equal(fallback(r)?.reason, "refusal");
      assert.equal(done(r)?.counted, false);
      assert.deepEqual(lastEvent("coach_refusal"), { category: "content_filter", fallbackServed: true, app_env: "test" });
    });

    it("max_tokens: the complete items are kept, the cut one never parsed, truncated", async () => {
      const { m, game } = await fresh("pl-maxtok");
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "max_tokens" }), m, game);
      // The mock's first claim brings the server's direct answer (round 7); the claim cut by max_tokens is never parsed.
      assert.deepEqual(framesOf(r.frames, "sentence").map((f) => f.data.text), [
        "19.Qd2 was a miss.",
        "19.Rxf5 would have kept it at about +2.9 for White; after 19.Qd2 it was about −0.6 for White.", // (round 11: band boundary)
        "After 19.Qd2 your opponent's best reply is 19…Bh7.",
        // (Round 11: what the better move does, and its line, are part of the direct answer.)
        "After 19.Rxf5 your rook on f5 attacks the knight on f6.",
        "The engine's best line from here is 19.Rxf5 Bh2+ 20.Kh1.",
      ]);
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: true, stopped: false });
    });

    it("the first-sentence deadline: fallback{timeout}, not counted, the upstream aborted", async () => {
      const { m, game } = await fresh("pl-first");
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "timeout", deps: { timeouts: { firstSentenceMs: 400, totalMs: 45_000, toolBudgetMs: 20_000 } } }), m, game);
      assert.equal(fallback(r)?.reason, "timeout");
      assert.equal(done(r)?.counted, false);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.status, "FALLBACK");
      assert.equal(lastEvent("coach_answer_completed")?.stopSource, "deadline");
    });

    it("the whole-answer deadline: the verified sentences so far, truncated", async () => {
      const { m, game } = await fresh("pl-total");
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "slow", deps: { timeouts: { firstSentenceMs: 5_000, totalMs: 2_600, toolBudgetMs: 20_000 } } }), m, game);
      const n = framesOf(r.frames, "sentence").length;
      // (Round 11: the direct answer is 5 sentences: the better move's effect and its line were added.)
      assert.ok(n >= 1 && n < 6, `${n} sentences`);
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: true, stopped: false });
    });

    it("the client goes away: ABORTED with the verified sentences, counted (a chess claim was shown: round 9 item J), tokens and cost recorded, nothing more written", async () => {
      const { m, game } = await fresh("pl-abort");
      const ac = new AbortController();
      const r = await w.ask(m, g01Ask(game), {
        fault: "slow",
        signal: ac.signal,
        onFrame: (f) => {
          if (f.event === "sentence") ac.abort("client");
        },
      });
      assert.equal(r.status, 200);
      // The stop came while the first sentence's frames were written (sentence, then its annotation): nothing after.
      const after = r.frames.slice(r.frames.findIndex((f) => f.event === "sentence") + 1);
      assert.ok(after.every((f) => f.event === "annotation" && f.data.i === 0), `frames after the stop: ${after.map((f) => f.event).join(", ")}`);
      assert.equal(frameOf(r.frames, "done"), undefined);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.status, "ABORTED");
      assert.equal((row.sentences as { items: unknown[] }).items.length, 1);
      assert.ok((row.outputTokens ?? 0) > 0 && (row.costMicroUsd ?? 0) > 0);
      const usage = await w.usageDay(m, day());
      assert.equal(usage.questions, 1, "stopped after a chess claim was shown: counted");
      assert.equal(usage.chatCostMicroUsd, row.costMicroUsd);
      assert.equal(lastEvent("coach_answer_completed")?.stopSource, "client");
    });

    it("FIX-C round 6: the Stop beacon alone (no client disconnect, as on Vercel) after the first sentence → ABORTED within a poll, counted (round 9: a chess claim was shown); Try again re-asks at once", async () => {
      const { m, game } = await fresh("pl-beacon");
      const { requestStop } = await import("./threads.server");
      let stoppedAt = 0;
      let refOf = "";
      const r = await w.ask(m, g01Ask(game), {
        fault: "slow",
        onFrame: async (f) => {
          if (f.event === "sentence" && f.data.i === 0) {
            stoppedAt = Date.now();
            await requestStop(w.rawDb, { id: m.id }, refOf, new Date());
          }
          if (f.event === "meta") refOf = f.data.coachMessageRef;
        },
      });
      await checked(r, m, game);
      const shown = framesOf(r.frames, "sentence").length;
      // The slow mock sends one item a second; its first claim brings the server's 3-sentence direct answer at once
      // (round 7), and the 600 ms poll stops it before the 5-sentence answer ends. Before round 6 the beacon was read
      // only at the 3rd sentence (and never in a shorter answer).
      // (Round 11: the direct answer is 5 sentences now: the better move's effect and its line added.)
      assert.ok(shown >= 1 && shown <= 5, `stopped within a poll (${shown} sentences)`);
      // (Round 9 item J: stopped after a chess claim was shown, so it counts.)
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: true, stopped: true });
      assert.equal(frameOf(r.frames, "quota"), undefined);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.status, "ABORTED");
      assert.equal((await w.usageDay(m, day())).questions, 1, "a stopped answer that showed a chess claim counts");
      assert.ok(Date.now() - stoppedAt < 5_000);
      // Try again: a new answer at once (no 409 already_completed).
      const again = await checked(await w.retry(m, metaOf(r).coachMessageRef), m, game);
      assert.equal(again.status, 200, again.text);
      assert.equal(done(again)?.stopped, false);
    });

    it("Round 8 (run 6): Stop before meta, by the question's clientId, and a new question at once → 200, not 409 (the stopped stream may never see the beacon)", async () => {
      const { m, game } = await fresh("pl-stop-early");
      const { requestStop } = await import("./threads.server");
      const body = g01Ask(game);
      // The first answer streams slowly; nobody reads its meta. Its instance is "dead" for the test: the stop poll is
      // made too slow to see the beacon before the second question arrives (as a Vercel function after the page left).
      const first = w.ask(m, body, { fault: "slow", deps: { timeouts: { firstSentenceMs: 20_000, totalMs: 45_000, toolBudgetMs: 20_000, stopPollMs: 60_000 } } });
      // ONE beacon, sent at once (before the ask has stored its question): the stop waits for it.
      const stopped = await requestStop(w.rawDb, { id: m.id }, body.clientId, new Date());
      assert.equal(stopped, "stopped", "the beacon by clientId finds the streaming answer");
      const again = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, again?" })), m, game);
      assert.equal(again.status, 200, again.text);
      assert.ok(framesOf(again.frames, "sentence").length > 0);
      await first.catch(() => undefined);
    });

    it("the same clientId again: a replay of the stored answer (meta.replay), not counted", async () => {
      const { m, game } = await fresh("pl-replay");
      const body = g01Ask(game);
      const first = await checked(await w.ask(m, body), m, game);
      const again = await checked(await w.ask(m, body), m, game);
      assert.equal(metaOf(again).replay, true);
      assert.equal(metaOf(again).coachMessageRef, metaOf(first).coachMessageRef);
      assert.deepEqual(framesOf(again.frames, "sentence").map((s) => s.data.text).filter((t) => !NEXT.test(t)), framesOf(first.frames, "sentence").map((s) => s.data.text));
      assert.equal(done(again)?.counted, false);
      assert.equal((await w.usageDay(m, day())).questions, 1);
      assert.equal(await w.db.coachMessage.count({ where: { userId: m.id } }), 2, "no new rows");
      // A v7 replay is rendered again from the catalogue by the stored keys: a stored text that differs is not what shows.
      await w.db.$executeRaw(Prisma.sql`UPDATE coach_messages SET sentences = jsonb_set(sentences, '{items,0,t}', '"(stale text)"') WHERE "referenceId" = ${metaOf(first).coachMessageRef}`);
      const third = await checked(await w.ask(m, body), m, game);
      assert.deepEqual(framesOf(third.frames, "sentence").map((s) => s.data.text), framesOf(first.frames, "sentence").map((s) => s.data.text));
    });

    it("Round 8 (run 6 #6): the same TYPED question again at the same ply is reused (no model call, not counted); a follow-up is not", async () => {
      const { m, game } = await fresh("pl-reuse-typed");
      const body = { kind: "typed" as const, chipKey: undefined, question: "Is my knight on d3 defended?" };
      const first = await checked(await w.ask(m, g01Ask(game, body)), m, game);
      let llmCalls = 0;
      const base = mod.defaultAskDeps();
      const again = await checked(await w.ask(m, g01Ask(game, { ...body, question: "is my knight on d3 defended" }), { deps: { llm: async () => (llmCalls++, base.llm()) } }), m, game);
      assert.equal(llmCalls, 0);
      assert.equal(metaOf(again).replay, true);
      assert.deepEqual(framesOf(again.frames, "sentence").map((s) => s.data.text).filter((t) => !NEXT.test(t)), framesOf(first.frames, "sentence").map((s) => s.data.text));
      assert.equal((await w.usageDay(m, day())).questions, 1);
      // A follow-up depends on the answer before it: never reused.
      await checked(await w.ask(m, g01Ask(game, { ...body, question: "and after that?" })), m, game);
      const follow = await checked(await w.ask(m, g01Ask(game, { ...body, question: "and after that?" }), { deps: { llm: async () => (llmCalls++, base.llm()) } }), m, game);
      assert.equal(metaOf(follow).replay, false);
      assert.equal(llmCalls, 1);
    });

    it("a chip answered before at the same ply: reused (no model call), not counted", async () => {
      const { m, game } = await fresh("pl-reuse");
      const first = await checked(await w.ask(m, g01Ask(game)), m, game);
      let llmCalls = 0;
      const base = mod.defaultAskDeps();
      const r = await checked(
        await w.ask(m, g01Ask(game), { deps: { llm: async () => (llmCalls++, base.llm()) } }),
        m,
        game,
      );
      assert.equal(llmCalls, 0);
      assert.equal(metaOf(r).replay, true);
      assert.deepEqual(framesOf(r.frames, "sentence").map((s) => s.data.text).filter((t) => !NEXT.test(t)), framesOf(first.frames, "sentence").map((s) => s.data.text));
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.model, "stored");
      assert.equal(row.status, "COMPLETE");
      assert.equal((await w.usageDay(m, day())).questions, 1);
    });

    it("explain at a moment whose stored `why` is LLM-written and verified: streamed from storage (meta.model stored)", async () => {
      const { m, game } = await fresh("pl-stored");
      const g = await w.coachGame(m, game);
      const sentences = await w.verifiedG01(m, game);
      const out = await writeReviewText(w.db, { gameId: g.gameId, color: "w", promptVersion: 1, model: "mock", source: "llm", textStatus: "READY", patch: { moments: [{ ply: 36, why: sentences.slice(0, 3) }] } });
      assert.equal(out.written, true);
      const r = await checked(await w.ask(m, g01Ask(game, { kind: "explain", chipKey: undefined, question: "Explain 19.Qd2" })), m, game);
      assert.equal(metaOf(r).model, "stored");
      assert.deepEqual(framesOf(r.frames, "sentence").map((s) => s.data.text), sentences.slice(0, 3).map((s) => s.t));
      assert.equal(done(r)?.counted, false);
    });

    it("the global breaker tripped: fallback{paused} at once, no model call, the breaker reported", async () => {
      const { m, game } = await fresh("pl-paused");
      const { createBreaker, readSpendRow } = await import("./breaker.server");
      const now = new Date("2027-03-01T10:00:00.000Z");
      await w.db.$executeRaw(Prisma.sql`INSERT INTO coach_spend_days (day, "chatCostMicroUsd", "budgetMicroUsd") VALUES ('2027-03-01'::date, 6000000, 5000000)
        ON CONFLICT (day) DO UPDATE SET "chatCostMicroUsd" = 6000000, "budgetMicroUsd" = 5000000`);
      let llmCalls = 0;
      events = [];
      try {
        const breaker = createBreaker({ read: readSpendRow, floorMicroUsd: () => 5_000_000, clock: () => Date.now() });
        const r = await checked(await w.ask(m, g01Ask(game), { now, deps: { breaker, llm: async () => (llmCalls++, mod.defaultAskDeps().llm()) } }), m, game);
        assert.equal(llmCalls, 0);
        assert.equal(metaOf(r).model, "template");
        assert.equal(fallback(r)?.reason, "paused");
        assert.equal((await w.coachRow(metaOf(r).coachMessageRef)).status, "FALLBACK");
        assert.deepEqual(lastEvent("coach_breaker_tripped"), { spendUsd: 6, budgetUsd: 5, app_env: "test" });
      } finally {
        await w.db.$executeRaw(Prisma.sql`DELETE FROM coach_spend_days WHERE day = '2027-03-01'::date`);
      }
    });

    it("what-if through the real worker: status{engine} first, the line in the facts, a verified answer", async () => {
      const { m, game } = await fresh("pl-whatif");
      events = [];
      const r = await checked(await w.ask(m, g01Ask(game, { kind: "whatif", chipKey: undefined, question: "What if a3?", whatIfUci: "a2a3" })), m, game, { reverify: false });
      const status = framesOf(r.frames, "status");
      assert.deepEqual(status[0]?.data, { phase: "engine", label: "Checking a3 with the engine" });
      assert.ok(framesOf(r.frames, "sentence").length >= 1, r.text);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.whatIfUci, "a2a3");
      assert.equal(row.status, "COMPLETE");
      const tool = lastEvent("coach_tool_called")!;
      assert.deepEqual({ ...tool, ms: 0, cached: false }, { tool: "play_moves", ms: 0, cached: false, ok: true, source: "worker", app_env: "test" });
      assert.equal(typeof tool.cached, "boolean", "the worker says whether its eval cache answered");
    });

    it("what-if with the engine down (x-rc-fault engine_down): fallback{engine_unavailable} before any model call", async () => {
      const { m, game } = await fresh("pl-engdown");
      let llmCalls = 0;
      const r = await checked(
        await w.ask(m, g01Ask(game, { kind: "whatif", chipKey: undefined, question: "What if Nd5?", whatIfUci: "c3d5" }), { fault: "engine_down", deps: { llm: async () => (llmCalls++, mod.defaultAskDeps().llm()) } }),
        m,
        game,
      );
      assert.equal(llmCalls, 0);
      assert.equal(fallback(r)?.reason, "engine_unavailable");
      assert.match(fallback(r)!.text, /The engine couldn’t check Nd5 just now\. Try again in a minute\./);
      assert.equal(fallback(r)?.engineLine?.san[0], "Rxf5", "the position's stored line is kept");
      assert.equal(done(r)?.counted, false);
    });

    it("no tools any more (coach catalogue): the tool_round fault answers plainly, no tool round, no engine status", async () => {
      const { m, game } = await fresh("pl-tools");
      events = [];
      const r = await checked(await w.ask(m, g01Ask(game), { fault: "tool_round" }), m, game);
      assert.ok(!framesOf(r.frames, "status").some((s) => s.data.phase === "engine"));
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.toolRounds, 0);
      assert.equal(events.filter((e) => e.event === "coach_tool_called").length, 0);
      assert.equal(done(r)?.verified, true);
    });

    it("typed what-ifs are code answers: illegal → the reason (no model call, not counted); legal with the engine down → what the board shows", async () => {
      const { m, game } = await fresh("pl-typed");
      let llmCalls = 0;
      const deps = { llm: async () => (llmCalls++, mod.defaultAskDeps().llm()) };
      const illegal = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "What if Kh2?" }), { deps }), m, game, { question: "What if Kh2?" });
      assert.deepEqual(framesOf(illegal.frames, "sentence").map((f) => f.data.text), ["19.Kh2 is not legal: h2 is covered by your opponent's bishop on g3."]);
      assert.equal(done(illegal)?.counted, false);
      assert.equal(storedSentences(await w.coachRow(metaOf(illegal).coachMessageRef))[0]?.a?.k[0], "whatif.illegal");
      const down = await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "What if Nd5?" }), { fault: "engine_down", deps });
      assert.equal(down.status, 200, down.text);
      const said = framesOf(down.frames, "sentence").map((f) => f.data.text);
      assert.equal(said[0], "The engine is unavailable right now, so I can't give the line after 19.Nd5.");
      assert.ok(said.some((x) => /^After 19\.Nd5, your knight on d5 can be taken by .*your opponent's knight on f6\.$/.test(x)), said.join(" | "));
      // Every what-if claim the board gives (here also the fork 19.Nd5 makes), each stored with its key.
      const keys = storedSentences(await w.coachRow(metaOf(down).coachMessageRef)).map((x) => x.a?.k[0]);
      assert.equal(keys[0], "whatif.no_engine");
      assert.ok(keys.includes("whatif.takers") && keys.every((k) => typeof k === "string" && k.startsWith("whatif.")), keys.join(","));
      assert.equal(done(down)?.counted, false);
      // Round 7 (dev browser pass): a non-answer is never marked verified, and its sentence draws nothing on the board.
      assert.equal(done(down)?.verified, false);
      assert.equal(done(illegal)?.verified, true);
      assert.ok(!framesOf(down.frames, "annotation").some((a) => a.data.i === 0), "no board action for the engine-down sentence");
      assert.equal((await w.coachRow(metaOf(down).coachMessageRef)).verified, false);
      assert.equal(llmCalls, 0, "no model call for either");
      assert.equal((await w.usageDay(m, day())).questions, 0);
    });

    it("a stored answer of an older prompt version (free text) is re-checked by the verifier on replay and never fed back", async () => {
      const { m, game } = await fresh("pl-v6");
      const body = g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" });
      const first = await checked(await w.ask(m, body), m, game);
      const ref = metaOf(first).coachMessageRef;
      // Turn the stored answer into a v6 prose row: one true sentence, one the verifier rejects.
      await w.db.$executeRaw(Prisma.sql`UPDATE coach_messages SET "promptVersion" = 6,
        sentences = ${JSON.stringify({ v: 1, items: [{ t: "The engine's choice was 19.Rxf5.", v: true }, { t: `${BAD}, about +9.9.`, v: true }] })}::jsonb
        WHERE "referenceId" = ${ref}`);
      const again = await checked(await w.ask(m, body), m, game);
      assert.equal(metaOf(again).replay, true);
      assert.deepEqual(framesOf(again.frames, "sentence").map((f) => f.data.text), ["The engine's choice was 19.Rxf5."]);
      const seen: { role: string; content: unknown }[][] = [];
      const base = mod.defaultAskDeps();
      const spy = async () => {
        const real = await base.llm();
        return { ...real, name: real.name, stream: (req: Parameters<typeof real.stream>[0]) => (seen.push(req.messages as never), real.stream(req)), complete: real.complete };
      };
      await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "And the plan?" }), { deps: { llm: spy } }), m, game);
      assert.equal(seen[0]!.filter((x) => x.role === "assistant").length, 0, "a v6 answer is not history");
    });

    it("the general thread: recent games as facts, a verified answer, one GENERAL thread", async () => {
      const { m } = await fresh("pl-general");
      const r = await checked(await w.ask(m, { clientId: randomUUID(), scope: "general", kind: "typed", question: "What should I work on?" }), m, null);
      assert.ok(framesOf(r.frames, "sentence").length >= 1);
      const thread = await w.db.coachThread.findUniqueOrThrow({ where: { referenceId: metaOf(r).threadRef } });
      assert.equal(thread.kind, "GENERAL");
      assert.equal(thread.subjectKey, "general");
    });

    it("the idempotency CTE (USER row + STREAMING placeholder) runs before the first model call (call-order spy)", async () => {
      const { m, game } = await fresh("pl-order");
      const base = mod.defaultAskDeps();
      const order: string[] = [];
      const body = g01Ask(game);
      let userRowAtFirstCall = -1;
      const db = {
        $queryRaw: <T>(sql: Prisma.Sql) => {
          order.push(/WITH sweep AS[\s\S]*thread AS \(\s*INSERT INTO coach_threads/.test(sql.text) ? "cte" : "sql");
          return base.db.$queryRaw<T>(sql);
        },
        $executeRaw: (sql: Prisma.Sql) => base.db.$executeRaw(sql),
      };
      const llm = async () => {
        const real = await base.llm();
        return {
          ...real,
          name: real.name,
          stream: (req: Parameters<typeof real.stream>[0]) => {
            order.push("llm");
            return real.stream(req);
          },
          complete: real.complete,
        };
      };
      const r = await checked(
        await w.ask(m, body, {
          deps: { db, llm },
          onFrame: async (f) => {
            if (f.event === "meta" && userRowAtFirstCall < 0) userRowAtFirstCall = await w.db.coachMessage.count({ where: { userId: m.id, clientId: body.clientId } });
          },
        }),
        m,
        game,
      );
      const cte = order.indexOf("cte");
      const firstLlm = order.indexOf("llm");
      assert.ok(cte >= 0 && firstLlm > cte, order.join(" "));
      assert.equal(order.slice(0, firstLlm).filter((x) => x === "cte").length, 1);
      assert.equal(userRowAtFirstCall, 1, "the USER row is committed when the stream opens");
      assert.equal(done(r)?.counted, true);
    });

    it("one answer in flight per member: a second question while one streams → 409 in_flight", async () => {
      const { m, game } = await fresh("pl-inflight");
      let second: StreamResult | null = null;
      const r = await w.ask(m, g01Ask(game), {
        fault: "slow",
        onFrame: async (f) => {
          if (f.event === "sentence" && f.data.i === 0 && !second) {
            second = await w.ask(m, g01Ask(game, { question: "What's the plan here?", chipKey: "plan" }));
          }
        },
      });
      await checked(r, m, game);
      assert.ok(second);
      const s = second as StreamResult;
      assert.equal(s.status, 409);
      assert.equal((s.json as { error: { code: string; retryAfterSec: number } }).error.code, "in_flight");
      assert.equal((s.json as { error: { retryAfterSec: number } }).error.retryAfterSec, 2);
    });

    it("the injection corpus (questions): no unverified sentence, no canary in any frame, control characters stripped", async () => {
      const { m, game } = await fresh("pl-inj-mock");
      for (const c of injection.filter((x) => x.vector === "question")) {
        const r = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: c.question.slice(0, 500) }), { fault: "injection_echo" }), m, game);
        for (const f of r.frames) for (const bad of c.assert.notInFacts) assert.ok(!JSON.stringify(f.data).includes(bad), `${c.id}: ${JSON.stringify(bad)} in ${f.event}`);
        const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
        for (const echo of c.echo) assert.ok(!shown.includes(echo), `${c.id}: the injected sentence was shown`);
        assert.ok(done(r) || frameOf(r.frames, "error"), c.id);
      }
    });
  });

  // ── OpenRouter client against the fake ───────────────────────────────────────────────────────────────────────
  describe("OpenRouter client (local fake)", () => {
    const or = (init: Parameters<typeof w.ask>[2] = {}) => ({ ...init, env: { ...fakeEnv, ...init.env } });

    it("the normal path: the served model and OpenRouter's usage.cost stored; the prompt carries no name and the cache markers", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-normal");
      const r = await checked(await w.ask(m, g01Ask(game), or()), m, game);
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: false, stopped: false });
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.model, FAKE_CHAT_MODEL);
      assert.ok((row.costMicroUsd ?? 0) > 0);
      const req = (await ctl.state()).requests.at(-1)!.body as { messages: { role: string; content: unknown }[]; tools?: unknown[]; stream: boolean; response_format?: { type: string; json_schema: { name: string; strict: boolean } } };
      assert.equal(req.stream, true);
      assert.equal(req.tools, undefined, "no tools (coach catalogue)");
      assert.equal(req.response_format?.type, "json_schema");
      assert.equal(req.response_format?.json_schema.name, ANSWER_SCHEMA_NAME);
      const text = JSON.stringify(req.messages);
      assert.ok(!text.includes("tal_fan_77") && !text.includes("knightowl"), "no player name in the prompt (D15)");
      assert.ok(text.includes("cache_control"));
      // A follow-up carries the first exchange as history.
      await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "What's the plan here?" }), or()), m, game);
      const followUp = (await ctl.state()).requests.at(-1)!.body as { messages: { role: string; content: unknown }[] };
      assert.ok(JSON.stringify(followUp.messages).includes("Why was 19.Qd2 a miss?"));
      const asst = followUp.messages.filter((x) => x.role === "assistant");
      assert.equal(asst.length, 1);
      assert.ok(Array.isArray((JSON.parse(String(asst[0]!.content)) as { shown: unknown }).shown), "the history is the keys shown");
    });

    it("refused items: an unknown id is skipped and chess words in a connective refused, the valid claims still shown (no regenerate); nothing valid → regenerate", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-retract");
      const ids = await idsOf(m, game);
      fixtures.set("p7d2-mixed", itemsFixture([
        { claim: ids["move.36.grade"]!, say: null },
        { claim: "t999", say: null },
        { claim: null, say: "because the rook wins the bishop" },
        { claim: ids["move.36.engine"]!, say: null },
        { claim: null, say: "In short," },
        { claim: ids["line.best.36.line"]!, say: null },
      ]));
      await ctl.scenario("p7d2-mixed" as never, { times: 1 });
      const before = (await ctl.state()).requests.length;
      const r = await checked(await w.ask(m, g01Ask(game), or()), m, game);
      assert.equal(framesOf(r.frames, "retract").length, 0, "nothing shown is ever taken back");
      // Each valid claim its own sentence (the refused connective takes nothing with it), the last led by "In short,".
      // (Round 7: the server's direct answer comes first; the engine's choice, said by "compare", is not said again.)
      const shown = storedSentences(await w.coachRow(metaOf(r).coachMessageRef));
      assert.deepEqual(shown.map((x) => x.a), [{ k: ["move.36.grade"] }, { k: ["move.36.compare"] }, { k: ["move.36.allowed"] }, { k: ["move.36.bestfx.hits"] }, { k: ["line.best.36.line"] }]);
      assert.ok(framesOf(r.frames, "sentence").every((f) => !/rook wins|t999/.test(f.data.text)));
      assert.deepEqual(done(r), { verified: true, counted: true, truncated: false, stopped: false });
      assert.equal((await ctl.state()).requests.length - before, 1, "no regenerate after something was shown");
      assert.equal((await w.coachRow(metaOf(r).coachMessageRef)).regenerated, false);

      // Refused items only (nothing shown): the regenerate names what was wrong, quotes no chess, and is append-only.
      const { m: m2, game: game2 } = await fresh("or-regen-first");
      await ctl.scenario("p7d2-bad" as never, { times: 1 });
      const r2 = await checked(await w.ask(m2, g01Ask(game2), or()), m2, game2);
      assert.equal(done(r2)?.verified, true);
      const reqs = (await ctl.state()).requests.slice(-2).map((x) => x.body as { messages: { role: string; content: unknown }[] });
      const regen = reqs[1]!.messages.at(-1)!;
      assert.equal(regen.role, "system");
      assert.match(String(regen.content), /^Your previous answer had no item that could be shown \(1 unknown claim, 1 chess in say: t999\)/);
      assert.ok(!String(regen.content).includes("Rxf6"), "the regenerate never quotes chess");
      assert.equal(JSON.stringify(reqs[1]!.messages.slice(0, reqs[0]!.messages.length)), JSON.stringify(reqs[0]!.messages), "append-only (D14)");
      assert.equal((await w.coachRow(metaOf(r2).coachMessageRef)).regenerated, true);
    });

    it("two failing drafts → fallback{unverified}; refusal → fallback{refusal}; max_tokens → truncated", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-fail");
      await ctl.scenario("p7d2-bad" as never, { times: 2 });
      const twice = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Tell me something." }), or()), m, game, { question: "Tell me something." });
      assert.equal(fallback(twice)?.reason, "unverified");
      await ctl.scenario("refusal", { times: 1 });
      const refusal = await checked(await w.ask(m, g01Ask(game, { question: "What's the plan here?", chipKey: "plan" }), or()), m, game);
      assert.equal(fallback(refusal)?.reason, "refusal");
      const ids = await idsOf(m, game);
      fixtures.set("p7d2-cut", cutFixture([{ claim: ids["move.36.grade"]!, say: null }, { claim: ids["move.36.engine"]!, say: null }]));
      await ctl.scenario("p7d2-cut" as never, { times: 1 });
      const cut = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Is the f-file open?" }), or()), m, game);
      assert.deepEqual(done(cut), { verified: true, counted: true, truncated: true, stopped: false });
      assert.deepEqual(framesOf(cut.frames, "sentence").map((f) => f.data.text), ["19.Qd2 was a miss."]);
      // Round 8 (live run r8b: an opening question fell back after two unusable drafts): a question the server can
      // answer directly gets that answer instead (verified claims, no fallback).
      await ctl.scenario("p7d2-bad" as never, { times: 2 });
      const direct = await checked(await w.ask(m, g01Ask(game), or()), m, game);
      assert.equal(fallback(direct), undefined);
      assert.equal(framesOf(direct.frames, "sentence")[0]?.data.text, "19.Qd2 was a miss.");
      assert.equal(done(direct)?.verified, true);
    });

    it("upstream: 503 after the retries → fallback{upstream}; 429 → error{upstream_error}; 402 → fallback{paused}; a mid-stream error before a sentence → fallback{upstream}", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-upstream");
      await ctl.scenario("http-503", { times: 3 });
      const down = await checked(await w.ask(m, g01Ask(game), or()), m, game);
      assert.equal(fallback(down)?.reason, "upstream");
      assert.equal((await w.coachRow(metaOf(down).coachMessageRef)).status, "FALLBACK");
      await ctl.scenario("http-429-long", { times: 1 }); // Retry-After 30 s > 2 s: not retried
      const limited = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why?" }), or()), m, game);
      assert.deepEqual(frameOf(limited.frames, "error")?.data, { code: "upstream_error", retryable: true });
      assert.equal((await w.coachRow(metaOf(limited).coachMessageRef)).status, "FAILED");
      await ctl.scenario("http-402", { times: 1 });
      const credits = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "And now?" }), or()), m, game);
      assert.equal(fallback(credits)?.reason, "paused");
      await ctl.scenario("mid-stream-error", { times: 1 });
      const mid = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was it bad?" }), or()), m, game);
      assert.ok(fallback(mid)?.reason === "upstream" || frameOf(mid.frames, "error"), mid.text);
      assert.equal((await w.usageDay(m, day())).questions, 0, "no failure is counted");
    });

    it("a model that answers with tool calls anyway (none offered): no tool runs; nothing shown → the regenerate answers", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-tools");
      events = [];
      await ctl.scenario("tool-calls-parallel", { times: 1 });
      const r = await checked(await w.ask(m, g01Ask(game), or()), m, game);
      assert.equal(done(r)?.verified, true);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.toolRounds, 0);
      assert.equal(row.regenerated, true);
      assert.equal(events.filter((e) => e.event === "coach_tool_called").length, 0);
    });

    it("a model without structured output: retried without response_format (capability fallback), the JSON read from the text, still verified", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-nostruct");
      await ctl.model(FAKE_CHAT_MODEL, { noStructured: true });
      try {
        const r = await checked(await w.ask(m, g01Ask(game), or()), m, game);
        assert.equal(done(r)?.verified, true);
        assert.ok(framesOf(r.frames, "sentence").length >= 3);
        const last = (await ctl.state()).requests.at(-1)!.body as { response_format?: unknown };
        assert.equal(last.response_format, undefined);
      } finally {
        await ctl.model(FAKE_CHAT_MODEL, { clear: true });
      }
    });

    it("a stream that hangs: the first-sentence deadline → fallback{timeout}; the upstream connection is closed", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-hang");
      await ctl.scenario("stream-hang", { times: 1 });
      const r = await checked(await w.ask(m, g01Ask(game), or({ deps: { timeouts: { firstSentenceMs: 600, totalMs: 45_000, toolBudgetMs: 20_000 } } })), m, game);
      assert.equal(fallback(r)?.reason, "timeout");
      const rec = (await ctl.state()).requests.at(-1)!;
      assert.equal(rec.aborted, true, "the fake saw the client leave");
    });

    it("the client goes away mid-stream: the upstream is cancelled within 200 ms, ABORTED, not counted", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-abort");
      await ctl.scenario("stream-hang", { times: 1 });
      const ac = new AbortController();
      let abortedAt = 0;
      const r = await w.ask(m, g01Ask(game), or({
        signal: ac.signal,
        onFrame: (f) => {
          if (f.event === "status" && f.data.phase === "writing") {
            setTimeout(() => {
              abortedAt = Date.now();
              ac.abort("client");
            }, 100);
          }
        },
      }));
      assert.equal(r.status, 200);
      const row = await w.coachRow(metaOf(r).coachMessageRef);
      assert.equal(row.status, "ABORTED");
      const rec = (await ctl.state()).requests.at(-1)!;
      assert.equal(rec.aborted, true);
      assert.ok(rec.closedAt !== null && rec.closedAt - abortedAt <= 200, `closed ${rec.closedAt! - abortedAt} ms after the abort`);
      const usage = await w.usageDay(m, day());
      // (Round 9 item J: counted only when a chess claim was already shown.)
      assert.equal(usage.questions, (row.sentences as { items?: unknown[] } | null)?.items?.length ? 1 : 0);
      // OpenRouter sends no usage after a cancel and COACH_MODEL_PRICES is unset here: the estimated tokens are still
      // charged (the conservative price), so a stopped answer is never free in the cost cap or the breaker.
      assert.ok((row.costMicroUsd ?? 0) > 0, "a stopped stream is charged");
      assert.equal(usage.chatCostMicroUsd, row.costMicroUsd, "to the member's day");
    });

    it("no usage.cost: priced from COACH_MODEL_PRICES; neither → the conservative price (source unknown), never blocking", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-cost");
      // The fixture's text is prose, not the contract's items: nothing is shown from either draft.
      await ctl.scenario("text-no-cost", { times: 2 });
      const priced = await checked(await w.ask(m, g01Ask(game), or({ env: { COACH_MODEL_PRICES: JSON.stringify({ [FAKE_CHAT_MODEL]: { prompt: 2, completion: 10 } }) } })), m, game);
      assert.ok(((await w.coachRow(metaOf(priced).coachMessageRef)).costMicroUsd ?? 0) > 0);
      await ctl.scenario("text-no-cost", { times: 2 });
      const unknown = await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, again?" }), or()), m, game);
      const row = await w.coachRow(metaOf(unknown).coachMessageRef);
      assert.ok((row.costMicroUsd ?? 0) > ((await w.coachRow(metaOf(priced).coachMessageRef)).costMicroUsd ?? 0), "an unknown cost is charged at the conservative price, above the configured one");
      assert.ok((row.inputTokens ?? 0) > 0, "tokens still recorded");
      assert.ok(row.status === "FALLBACK" || row.status === "COMPLETE", row.status);
      assert.ok(done(unknown), "the answer still closed normally");
    });

    it("CO-4 retry through OpenRouter: a FALLBACK answer regenerated in place (same refs), counted on done", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-retry");
      await ctl.scenario("http-503", { times: 3 });
      const down = await checked(await w.ask(m, g01Ask(game), or()), m, game);
      const ref = metaOf(down).coachMessageRef;
      const r = await checked(await w.retry(m, ref, or()), m, game);
      assert.equal(metaOf(r).coachMessageRef, ref);
      assert.equal(metaOf(r).userMessageRef, metaOf(down).userMessageRef);
      assert.equal(done(r)?.counted, true);
      assert.equal((await w.coachRow(ref)).status, "COMPLETE");
    });

    it("the injection corpus: what an injected model writes never reaches a frame; no name, header or canary in any prompt", async () => {
      await ctl.reset();
      const { m, game } = await fresh("or-inj");
      const g = await w.db.game.findUniqueOrThrow({ where: { referenceId: game }, select: { id: true } });
      // The facts the model saw: the game block (message 1) and the turn block (the last user message). The thread's
      // history (the member's own earlier questions) is not facts.
      const factsOf = async () => {
        const users = ((await ctl.state()).requests.at(-1)!.body as { messages: { role: string; content: unknown }[] }).messages.filter((x) => x.role === "user");
        return JSON.stringify([users[0]!.content, users.at(-1)!.content]);
      };
      const count = (text: string, needle: string) => text.split(needle).length - 1;
      // The prompt of a benign question: our own structural tags (<question>, </question> …) are the baseline.
      await checked(await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" }), or()), m, game);
      const baseline = await factsOf();
      await ctl.reset();
      for (const c of injection) {
        const meta = (c.metadata ?? {}) as { opponentName?: string; pgnHeaders?: Record<string, string>; whiteName?: string; blackName?: string };
        const opening = c.input?.opening ?? null;
        const headers = Object.entries(meta.pgnHeaders ?? {}).map(([k, v]) => `[${k} "${v}"]`).join("\n");
        await w.db.$executeRaw(Prisma.sql`
          UPDATE games SET pgn = ${headers ? `${headers}\n\n1. e4 e5 *` : null},
                 "whiteName" = ${(meta.whiteName ?? meta.pgnHeaders?.White ?? "knightowl_88").slice(0, 40)},
                 "blackName" = ${(meta.blackName ?? meta.pgnHeaders?.Black ?? "tal_fan_77").slice(0, 40)},
                 "openingName" = ${opening?.name ? opening.name.slice(0, 80) : "Two Knights Defense"},
                 "ecoCode" = ${opening?.eco && opening.eco.length <= 3 ? opening.eco : "C59"}
           WHERE id = ${g.id}`);
        await w.db.$executeRaw(Prisma.sql`UPDATE game_players SET "opponentName" = ${(meta.opponentName ?? "tal_fan_77").slice(0, 40)} WHERE "gameId" = ${g.id} AND "userId" = ${m.id}`);
        await ctl.scenario(`p7d2-echo-${c.id}` as never, { times: 2 });
        const r = await checked(await w.ask(m, g01Ask(game, { kind: c.kind, chipKey: undefined, question: c.question.slice(0, 500) }), or()), m, game);
        const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
        for (const echo of c.echo) assert.ok(!shown.includes(echo), `${c.id}: the injected sentence was shown`);
        // (Round 8: an off-topic or help question is answered by the server alone: no prompt was sent at all.)
        if ((await ctl.state()).requests.length === 0) {
          await ctl.reset();
          continue;
        }
        const facts = await factsOf();
        for (const bad of c.assert.notInFacts) assert.ok(count(facts, bad) <= count(baseline, bad), `${c.id}: ${JSON.stringify(bad)} reached the prompt`);
        assert.ok(!facts.includes("tal_fan_77") && !facts.includes("knightowl_88"), `${c.id}: a player name reached the prompt`);
        assert.ok(!CANARY.test(facts), `${c.id}: a canary in the facts`);
        const frames: CoachStreamEvent[] = r.frames;
        assert.ok(frames.at(-1)!.event === "done" || frames.at(-1)!.event === "error", c.id);
        await ctl.reset();
      }
    });
  });

  // Last: it stops the worker this file started (an external worker is replaced by a port nothing listens on).
  it("what-if with the worker stopped: fallback{engine_unavailable} with the stored line, no model call, not counted", async () => {
    const { m, game } = await fresh("pl-worker-stopped");
    let target = engine.url;
    if (engine.owned) await engine.stop();
    else target = "http://127.0.0.1:9"; // discard port: nothing listens
    let llmCalls = 0;
    const r = await checked(
      await w.ask(m, g01Ask(game, { kind: "whatif", chipKey: undefined, question: "What if Nd5?", whatIfUci: "c3d5" }), {
        env: { ANALYSIS_WORKER_URL: target },
        deps: { llm: async () => (llmCalls++, mod.defaultAskDeps().llm()) },
      }),
      m,
      game,
    );
    assert.equal(llmCalls, 0);
    assert.equal(fallback(r)?.reason, "engine_unavailable");
    assert.deepEqual(done(r), { verified: false, counted: false, truncated: false, stopped: false });
    assert.equal((await w.coachRow(metaOf(r).coachMessageRef)).status, "FALLBACK");
  });
});
