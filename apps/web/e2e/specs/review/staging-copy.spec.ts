// 2026-12-03 staging pass (bc28075a, old m10): copy defects on real routes.
//   - the openings list and an opening page said "1 plies" for a one-move opening (legacy Learn pages, served at
//     /legacy/openings while LEARN_PUBLIC_V3 keeps them);
//   - /tournaments and /challenge/new showed the site's default landing title in the tab.
import { DEVICES, expect, test } from "./_lib/review";

const DEFAULT_TITLE = "ReplayChess · Chess coaching built from your own games";

test.describe("staging copy (old m10)", { tag: ["@p3"] }, () => {
  test.use(DEVICES["desktop-1440"]);

  test("a one-ply opening reads \"1 ply\"; tournaments and challenge pages have their own tab titles", async ({ member, page, reviewDb }) => {
    test.setTimeout(180_000);
    const [one] = await reviewDb.$queryRaw<{ ref: string }[]>`
      SELECT "referenceId" AS ref FROM openings WHERE "moveCount" = 1 ORDER BY name LIMIT 1`;
    test.skip(!one, "no one-ply opening in this database (the seed:openings catalogue has several)");
    await member("A");

    await page.goto(`/legacy/openings/${one!.ref}`);
    // The ECO code sits right before the count ("A00" + "1 ply · …"), so the count's own span is matched.
    await expect(page.getByText(/^1 ply · (white|black) to move$/i)).toBeVisible();
    await expect(page.getByText(/^1 plies\b/)).toHaveCount(0);

    await page.goto("/tournaments");
    await expect(page).toHaveTitle(/^Tournaments \| ReplayChess$/);

    // play-hub-v3 on: a 308 to the hub's Friend tab (its own title); off: the legacy page with its own title.
    await page.goto("/challenge/new");
    await expect(page).not.toHaveTitle(DEFAULT_TITLE);
    await expect(page).toHaveTitle(/Challenge a Friend|Play Chess/);
  });
});
