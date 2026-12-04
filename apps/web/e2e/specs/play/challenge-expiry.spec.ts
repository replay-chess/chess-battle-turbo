// Expiry (phase-09 plan §4.4 `expired`, §4.5 `unavailable`, §12.4 `challenge-expiry.spec.ts`): J creates a link through
// the API; the e2e database fixture moves its `expiresAt` into the past BEFORE the first view (expiry is compared with
// the database clock); the invitee sees `unavailable`, the creator `expired`, and Create a New Link makes a new code.
// Local stack only (the fixture refuses any non-loopback database).
import { dbFixtureUnavailable, expireChallenge } from "../../fixtures/db";
import { recordClientTelemetry } from "../../fixtures/games";
import { clickReady, createChallenge, expect, gotoOk, test } from "./_lib/challenge";

test.describe("challenge expiry @p9", () => {
  test.skip(dbFixtureUnavailable() !== null, dbFixtureUnavailable() ?? "");

  test("an expired link: unavailable for the invitee, expired for the creator, who makes a new one", { tag: ["@state:V3ChallengeShare.expired"] }, async ({ playerJ, playerK, telemetry, _telemetryRecorder }) => {
    const J = playerJ.page;
    await recordClientTelemetry(playerJ.context, [_telemetryRecorder.client]);
    const K = playerK.page;
    const { code } = await createChallenge(J, { startFrom: "start", tc: "15+10", color: "white", rated: true });
    expect(await expireChallenge(code)).toBe(1);

    await gotoOk(K, `/join/${code}`);
    await expect(K.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "unavailable");
    // regression: staging 8-9-11 — an expired link read "This Game Doesn't Exist"; it says it expired.
    await expect(K.getByTestId("challenge-unavailable")).toHaveAttribute("data-reason", "expired");
    await expect(K.getByTestId("challenge-unavailable")).toContainText("This Link Has Expired");
    await expect(K.getByTestId("challenge-unavailable")).not.toContainText("Doesn't Exist");

    await gotoOk(J, `/play/friend/${code}`);
    await expect(J.getByTestId("challenge-share")).toHaveAttribute("data-state", "expired");
    await expect(J.getByTestId("challenge-expired")).toContainText("Challenge links last 24 hours. Nobody used this one.");
    await telemetry.expect("challenge_expired_seen", {}, { source: "client", count: 1 });
    await clickReady(J, "challenge-new");
    await J.waitForURL((u) => /^\/play\/friend\/[0-9A-HJKMNP-TV-Z]{8}$/.test(u.pathname) && !u.pathname.endsWith(code));
    await expect(J.getByTestId("challenge-share")).toHaveAttribute("data-state", "waiting");
    await expect(J.getByTestId("challenge-eyebrow")).toHaveText("Friend game · Rapid 15+10 · from the start");
    await clickReady(J, "challenge-cancel");
  });
});
