// The open-link cap (phase-09 plan §8.9, §12.4 `challenge-cap.spec.ts`): the leased `challenge-cap` persona (no links
// of its own) creates six; the oldest is auto-cancelled (its share page reads `cancelled`, the invitee sees
// `unavailable`) and five stay open. Data: the persona's pool user, rows written by the real CHL-1.
import { markOnboardedForE2E, refreshSessionClaims, signIn } from "../../fixtures/auth";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";
import { createChallenge, expect, gotoOk, pageFetch, test } from "./_lib/challenge";

test.describe.configure({ mode: "serial" });

test.describe("challenge cap @p9", () => {
  test("the 6th open link cancels the oldest; five stay open", { tag: ["@state:V3ChallengeShare.cancelled"] }, async ({ page }, testInfo) => {
    // Sign in first (GET /api/me provisions the pool user's row), then reset it to the persona and refresh the claims.
    const email = poolEmail(poolSlot(testInfo.parallelIndex));
    await signIn(page, email, "");
    await leasePersona("challenge-cap", testInfo);
    await markOnboardedForE2E(email);
    await refreshSessionClaims(page);
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push((await createChallenge(page, { startFrom: "start", tc: "5+0", color: "random", rated: true })).code);
    await gotoOk(page, `/play/friend/${codes[0]}`);
    await expect(page.getByTestId("challenge-share")).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 });
    const statuses = await Promise.all(
      codes.map(async (c) => (await pageFetch<{ data: { status: string } }>(page, `/api/challenges/${c}`)).body.data.status),
    );
    expect(statuses).toEqual(["cancelled", "open", "open", "open", "open", "open"]);
    await gotoOk(page, `/play/friend/${codes[5]}`);
    await expect(page.getByTestId("challenge-share")).toHaveAttribute("data-state", "waiting");
  });
});
