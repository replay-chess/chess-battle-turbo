/**
 * Round 7 D1/D2 (staging runs 1, 4 and 5: "Analyse with the Coach" from the Mistake Bank called the model): an
 * explanation never needs the model, through the real CO-3 pipeline on Postgres.
 *   1. A bank mistake WITHOUT stored text (most mistakes: the worker writes `mistakes.texts` only when a model review
 *      verified it) → the bank card's own read-time text (P5's explainItem of the same row), as a stored answer.
 *   2. No bank row and no verified review text → the move's own catalogue claims, by code.
 *   Both: meta.model "stored", no model call (the LLM dependency is never asked for), not counted (no usage row), quick.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { buildGameCatalogue } from "@repo/chess-analysis/coach/claims";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { askWorld, engineWorker, frameOf, framesOf, g01Ask, type Member } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("Explain without the model (Postgres, SSE)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  const day = (d: Date = new Date()) => d.toISOString().slice(0, 10);
  let llmAsked = 0;
  // Any model call fails the test: the LLM dependency itself is never resolved on these paths.
  const deps = { llm: async () => { llmAsked += 1; throw new Error("the model must not be called for an explanation"); } };

  before(async () => {
    await engine.start();
    await w.setup({ engine });
  });
  after(async () => {
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  async function onlyUnverifiedReview(gameRef: string) {
    // Make sure no verified review why exists at ply 36 (the review path would answer first).
    const game = await w.db.game.findUniqueOrThrow({ where: { referenceId: gameRef }, select: { id: true } });
    const reviews = await w.db.$queryRaw<{ color: string; content: { moments?: { ply: number; why?: { t: string; v: boolean }[] }[] } | null }[]>(
      Prisma.sql`SELECT color, content FROM player_reviews WHERE "gameId" = ${game.id}`,
    );
    for (const rv of reviews) {
      if (!rv.content?.moments) continue;
      const content = { ...rv.content, moments: rv.content.moments.map((m) => ({ ...m, why: (m.why ?? []).map((x) => ({ ...x, v: false })) })) };
      await w.db.$executeRaw(Prisma.sql`UPDATE player_reviews SET content = ${JSON.stringify(content)}::jsonb WHERE "gameId" = ${game.id} AND color = ${rv.color}`);
    }
    return game.id;
  }

  it("a bank mistake with no stored text: the card's read-time text, stored, no model call, not counted", async () => {
    const m: Member = await w.member("bankx-readtime");
    const ref = (await w.games(m, ["GAME"])).GAME!;
    const gameId = await onlyUnverifiedReview(ref);
    await w.db.$executeRaw(Prisma.sql`
      INSERT INTO mistakes ("referenceId", "userId", "epdHash", color, fen, solution, "playedUci", judgement, source, "isPuzzle",
                            "primaryTheme", phase, "winBefore", "winAfterPlayed", "moveNumber", "cpBest", "lastGameId", "lastPly",
                            "lastPlayedAt", "lastOpponentName", texts, "textVerifiedAt", "createdAt", "updatedAt")
      VALUES (${`bankx-${m.ref}`}, ${m.id}, 4244, 'w', 'r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19',
              'f1f5', 'd1d2', 'MISS'::"Judgement", 'OWN_ERROR'::"MistakeSource", true, 'hangingPiece', 'MIDDLEGAME'::"GamePhase",
              74, 44, 19, 270, ${gameId}, 36, now(), 'tal_fan_77', NULL, NULL, now(), now())`);
    const started = performance.now();
    const r = await w.ask(m, g01Ask(ref, { kind: "explain", chipKey: undefined, question: "Explain 19.Qd2" }), { deps });
    const ms = performance.now() - started;
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.equal(llmAsked, 0, "no model call");
    assert.equal(frameOf(r.frames, "meta")?.data.model, "stored");
    const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
    // The card's own read-time text (P5): its context line, then why the best move works.
    assert.equal(shown[0], "Rxf5 won a bishop here, about +2.7 for you.", shown.join(" | "));
    // Round 8 (run 6 #15): "Rxf5 wins the bishop." repeats the first sentence's move: not said twice.
    assert.ok(!shown.includes("Rxf5 wins the bishop."), shown.join(" | "));
    assert.equal(frameOf(r.frames, "fallback"), undefined);
    assert.equal(frameOf(r.frames, "done")?.data.counted, false);
    assert.equal((await w.usageDay(m, day())).questions, 0, "an explanation is never counted");
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    assert.equal(row.model, "stored");
    assert.ok(ms < 3_000, `${Math.round(ms)} ms`);
    // Round 8 item 4: the bank's text is on screen fast (target < 300 ms from the request to the first sentence).
    assert.ok((row.firstSentenceMs ?? 9_999) < 300, `first sentence after ${row.firstSentenceMs} ms`);
  });

  it("no bank row, no verified review text: the move's own claims by code, stored, no model call, not counted", async () => {
    const m: Member = await w.member("bankx-claims");
    const ref = (await w.games(m, ["GAME"])).GAME!;
    await onlyUnverifiedReview(ref);
    const r = await w.ask(m, g01Ask(ref, { kind: "explain", chipKey: undefined, question: "Explain 19.Qd2" }), { deps });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.equal(llmAsked, 0, "no model call");
    assert.equal(frameOf(r.frames, "meta")?.data.model, "stored");
    const shown = framesOf(r.frames, "sentence").map((s) => s.data.text);
    assert.ok(shown.length >= 2, shown.join(" | "));
    assert.ok(/19\.Qd2 was a miss|Your 19\.Qd2 was a miss/.test(shown[0]!), shown[0]);
    // Every shown sentence is a verified catalogue rendering of that turn.
    const cat = buildGameCatalogue(G01.game, { ply: 36, question: { kind: "explain", text: "Explain 19.Qd2" } });
    for (const t of shown) assert.ok(verifySentence(t, cat.verifyScope).ok, t);
    assert.equal(frameOf(r.frames, "done")?.data.counted, false);
    assert.equal((await w.usageDay(m, day())).questions, 0);
  });

  it("a typed question about the same move still goes to the model (only `explain` is answered by code)", async () => {
    const m: Member = await w.member("bankx-typed");
    const ref = (await w.games(m, ["GAME"])).GAME!;
    let asked = 0;
    const r = await w.ask(m, g01Ask(ref, { kind: "typed", chipKey: undefined, question: "why was 19.Qd2 a miss" }), {
      deps: { llm: async () => { asked += 1; return (await import("../../../lib/coach/ask.server")).defaultAskDeps().llm(); } },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(asked, 1);
  });
});
