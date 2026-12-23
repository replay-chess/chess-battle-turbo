// fix-r13 item 1 (staging 6707e9a3: `/games?sel=<ref>` opened fresh showed the game only when it was among the first
// ~20–40 rows; rows 45, 55, 90, 268 selected nothing and the aside previewed the NEWEST game). A `sel` link shows that
// game in the aside whatever page or filter it is on: read by ref (G1 `sel`), its row marked when it is loaded, and a
// line when the current filter or the loaded pages do not show it. Another member's ref is never read.
// Data: member A's P3 review seed (seeded.GAME, seeded.LEGEND); member B for the other member's case.
import { DEVICES, expect, gotoOk, test } from "./_lib/review";

test.describe("games archive · sel deep link", { tag: ["@p3"] }, () => {
  test.use(DEVICES["desktop-1440"]);

  test("the linked game is read by ref, in the list or not; outside the filter it says so", async ({ member, page, seeded }) => {
    test.setTimeout(180_000);
    await member("A");
    // G1 with `sel`: the row whatever its page (limit=0: the selected game only).
    const api = await page.request.get(`/api/me/games?limit=0&sel=${seeded.LEGEND}`);
    expect(api.status()).toBe(200);
    const body = (await api.json()) as { meta: { selected: { row: { ref: string }; inFilter: boolean } | null; counts?: unknown } };
    expect(body.meta.selected?.row.ref).toBe(seeded.LEGEND);
    expect(body.meta.selected?.inFilter).toBe(true);
    expect(body.meta.counts, "a sel read with limit=0 costs no counts").toBeUndefined();

    // In the list: selected and previewed.
    await gotoOk(page, `/games?sel=${seeded.LEGEND}`);
    await expect(page.getByTestId("games-aside")).toHaveAttribute("data-ref", seeded.LEGEND, { timeout: 60_000 });

    // Outside the current filter (a search nothing matches): still previewed, with the line.
    await gotoOk(page, `/games?q=zzqqxxnomatch&sel=${seeded.LEGEND}`);
    await expect(page.getByTestId("games-aside")).toHaveAttribute("data-ref", seeded.LEGEND, { timeout: 60_000 });
    await expect(page.getByTestId("games-aside-where")).toHaveText("Not in the current filter.");
    await expect(page.getByTestId("games-open-review")).toHaveAttribute("href", `/review/${seeded.LEGEND}?from=archive`);
  });

  test("another member's ref is never read: no preview of it, G1 answers null", async ({ member, page, seeded }) => {
    test.setTimeout(180_000);
    await member("B");
    const api = await page.request.get(`/api/me/games?limit=0&sel=${seeded.LEGEND}`);
    expect(api.status()).toBe(200);
    expect(((await api.json()) as { meta: { selected: unknown } }).meta.selected).toBeNull();
    await gotoOk(page, `/games?sel=${seeded.LEGEND}`);
    // The loading.tsx skeleton carries the same test id while the page streams in (two for a moment): the loaded one.
    await expect(page.locator('[data-testid="games-archive"]:not([data-state="loading"])')).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(1_500);
    await expect(page.locator(`[data-testid="games-aside"][data-ref="${seeded.LEGEND}"]`)).toHaveCount(0);
    await expect(page.getByTestId("games-aside-where")).toHaveCount(0);
  });
});
