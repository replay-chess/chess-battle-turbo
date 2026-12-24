/**
 * CO-3 POST /api/coach/messages on a real Postgres (phase-07 plan §7.2–§7.5, §11.1, §12.3): the SSE contract of a
 * verified answer, the pre-stream errors (auth matrix, validation, 404, 409, 413, 422), what-if through the real
 * worker's engine, the general thread, and the same answer through the real OpenRouter client against the local
 * OpenRouter fake.
 *
 * Data: members written by the coach world, each given the P3 review seed's games by the seed's own persona writer
 * (G-01 vs tal_fan_77 analysed through gradeAnalysis, the clean Opera game, an unanalysed game), read back by
 * lib/coach/context.server.ts; answers written by the pipeline itself; the engine is the analysis worker
 * (ENGINE=fake); the LLM is the mock provider or the OpenRouter client against the fake (an outside party).
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { FAKE_CHAT_MODEL, openrouterFakeAt } from "../../../e2e/mocks/openrouter-client";
import { createOpenRouterFake } from "../../../e2e/mocks/openrouter-server";
import { PROMPT_VERSION } from "@/lib/coach/prompts/system-v1";
import { askWorld, engineWorker, frameOf, framesOf, g01Ask, type Member } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-3 ask (Postgres, SSE)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  const fake = createOpenRouterFake();
  let fakeBase = "";
  let member: Member;
  let refs: Record<string, string>;

  before(async () => {
    await engine.start();
    await w.setup({ engine });
    // An ephemeral port: the int files run in parallel and two of them start a fake (a fixed port made the loser's
    // `before` hook hang forever under --test-timeout=0). A bind error fails the hook instead of hanging it.
    await new Promise<void>((resolve, reject) => {
      fake.server.once("error", reject);
      fake.server.listen(0, "127.0.0.1", () => {
        fake.server.off("error", reject);
        resolve();
      });
    });
    fakeBase = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
    member = await w.member("ask");
    refs = await w.games(member, ["GAME", "CLEAN", "UNANALYSED"]);
  });
  after(async () => {
    fake.server.closeAllConnections();
    fake.server.close();
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  it("a chip on G-01: SSE headers, valid ordered frames, verified sentences, the row and the charge", async () => {
    const body = g01Ask(refs.GAME!);
    const r = await w.ask(member, body);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.equal(r.res.headers.get("cache-control"), "no-cache, no-transform");
    assert.equal(r.res.headers.get("x-accel-buffering"), "no");
    assert.deepEqual(w.problems(r.frames), []);
    const meta = frameOf(r.frames, "meta")!.data;
    assert.equal(meta.model, "llm");
    assert.equal(meta.replay, false);
    const sentences = framesOf(r.frames, "sentence");
    assert.ok(sentences.length >= 2, r.text);
    assert.ok(sentences.every((s) => s.data.verified === true));
    assert.deepEqual(frameOf(r.frames, "done")!.data, { verified: true, counted: true, truncated: false, stopped: false });
    const row = await w.coachRow(meta.coachMessageRef);
    assert.equal(row.status, "COMPLETE");
    assert.equal(row.verified, true);
    assert.equal(row.model, "mock");
    assert.equal(row.promptVersion, PROMPT_VERSION, "the row carries today's PROMPT_VERSION");
    assert.ok((row.firstSentenceMs ?? -1) >= 0);
    assert.ok((row.costMicroUsd ?? 0) > 0);
    assert.deepEqual(
      (row.sentences as { items: { t: string }[] }).items.map((s) => s.t),
      sentences.map((s) => s.data.text),
    );
    const quota = frameOf(r.frames, "quota")!.data;
    assert.equal(quota.remainingToday, 29, "the quota frame is read after the charge");
    assert.match(r.res.headers.get("server-timing") ?? "", /prestream;dur=/);
    const user = await w.db.coachMessage.findUniqueOrThrow({ where: { referenceId: meta.userMessageRef } });
    assert.equal(user.role, "USER");
    assert.equal(user.clientId, body.clientId);
    assert.equal(user.text, body.question);
    assert.equal(row.questionId, user.id);
  });

  it("the AI permission (docs/native R16): an app's question waits for the answer; the website's does not", async () => {
    const m = await w.member("ai-permission");
    const own = await w.games(m, ["GAME"]);
    const app = { headers: { "x-rc-client": "ios/1.0.0 (1)" } };
    const refused = await w.ask(m, g01Ask(own.GAME!), app);
    assert.equal(refused.status, 403, refused.text);
    const error = ErrorEnvelope.parse(refused.json).error;
    assert.equal(error.code, "forbidden");
    assert.deepEqual(error.details, { reason: "ai_permission_required", version: 1 });
    assert.equal(await w.db.coachMessage.count({ where: { userId: m.id } }), 0, "nothing stored, nothing charged");
    assert.equal((await w.ask(m, g01Ask(own.GAME!))).status, 200, "the website asks as before");
    await w.db.userSettings.create({ data: { userId: m.id, prefs: { v: 1, ai: { permission: "allowed", version: 1, at: new Date().toISOString() } } } });
    assert.equal((await w.ask(m, g01Ask(own.GAME!), app)).status, 200);
    await w.db.userSettings.update({ where: { userId: m.id }, data: { prefs: { v: 1, ai: { permission: "declined", version: 1, at: null } } } });
    assert.equal((await w.ask(m, g01Ask(own.GAME!), app)).status, 403);
  });

  const code = (r: { json: unknown }) => ErrorEnvelope.parse(r.json).error;

  it("auth (§11.1): anonymous 401, non-member 402 trial_available, lapsed 402 expired, the flag off 404", async () => {
    const body = g01Ask(refs.GAME!);
    assert.equal((await w.ask(member, body, { signedOut: true })).status, 401);
    const nonMember = await w.ask(member, body, { viewer: w.viewerOf(member, { entitlement: { member: false, entitled: false, state: "none", trial: { used: false, eligible: true } } }) });
    assert.equal(nonMember.status, 402);
    assert.equal(code(nonMember).details?.reason, "trial_available");
    const lapsed = await w.ask(member, body, { viewer: w.lapsedViewerOf(member) });
    assert.equal(lapsed.status, 402);
    assert.equal(code(lapsed).details?.reason, "expired");
    const off = await w.ask(member, body, { flags: "" });
    assert.equal(off.status, 404);
    assert.equal(code(off).code, "not_found");
    assert.equal(await w.db.coachMessage.count({ where: { clientId: body.clientId } }), 0, "nothing written");
    // The flag gate runs before validation, the body cap and the burst verdict: an off route never reveals itself.
    const offBad = await w.ask(member, { ...body, admin: true, question: "x".repeat(501) }, { flags: "" });
    assert.equal(offBad.status, 404, `a malformed body with the flag off: ${offBad.text}`);
    const offBig = await w.ask(member, undefined, { flags: "", rawBody: JSON.stringify({ ...body, pad: "x".repeat(33_000) }) });
    assert.equal(offBig.status, 404, "an oversized body with the flag off");
  });

  it("validation: 400 bad body, question over 500 characters, whatif without whatIfUci, game scope without gameRef/ply; 413 oversized", async () => {
    const cases: [string, unknown][] = [
      ["no clientId", { scope: "game", gameRef: refs.GAME!, ply: 36, kind: "typed", question: "Why?" }],
      ["question too long", g01Ask(refs.GAME!, { kind: "typed", chipKey: undefined, question: "x".repeat(501) })],
      ["whatif without move", g01Ask(refs.GAME!, { kind: "whatif", chipKey: undefined, question: "What if?" })],
      ["game without gameRef", { ...g01Ask(refs.GAME!), gameRef: undefined }],
      ["unknown key", { ...g01Ask(refs.GAME!), admin: true }],
      ["ply out of range", g01Ask(refs.GAME!, { ply: 400 })],
    ];
    for (const [label, body] of cases) {
      const r = await w.ask(member, body);
      assert.equal(r.status, 400, `${label}: ${r.text}`);
      assert.equal(code(r).code, "validation_failed", label);
    }
    const big = await w.ask(member, undefined, { rawBody: JSON.stringify({ ...g01Ask(refs.GAME!), pad: "x".repeat(33_000) }) });
    assert.equal(big.status, 413);
    assert.equal(code(big).code, "payload_too_large");
  });

  it("422 illegal_moves: a what-if move that is not legal in the asked position", async () => {
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "whatif", chipKey: undefined, question: "What if Kh2?", whatIfUci: "g1h2" }));
    assert.equal(r.status, 422);
    assert.equal(code(r).code, "illegal_moves");
  });

  it("404 for an unknown game and for another member's game; 409 analysis_not_done while the analysis is not done", async () => {
    const stranger = await w.member("ask-stranger");
    assert.equal(code(await w.ask(member, g01Ask("cunknown00000000000000000"))).code, "not_found");
    const theirs = await w.ask(stranger, g01Ask(refs.GAME!));
    assert.equal(theirs.status, 404);
    assert.equal(code(theirs).code, "not_found");
    const admin = await w.ask(stranger, g01Ask(refs.GAME!), { viewer: w.viewerOf(stranger, { role: "admin" }) });
    assert.equal(admin.status, 404, "no admin peeking into private coaching");
    const notDone = await w.ask(member, g01Ask(refs.UNANALYSED!, { ply: 2 }));
    assert.equal(notDone.status, 409);
    assert.equal(code(notDone).code, "conflict");
    assert.equal(code(notDone).details?.reason, "analysis_not_done");
  });

  it("what-if through the real worker's engine: the engine status first, then a verified answer", async () => {
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "whatif", chipKey: undefined, question: "What if a3?", whatIfUci: "a2a3" }));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.equal(framesOf(r.frames, "status")[0]?.data.phase, "engine");
    assert.ok(framesOf(r.frames, "sentence").length >= 1);
  });

  it("the design what-if (What if Nd5? at 19) through the worker's engine: only verified sentences, the engine's reply in the facts", async (t) => {
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "whatif", chipKey: undefined, question: "What if Nd5?", whatIfUci: "c3d5" }));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.deepEqual(framesOf(r.frames, "status")[0]?.data, { phase: "engine", label: "Checking Nd5 with the engine" });
    const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
    const fallback = frameOf(r.frames, "fallback")?.data.reason ?? null;
    // With the fake engine the reply differs from the design's (Nxd5, −3.7), so the scripted answer fails its checks and
    // the engine line is shown; with real Stockfish the design answer is verified. Either way nothing unverified shows.
    assert.ok(shown.length > 0 || fallback === "unverified", r.text);
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    t.diagnostic(`what-if Nd5: ${row.status}, ${shown.length} sentences, fallback ${fallback ?? "none"}, failed rules [${row.failedRules.join(",")}]: ${shown.join(" | ")}`);
  });

  it("the clean game and the general thread answer too (verified, one thread each)", async () => {
    const clean = await w.ask(member, g01Ask(refs.CLEAN!, { kind: "typed", chipKey: undefined, ply: 10, question: "What was the plan?" }));
    assert.equal(clean.status, 200, clean.text);
    assert.deepEqual(w.problems(clean.frames), []);
    const general = await w.ask(member, { clientId: randomUUID(), scope: "general", kind: "typed", question: "What should I study?" });
    assert.equal(general.status, 200, general.text);
    assert.deepEqual(w.problems(general.frames), []);
    assert.notEqual(frameOf(general.frames, "meta")!.data.threadRef, frameOf(clean.frames, "meta")!.data.threadRef);
  });

  it("the same answer through the real OpenRouter client against the local fake (served model stored)", async () => {
    const ctl = openrouterFakeAt(fakeBase);
    await ctl.reset();
    // (Round 10: a typed question with the chip's own words is that chip's question, reused; this one is new.)
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "typed", chipKey: undefined, question: "Why exactly was 19.Qd2 a miss?" }), {
      env: { COACH_LLM_PROVIDER: "openrouter", OPENROUTER_BASE_URL: `${fakeBase}/api/v1`, OPENROUTER_API_KEY: "sk-or-local-fake", COACH_CHAT_MODEL: FAKE_CHAT_MODEL },
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.equal(frameOf(r.frames, "done")!.data.verified, true);
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    assert.equal(row.model, FAKE_CHAT_MODEL);
    assert.equal((await ctl.state()).requests.length, 1);
  });
});
