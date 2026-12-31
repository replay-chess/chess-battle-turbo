// A non-member opens a member's link (phase-09 plan §4.5 `paywalled`, §11.1, §12.4 `challenge-paywall.spec.ts`): R
// (never subscribed, never trialled) sees the paywalled card with the trial copy and no Accept button, and the accept
// endpoint answers 402 with R's own cookie. Data: user J's link written by the real CHL-1.
import { clickReady, createChallenge, expect, gotoOk, pageFetch, test } from "./_lib/challenge";

test.describe("challenge paywall @smoke @p9", () => {
  test("R sees the trial copy, no Accept; POST accept is 402", { tag: ["@state:V3ChallengeAccept.paywalled"] }, async ({ playerJ, nonMemberPage }) => {
    const { code } = await createChallenge(playerJ.page, { startFrom: "start", tc: "3+0", color: "random", rated: true });
    await gotoOk(nonMemberPage, `/join/${code}`);
    await expect(nonMemberPage.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "paywalled");
    await expect(nonMemberPage.getByTestId("challenge-paywall-line")).toHaveText(/^Start your 7-day free trial to accept .+'s challenge\.$/);
    await expect(nonMemberPage.getByTestId("challenge-accept")).toHaveCount(0);
    const cta = nonMemberPage.getByTestId("renew-primary");
    await expect(cta).toBeVisible();
    expect(await cta.getAttribute("href")).toContain(`redirect_url=${encodeURIComponent(`/join/${code}`)}`);
    const res = await pageFetch<{ error: { code: string; details?: { reason?: string } } }>(nonMemberPage, `/api/challenges/${code}/accept`, { method: "POST", body: {} });
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe("subscription_required");
    expect(res.body.error.details?.reason).toBe("trial_available");
    await gotoOk(playerJ.page, `/play/friend/${code}`);
    await clickReady(playerJ.page, "challenge-cancel");
  });
});
