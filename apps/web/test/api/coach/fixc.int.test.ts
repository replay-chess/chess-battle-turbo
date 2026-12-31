/**
 * FIX-C (2026-12-04 staging findings) through the real CO-3 pipeline on Postgres: an illegal typed what-if is answered
 * by code (no model call, not counted); Explain on a Mistake Bank position streams the bank's verified text first, as
 * a stored answer (no model call); the same question re-sent after a Stop that showed nothing is asked again, not
 * replayed as "stopped"; a stored answer is replayed only as far as it passes today's verifier.
 *
 * Data: the coach world's member with the P3 review seed's G-01 (analysed through gradeAnalysis); one Mistake row of
 * the member at G-01's ply 36 with P5/P7's MistakeTextV1 written the way the worker writes it; answers written by the
 * pipeline itself. The engine is the analysis worker (ENGINE=fake); the LLM is the mock provider.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { askWorld, engineWorker, frameOf, framesOf, g01Ask, type Member } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("FIX-C: code answers, stored text first, re-ask after a stop (Postgres, SSE)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  let member: Member;
  let refs: Record<string, string>;

  before(async () => {
    await engine.start();
    await w.setup({ engine });
    member = await w.member("fixc");
    refs = await w.games(member, ["GAME"]);
  });
  after(async () => {
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  it("an illegal typed what-if: the reason from chess.js, one verified sentence, no model call, not counted", async () => {
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "typed", chipKey: undefined, question: "What if Kh2?" }));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
    assert.equal(shown.length, 1, r.text);
    assert.match(shown[0]!, /^19\.Kh2 is not legal: h2 is covered by your opponent's bishop on g3\.$/);
    assert.equal(frameOf(r.frames, "fallback"), undefined);
    assert.equal(frameOf(r.frames, "done")?.data.counted, false);
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    assert.equal(row.status, "COMPLETE");
    assert.equal(row.inputTokens ?? 0, 0, "no model call");
  });

  it("Explain on a Mistake Bank position: the bank's verified text first, as a stored answer, no model call", async () => {
    const game = await w.db.game.findUniqueOrThrow({ where: { referenceId: refs.GAME! }, select: { id: true } });
    await w.db.$executeRaw(Prisma.sql`
      INSERT INTO mistakes ("referenceId", "userId", "epdHash", color, fen, solution, "playedUci", judgement, source, "isPuzzle",
                            "primaryTheme", phase, "winBefore", "winAfterPlayed", "moveNumber", "lastGameId", "lastPly",
                            "lastPlayedAt", "lastOpponentName", texts, "textVerifiedAt", "createdAt", "updatedAt")
      VALUES (${`fixc-${member.ref}`}, ${member.id}, 4242, 'w', 'r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19',
              'f1f5', 'd1d2', 'MISS'::"Judgement", 'OWN_ERROR'::"MistakeSource", true, 'hangingPiece', 'MIDDLEGAME'::"GamePhase",
              74, 44, 19, ${game.id}, 36, now(), 'tal_fan_77',
              ${JSON.stringify({ v: 1, hint: "Look at the bishop on f5.", correct: "19.Rxf5 wins a whole piece.", wrong: "19.Qd2 missed Rxf5.", cost: "Nothing of Black's defends the bishop on f5.", model: "mock", verifiedAt: new Date().toISOString() })}::jsonb,
              now(), now(), now())`);
    const started = performance.now();
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "explain", chipKey: undefined, question: "Explain 19.Qd2" }));
    const ms = performance.now() - started;
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.equal(frameOf(r.frames, "meta")?.data.model, "stored");
    const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
    assert.deepEqual(shown, ["19.Qd2 missed Rxf5.", "19.Rxf5 wins a whole piece.", "Nothing of Black's defends the bishop on f5."]);
    assert.equal(frameOf(r.frames, "done")?.data.counted, false);
    assert.ok(ms < 3_000, `stored text in ${Math.round(ms)} ms`);
  });

  it("FIX-C round 6: a review moment whose why is still template text (unverified) → the bank's verified text, not the model", async () => {
    // Run 4: the bank card's "Analyse with the Coach" went to the model because the ply was a review moment and only the
    // review's verified why was looked at (here: none).
    const game = await w.db.game.findUniqueOrThrow({ where: { referenceId: refs.GAME! }, select: { id: true } });
    const reviews = await w.db.$queryRaw<{ color: string; content: { moments?: { ply: number; why?: { t: string; v: boolean }[] }[] } | null }[]>(
      Prisma.sql`SELECT color, content FROM player_reviews WHERE "gameId" = ${game.id}`,
    );
    for (const rv of reviews) {
      if (!rv.content?.moments) continue;
      const content = { ...rv.content, moments: rv.content.moments.map((m) => (m.ply === 36 ? { ...m, why: (m.why ?? [{ t: "Qd2 let Rxf5 pass.", v: false }]).map((x) => ({ ...x, v: false })) } : m)) };
      await w.db.$executeRaw(Prisma.sql`UPDATE player_reviews SET content = ${JSON.stringify(content)}::jsonb WHERE "gameId" = ${game.id} AND color = ${rv.color}`);
    }
    const r = await w.ask(member, g01Ask(refs.GAME!, { kind: "explain", chipKey: undefined, question: "Explain 19.Qd2 again" }));
    assert.equal(r.status, 200, r.text);
    assert.equal(frameOf(r.frames, "meta")?.data.model, "stored", "the bank's verified text, no model call");
    assert.deepEqual(
      framesOf(r.frames, "sentence").map((s) => s.data.text),
      ["19.Qd2 missed Rxf5.", "19.Rxf5 wins a whole piece.", "Nothing of Black's defends the bishop on f5."],
    );
  });

  it("FIX-C round 6: a chip reuses the verified answer to the same question typed earlier (run 4 Q20)", async () => {
    const m = await w.member("fixc-chipreuse");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const typed = await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "why was 19.Qd2 a miss" }));
    assert.equal(typed.status, 200, typed.text);
    assert.ok(framesOf(typed.frames, "sentence").length > 0);
    const chip = await w.ask(m, g01Ask(game));
    assert.equal(chip.status, 200, chip.text);
    assert.equal(frameOf(chip.frames, "meta")?.data.replay, true, "the typed answer, reused");
    // (Round 9 follow-up 4e: the reuse ends with a next-step sentence.)
    assert.deepEqual(framesOf(chip.frames, "sentence").map((s) => s.data.text).filter((t) => !/^Next, you can ask /.test(t)), framesOf(typed.frames, "sentence").map((s) => s.data.text));
    assert.equal(frameOf(chip.frames, "done")?.data.counted, false);
  });

  it("the same question re-sent after a Stop that showed nothing is asked again (not a replay of 'stopped')", async () => {
    const body = g01Ask(refs.GAME!, { kind: "typed", chipKey: undefined, question: "What's the plan here?" });
    const first = await w.ask(member, body);
    assert.equal(first.status, 200, first.text);
    const ref = frameOf(first.frames, "meta")!.data.coachMessageRef;
    // The stop before any text, as CO-9 / a closed stream leaves the row.
    await w.db.$executeRaw(Prisma.sql`UPDATE coach_messages SET status = 'ABORTED'::"CoachMessageStatus", sentences = NULL, verified = false WHERE "referenceId" = ${ref}`);
    const again = await w.ask(member, body);
    assert.equal(again.status, 200, again.text);
    assert.equal(frameOf(again.frames, "meta")?.data.replay, false, "asked again, not replayed");
    assert.equal(frameOf(again.frames, "meta")?.data.coachMessageRef, ref, "the same answer row (CO-4 semantics)");
    assert.ok(framesOf(again.frames, "sentence").length > 0 || frameOf(again.frames, "fallback") !== undefined);
    assert.equal(frameOf(again.frames, "done")?.data.stopped, false);
  });

  it("an answer stored under the old prompt version: never reused for a chip, and a resent POST replays only what passes today's verifier", async () => {
    const body = g01Ask(refs.GAME!);
    const first = await w.ask(member, body);
    assert.equal(first.status, 200, first.text);
    const ref = frameOf(first.frames, "meta")!.data.coachMessageRef;
    // A row stored under the old, laxer checks (version 1): a false sentence marked verified.
    const bad = { v: 1, items: [{ t: "Your best reply is 19.Rxf5, unpinning the knight on f6.", v: true }, { t: "19.Rxf5 wins a whole piece.", v: true }] };
    await w.db.$executeRaw(Prisma.sql`UPDATE coach_messages SET sentences = ${JSON.stringify(bad)}::jsonb, "promptVersion" = 1 WHERE "referenceId" = ${ref}`);
    // The same chip again (a new question): the old row is not reused.
    const chipAgain = await w.ask(member, g01Ask(refs.GAME!));
    assert.equal(frameOf(chipAgain.frames, "meta")?.data.replay, false, "a version-1 answer is never reused");
    assert.ok(!framesOf(chipAgain.frames, "sentence").some((s) => /unpinning/.test(s.data.text)));
    // The same POST again (the response was lost): replayed, but only the sentence that passes today's verifier.
    const resent = await w.ask(member, body);
    assert.equal(frameOf(resent.frames, "meta")?.data.replay, true);
    assert.deepEqual(framesOf(resent.frames, "sentence").map((s) => s.data.text), ["19.Rxf5 wins a whole piece."]);
  });
});
