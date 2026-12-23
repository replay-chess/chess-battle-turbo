// fix-r14b item 5 (staging ba5b27d0: /tournaments/<id> → /t/<id>, a 404 with tournaments-v3 off): the legacy URLs that
// used to be static redirects to flag-gated pages are decided per viewer. With the flag set of the run: /tournaments/<ref>
// opens the legacy room (flag off) or the arena by slug (flag on); an unknown id is a 404; /membership opens the
// settings page with account-v3, pricing without it. test/qa/redirect-table.test.ts walks the static table.
import { dbFixtureUnavailable, publicTournament } from "../../fixtures/db";
import { expect, pageFetch, test } from "../play/_lib/challenge";

test.describe("legacy URLs per viewer @p9 @p12", () => {
  test("/tournaments/<id> and /membership never land on a flag-off 404", async ({ playerK }) => {
    test.skip(Boolean(dbFixtureUnavailable()), "reads a tournament row from the local database");
    test.setTimeout(120_000);
    const page = playerK.page;
    // The viewer's own flags, as the server resolves them (the run's flag set plus the project's extras).
    const me = await pageFetch<{ data?: { flags?: Record<string, boolean> } }>(page, "/api/me");
    const flags = (me.body as { data?: { flags?: Record<string, boolean> } } | null)?.data?.flags ?? {};
    const on = (key: string) => flags[key] === true;
    const t = await publicTournament();
    test.skip(!t, "no public tournament in this database");
    await page.goto(`/tournaments/${t!.ref}`, { waitUntil: "domcontentloaded" });
    if (on("tournaments-v3")) {
      if (t!.slug) await expect(page).toHaveURL(new RegExp(`/t/${t!.slug}(/|$)`));
    } else {
      await expect(page).toHaveURL(new RegExp(`/tournament/${t!.ref}$`));
      await expect(page.getByText("Page Not Found")).toHaveCount(0);
    }
    const unknown = await page.goto("/tournaments/no-such-tournament-x", { waitUntil: "domcontentloaded" });
    expect(unknown?.status()).toBe(404);
    expect(new URL(page.url()).pathname).toBe("/tournaments/no-such-tournament-x");

    await page.goto("/membership?reason=payment_failed", { waitUntil: "domcontentloaded" });
    if (on("account-v3")) await expect(page).toHaveURL(/\/settings\/membership\?reason=payment_failed$/);
    else await expect(page).toHaveURL(/\/pricing\?reason=payment_failed$/);
    await expect(page.getByText("Page Not Found")).toHaveCount(0);
  });
});
