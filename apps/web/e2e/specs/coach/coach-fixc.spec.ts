// FIX-C (2026-12-04 staging findings) on the production build with the mock provider. @p7
//
// 1. An illegal what-if typed in the question ("What if Kh2?" at 19, where Bg3 covers h2) is answered by code with the
//    reason, verified, and not counted (staging Q6: "I don't have the position", three runs in a row).
// 2. Explain on a Mistake Bank position streams the bank's stored verified text first (meta.model "stored", first
//    sentence in under a second, not counted) before any model call (staging M3; plan T2).
// 3. Round 7 D1 (staging runs 1, 4, 5): a bank mistake with NO stored text (most of them) streams the bank card's own
//    read-time text, stored, with the model DOWN (the `llm_down` fault: any model call would end in a fallback).
// Data: `coach-fresh` (G-01 vs tal_fan_77, analysed, template review text); one Mistake row of the member at ply 36 with
// the MistakeTextV1 the worker writes, removed afterwards.
import { ask, coachDevice, coachStateTags, expect, latestAnswer, openCoach, questionsUsed, settled, test, visibleTestId, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach FIX-C on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test("an illegal typed what-if: the reason from code, verified, not counted @p7 @local-only", { tag: coachStateTags("desktop-1440", "typing") }, async ({ page, coach, reviewDb, telemetry }) => {
    test.setTimeout(180_000);
    const user = await coach.lease("coach-fresh");
    const q0 = await questionsUsed(reviewDb, user.uid);
    await openCoach(page, `/review/${user.ref}/coach?ply=36`);
    const before = await page.getByTestId("coach-bubble").count();
    await ask(page, "What if Kh2?", telemetry);
    const bubble = await settled(page, before + 1);
    await expect(bubble).toHaveAttribute("data-status", "complete");
    await expect(bubble).toHaveAttribute("data-verified", "");
    await expect(bubble).toContainText("19.Kh2 is not legal: h2 is covered by your opponent's bishop on g3.");
    await expect(bubble).not.toContainText("don't have the position");
    expect(await questionsUsed(reviewDb, user.uid), "a code answer is not counted").toBe(q0);
  });

  test("Explain on a Mistake Bank position: the stored verified text first, no model call @p7 @local-only", { tag: coachStateTags("desktop-1440", "explain") }, async ({ page, coach, reviewDb }) => {
    test.setTimeout(180_000);
    const user = await coach.lease("coach-fresh");
    const game = await reviewDb.game.findUniqueOrThrow({ where: { referenceId: user.ref }, select: { id: true } });
    const texts = {
      v: 1,
      hint: "Look at the bishop on f5.",
      correct: "19.Rxf5 wins a whole piece.",
      wrong: "19.Qd2 missed Rxf5.",
      cost: "Nothing of Black's defends the bishop on f5.",
      model: "mock",
      verifiedAt: new Date().toISOString(),
    };
    const refId = `fixc-e2e-${user.ref}`;
    await reviewDb.$executeRawUnsafe(`DELETE FROM mistakes WHERE "referenceId" = $1`, refId);
    await reviewDb.$executeRawUnsafe(
      `INSERT INTO mistakes ("referenceId", "userId", "epdHash", color, fen, solution, "playedUci", judgement, source, "isPuzzle",
                             "primaryTheme", phase, "winBefore", "winAfterPlayed", "moveNumber", "lastGameId", "lastPly",
                             "lastPlayedAt", "lastOpponentName", texts, "textVerifiedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, 4243, 'w', 'r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19', 'f1f5', 'd1d2',
               'MISS'::"Judgement", 'OWN_ERROR'::"MistakeSource", true, 'hangingPiece', 'MIDDLEGAME'::"GamePhase", 74, 44, 19,
               $3, 36, now(), 'tal_fan_77', $4::jsonb, now(), now(), now())
       ON CONFLICT ("userId", "epdHash") DO UPDATE SET texts = EXCLUDED.texts, "textVerifiedAt" = now(), "lastGameId" = EXCLUDED."lastGameId", "lastPly" = 36`,
      refId,
      user.uid,
      game.id,
      JSON.stringify(texts),
    );
    try {
      const q0 = await questionsUsed(reviewDb, user.uid);
      await openCoach(page, `/review/${user.ref}/coach?ply=36&explain=1&from=bank`);
      await expect(visibleTestId(page, "coach-explain")).toBeVisible({ timeout: 30_000 });
      const before = await page.getByTestId("coach-bubble").count();
      const clickedAt = Date.now();
      await visibleTestId(page, "coach-explain").click();
      await expect(page.getByTestId("coach-bubble").nth(before).getByTestId("coach-sentence").first()).toBeVisible({ timeout: 10_000 });
      const firstMs = Date.now() - clickedAt;
      const bubble = await settled(page, before + 1);
      await expect(bubble).toContainText("19.Qd2 missed Rxf5.");
      await expect(bubble).toContainText("19.Rxf5 wins a whole piece.");
      expect(firstMs, "first sentence of the stored bank text").toBeLessThan(1_000);
      const row = await latestAnswer(reviewDb, user.uid);
      expect(row?.model).toBe("stored");
      expect(await questionsUsed(reviewDb, user.uid), "an explanation is not counted").toBe(q0);
    } finally {
      await reviewDb.$executeRawUnsafe(`DELETE FROM mistakes WHERE "referenceId" = $1`, refId);
    }
  });

  test("Explain on a bank mistake with no stored text: the card's own text, no model call (the model is down) @p7 @local-only", { tag: coachStateTags("desktop-1440", "explain") }, async ({ page, coach, reviewDb }) => {
    test.setTimeout(180_000);
    const user = await coach.lease("coach-fresh");
    const game = await reviewDb.game.findUniqueOrThrow({ where: { referenceId: user.ref }, select: { id: true } });
    const refId = `bankx-e2e-${user.ref}`;
    await reviewDb.$executeRawUnsafe(`DELETE FROM mistakes WHERE "referenceId" = $1`, refId);
    await reviewDb.$executeRawUnsafe(
      `INSERT INTO mistakes ("referenceId", "userId", "epdHash", color, fen, solution, "playedUci", judgement, source, "isPuzzle",
                             "primaryTheme", phase, "winBefore", "winAfterPlayed", "moveNumber", "cpBest", "lastGameId", "lastPly",
                             "lastPlayedAt", "lastOpponentName", texts, "textVerifiedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, 4245, 'w', 'r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19', 'f1f5', 'd1d2',
               'MISS'::"Judgement", 'OWN_ERROR'::"MistakeSource", true, 'hangingPiece', 'MIDDLEGAME'::"GamePhase", 74, 44, 19, 270,
               $3, 36, now(), 'tal_fan_77', NULL, NULL, now(), now())
       ON CONFLICT ("userId", "epdHash") DO UPDATE SET texts = NULL, "textVerifiedAt" = NULL, "lastGameId" = EXCLUDED."lastGameId", "lastPly" = 36`,
      refId,
      user.uid,
      game.id,
    );
    try {
      const q0 = await questionsUsed(reviewDb, user.uid);
      await withCoachFault(page, "llm_down");
      await openCoach(page, `/review/${user.ref}/coach?ply=36&explain=1&from=bank`);
      await expect(visibleTestId(page, "coach-explain")).toBeVisible({ timeout: 30_000 });
      const before = await page.getByTestId("coach-bubble").count();
      const clickedAt = Date.now();
      await visibleTestId(page, "coach-explain").click();
      await expect(page.getByTestId("coach-bubble").nth(before).getByTestId("coach-sentence").first()).toBeVisible({ timeout: 10_000 });
      const firstMs = Date.now() - clickedAt;
      const bubble = await settled(page, before + 1);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      await expect(bubble).toContainText("Rxf5 won a bishop here");
      await expect(bubble).not.toContainText("offline");
      expect(firstMs, "first sentence of the card's own text").toBeLessThan(1_500);
      const row = await latestAnswer(reviewDb, user.uid);
      expect(row?.model, "no model call").toBe("stored");
      expect(await questionsUsed(reviewDb, user.uid), "an explanation is not counted").toBe(q0);
    } finally {
      await reviewDb.$executeRawUnsafe(`DELETE FROM mistakes WHERE "referenceId" = $1`, refId);
    }
  });
});
