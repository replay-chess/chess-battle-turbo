// The legend explanation audio on a real position (staging fix pass 2026-12-04; the staging passes could not reach it:
// no dev position has a narrated explanation). Kept by the owner decision of 2026-12-02 (docs/decisions.md: the review's
// narration went, "Compare with the legend" keeps the position's explanation audio). Member A's seeded legend game
// (Morphy's Opera position) gets an authored explanation and an audio file for the duration of the test: two segments
// and the app's own `public/sounds/game-end.webm` (a real, short, same-origin file), written to chess_positions on the
// local database and put back afterwards. Desktop 1440 and an iPhone: the player shows with 44 px targets, Play plays
// the file, the speed group switches, the segments list the narration; nothing scrolls the page.
import type { Page } from "@playwright/test";
import { blur, expect, gotoOk, noDocumentScroll, test } from "./_lib/review";

const SEGMENTS = [
  { visuals: [], narration: "Morphy has every piece out while Black's kingside sleeps.", startTime: 0, endTime: 0.4 },
  { visuals: [], narration: "Now the rook takes on d7 and the attack is unstoppable.", startTime: 0.4, endTime: 0.8 },
];

type PositionRow = { id: bigint; explanation: unknown; audio: string | null; url: string | null; fen: string };

async function checkPlayer(page: Page) {
  await expect(page.getByTestId("compare-narration")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("compare-audio-failed")).toHaveCount(0);
  await expect(page.getByTestId("compare-narration-time")).toHaveText(/^0:00 \/ \d+:\d\d · narrated$/);
  const toggle = page.getByTestId("compare-narration-toggle");
  await expect(toggle).toHaveAccessibleName("Play narration");
  const box = (await toggle.boundingBox())!;
  expect(box.width, "a 44 px target").toBeGreaterThanOrEqual(44);
  await toggle.click();
  // The file is short: it may already have ended when this looks, so "played" is the proof, not the button's label.
  await expect
    .poll(() => page.evaluate(() => document.querySelector("audio")?.played.length ?? 0), { message: "the audio played", timeout: 15_000 })
    .toBeGreaterThan(0);
  const speed = page.getByRole("group", { name: "Speed" });
  await speed.getByRole("button", { name: "1.5×" }).click();
  await expect(speed.getByRole("button", { name: "1.5×" })).toHaveAttribute("aria-pressed", "true");
  for (const s of SEGMENTS) await expect(page.getByTestId("compare-explanation")).toContainText(s.narration);
  await noDocumentScroll(page);
}

test.describe("legend explanation audio @p3", () => {
  test("a narrated position: the player plays on desktop and on a phone", async ({ member, userPage, reviewDb, seeded, baseURL }) => {
    test.setTimeout(300_000);
    const rows = await reviewDb.$queryRaw<PositionRow[]>`
      SELECT p.id, p.explanation, p."explanationAudioUrl" AS audio, p."explanationUrl" AS url, p.fen
        FROM games g JOIN chess_positions p ON p.id = g."chessPositionId"
       WHERE g."referenceId" = ${seeded.LEGEND}`;
    expect(rows.length, "the seeded legend game starts from a legend position").toBe(1);
    const before = rows[0]!;
    const explanation = { fen: before.fen, segments: SEGMENTS };
    await reviewDb.$executeRaw`
      UPDATE chess_positions SET explanation = ${JSON.stringify(explanation)}::jsonb, "explanationUrl" = NULL,
             "explanationAudioUrl" = ${`${baseURL}/sounds/game-end.webm`}
       WHERE id = ${before.id}`;
    try {
      const desktop = await member("A");
      await gotoOk(desktop, `/review/${seeded.LEGEND}/legend`);
      await expect(desktop.getByTestId("compare-screen")).toHaveAttribute("data-tab", "explanation", { timeout: 120_000 });
      await blur(desktop);
      await checkPlayer(desktop);

      const phone = await userPage("A", "iphone");
      await gotoOk(phone, `/review/${seeded.LEGEND}/legend`);
      await checkPlayer(phone);
    } finally {
      await reviewDb.$executeRaw`
        UPDATE chess_positions SET explanation = ${before.explanation === null ? null : JSON.stringify(before.explanation)}::jsonb,
               "explanationUrl" = ${before.url}, "explanationAudioUrl" = ${before.audio}
         WHERE id = ${before.id}`;
    }
  });
});
