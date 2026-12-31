// Fix round 7 (staging run 9): the bot game's resign confirmation read "Resign this game?" twice. On a phone the sheet
// carried a visually hidden dialog title AND the body's own visible title (the text and a screen reader both got it
// twice). The sheet's dialog title is now the visible one. Desktop popover and phone sheet, bot and legend games: the
// question appears once in the dialog's text, and the dialog is named by it.
import { randomUUID } from "node:crypto";
import { expect, test } from "../../fixtures/games";
import { p2 } from "./tags";

test.describe("resign confirmation", { tag: p2("@local-only") }, () => {
  test("bot and legend games, desktop popover and phone sheet: \"Resign this game?\" once", async ({ seat }) => {
    test.setTimeout(240_000);
    const me = await seat("K");
    const page = me.page;
    const bodies = {
      bot: { mode: "BOT", start: { kind: "initial" }, color: "w", botElo: 800, tc: { initialSeconds: 300, incrementSeconds: 0 } },
      legend: { mode: "LEGEND_BOT", start: { kind: "legend_position", slug: "opera-game" }, entry: "catalogue" },
    } as const;
    for (const [kind, body] of Object.entries(bodies)) {
      for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        const label = `${kind} ${vp.width}`;
        await page.setViewportSize(vp);
        const res = await page.request.post("/api/games", { data: body, headers: { "Idempotency-Key": randomUUID() } });
        expect(res.status(), await res.text()).toBe(201);
        const ref = ((await res.json()) as { data: { game: { ref: string } } }).data.game.ref;
        await me.open(ref);
        const menu = page.locator('[data-testid="game-menu-button"]:visible, [data-testid="game-menu-button-bar"]:visible').first();
        await expect(menu).toBeVisible({ timeout: 30_000 });
        await menu.click();
        await page.locator('[data-testid="resign-button"]:visible').click();
        const dialog = page.locator('[data-testid="resign-confirm"]:visible, [data-testid="resign-confirm-sheet"]:visible').first();
        await expect(dialog).toBeVisible();
        const text = (await dialog.textContent()) ?? "";
        expect(text.split("Resign this game?").length - 1, `${label}: "${text}"`).toBe(1);
        if (vp.width < 600) await expect(page.getByRole("dialog", { name: "Resign this game?" })).toBeVisible();
        // The next create must not find this game still open (a legend position resumes its unfinished game).
        const completed = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/games\/[^/]+\/complete$/.test(new URL(r.url()).pathname), { timeout: 60_000 });
        await page.locator('[data-testid="confirm-resign-button"]').click();
        await expect(page.getByTestId("game-result-title").filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
        expect((await completed).status()).toBe(200);
      }
    }
  });
});
