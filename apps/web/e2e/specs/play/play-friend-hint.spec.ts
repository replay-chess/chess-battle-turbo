// The profile-link hint (phase-09 plan §1.3 step 8, §4.1 `opponent` (R31), §12.4 `play-friend-hint.spec.ts`): member A
// opens /play/friend?opponent=@martin_k → /play?tab=friend&opponent=martin_k; the opponent bar reads
// "? @martin_k · joins from your link"; Create Challenge Link → the share page names @martin_k; a pattern-failing value
// (`<script>`) is dropped silently. Data: the run's database — the challenge row written by the real CHL-1 route.
import { expect, gotoOk, test } from "./_lib/challenge";

test.describe("play hub opponent hint @p9", () => {
  test("a profile link opens the Friend tab with the hint, and the share page repeats the name", async ({ authedPage: page, telemetry }) => {
    test.setTimeout(240_000);
    await gotoOk(page, "/play/friend?opponent=@martin_k");
    // The hydrated hub only: while /play streams, React can hold the incoming copy in a hidden segment next to it (the
    // skeleton has its own id now; FIX-1 run 7 saw two `play-hub` roots, one not ready).
    const hub = page.locator('[data-testid="play-hub"][data-ready]');
    await expect(hub).toHaveCount(1, { timeout: 90_000 });
    await expect(page).toHaveURL(/\/play\?tab=friend&opponent=martin_k$/);
    await expect(hub).toHaveAttribute("data-tab", "friend");
    await expect(page.getByTestId("hub-opponent-bar")).toContainText("@martin_k");
    await expect(page.getByTestId("hub-opponent-bar")).toContainText("joins from your link");
    // P10 (D18): with `account-v3` on for the viewer the hint resolves the player and leads with "For @martin_k" and the
    // rating; off, it is P9's text line alone. The line itself reads the same either way.
    const hint = page.getByTestId("hub-opponent-hint");
    const accountV3 = await page.evaluate(async () => {
      const body = (await (await fetch("/api/me")).json()) as { data?: { flags?: Record<string, boolean> } };
      return body.data?.flags?.["account-v3"] === true;
    });
    if (accountV3) {
      await expect(hint).toHaveAttribute("data-resolved", "true", { timeout: 30_000 });
      await expect(page.getByTestId("hub-opponent-for")).toContainText("For @martin_k");
      await expect(hint).toContainText("Send this link to @martin_k. Anyone with the link can accept.");
    } else {
      await expect(hint).toHaveText("Send this link to @martin_k. Anyone with the link can accept.");
    }

    const created = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/challenges");
    await page.getByTestId("hub-cta").click();
    expect((await created).status()).toBe(201);
    await expect(page).toHaveURL(/\/play\/friend\/[0-9A-Z]{8}\?to=martin_k$/, { timeout: 60_000 });
    await expect(page.getByTestId("challenge-eyebrow")).toContainText("for @martin_k");
    await telemetry.expect("challenge_created", { start_from: "start", rated_requested: true }, { source: "client", count: 1 });
    telemetry.forbid("martin_k");
    // The creator cancels the link so it does not count towards A's open links.
    const code = new URL(page.url()).pathname.split("/").pop()!;
    const res = await page.request.delete(`/api/challenges/${code}`, { headers: { origin: new URL(page.url()).origin, "sec-fetch-site": "same-origin" } });
    expect([200, 204]).toContain(res.status());

    // A value that fails the pattern is ignored: no hint, nothing echoed, the default tab.
    await gotoOk(page, `/play?opponent=${encodeURIComponent("<script>alert(1)</script>")}`);
    await expect(hub).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator('[data-testid="play-hub"]:not([data-ready])')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("hub-opponent-hint")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("<script>");
    await expect(page).not.toHaveURL(/opponent=/);
  });
});
