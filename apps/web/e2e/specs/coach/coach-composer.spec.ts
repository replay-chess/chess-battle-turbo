// The question box (staging m4; phase-07 plan §4.2.2, §4.2.4) and the replay marker (§8.4 step 8). @p7
//
// The box is a one-line textarea: Shift+Enter adds a line and sends nothing; Enter sends once (a second Enter while
// the answer starts neither sends again nor stops it); the 500-character cap and its counter stay. A suggestion chip
// asked again at the same ply is answered from the stored answer (`meta.replay`, not counted): its bubble says
// "Earlier answer", a fresh answer does not.
import type { Request } from "@playwright/test";
import { coachDevice, chip, composer, expect, openCoach, settled, tag, test, visibleTestId } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const isCo3 = (r: Request) => r.method() === "POST" && new URL(r.url()).pathname === "/api/coach/messages";

test.describe("coach composer on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test("Shift+Enter adds a line and does not send; Enter sends once; the cap and counter stay @p7", async ({ page, coach, telemetry }) => {
    test.setTimeout(240_000);
    const user = await coach.lease("coach-fresh");
    await openCoach(page, `/review/${user.ref}/coach?ply=36`);
    const posts: Request[] = [];
    page.on("request", (r) => {
      if (isCo3(r)) posts.push(r);
    });

    const input = await composer(page);
    expect(await input.evaluate((el) => el.tagName)).toBe("TEXTAREA");
    const first = `Is my king safe ${tag()}`;
    const second = "and what about the queen?";
    telemetry.forbid(first);
    telemetry.forbid(second);
    await input.focus();
    await page.keyboard.type(first);
    const oneLine = await input.evaluate((el) => el.getBoundingClientRect().height);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(second);
    await expect(input).toHaveValue(`${first}\n${second}`);
    await page.waitForTimeout(500);
    expect(posts, "Shift+Enter sends nothing").toHaveLength(0);
    await expect(page.getByTestId("coach-user-bubble")).toHaveCount(0);
    await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "typing");
    // The box grows with the second line (field-sizing; it stays one line where the browser has no field-sizing).
    expect(await input.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(oneLine);

    // Enter sends once, even pressed twice in a row; the second press does not stop the answer either.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const bubble = await settled(page, 1, 90_000);
    await expect(bubble).toHaveAttribute("data-status", "complete");
    expect(posts, "one CO-3 post").toHaveLength(1);
    const body = JSON.parse(posts[0]!.postData() ?? "{}") as { question?: string };
    // The question travels on one line (the client folds line breaks; the server validates again).
    expect(body.question).toBe(`${first} ${second}`);
    await expect(page.getByTestId("coach-user-bubble")).toHaveCount(1);
    await expect(input).toHaveValue("");

    // Round 7 D4: over 500 characters nothing is cut: the counter shows the full length in red, Send is disabled, Enter does
    // nothing (no CO-3 post); back at 500 it sends. The server refuses a longer question with 400 (ask.int.test.ts).
    await input.fill("x".repeat(520));
    await expect(input).toHaveValue("x".repeat(520));
    await expect(visibleTestId(page, "coach-counter")).toHaveText("520 / 500");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(visibleTestId(page, "coach-send")).toBeDisabled();
    await input.press("Enter");
    await page.waitForTimeout(500);
    expect(posts, "no post over the limit").toHaveLength(1);
    await expect(page.getByTestId("coach-user-bubble")).toHaveCount(1);
    await input.press("Backspace");
    await expect(visibleTestId(page, "coach-counter")).toHaveText("519 / 500");
    await input.fill("x".repeat(500));
    await expect(visibleTestId(page, "coach-counter")).toHaveText("500 / 500");
    await expect(visibleTestId(page, "coach-send")).toBeEnabled();
    await input.fill("");
  });

  test("a chip asked again at the same ply is the stored answer, marked Earlier answer @p7", async ({ page, coach }) => {
    test.setTimeout(240_000);
    const user = await coach.lease("coach-fresh");
    await openCoach(page, `/review/${user.ref}/coach?ply=36`);

    const plan = chip(page, "plan");
    await expect(plan).toBeVisible({ timeout: 15_000 });
    await plan.click();
    const fresh = await settled(page, 1, 90_000);
    await expect(fresh).toHaveAttribute("data-status", "complete");
    await expect(fresh).not.toHaveAttribute("data-replay");

    await chip(page, "plan").click();
    const replayed = await settled(page, 2, 90_000);
    await expect(replayed).toHaveAttribute("data-status", "complete");
    // The bubble's data-replay is the stream's meta.replay (the client sets it from the meta frame).
    await expect(replayed).toHaveAttribute("data-replay", "");
    // The caption is drawn by coach.css above the replayed answer's text.
    const caption = await replayed.locator(".co-coach__body").evaluate((el) => getComputedStyle(el, "::before").content);
    expect(caption).toBe('"Earlier answer"');
    await expect(fresh).not.toHaveAttribute("data-replay");
  });
});
