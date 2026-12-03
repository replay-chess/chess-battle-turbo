// Delete account, end to end (phase-10 plan §4.13, §5.2 "Delete account modal", §8.12, §12.5 account-delete, §13 WP5
// 5.3). The deleting member is a pool user leased to `p10-delete` (slot 1: a synthetic subscription, a linked Chess.com
// account, one graded game against its slot partner, reports), the partner is leased to `p10-profile` (slot 0); a
// second finished game between them comes from `POST /api/dev/fixtures/game`. Then: the modal opens at
// `?modal=delete-account` with the live counts and the membership banner, the focus in the confirm field; a wrong case
// keeps Delete disabled ("Doesn't match yet"); the exact name enables it; Delete → "Deleting…" → "Account deleted" →
// signed out on `/?account=deleted`; the users row is gone; the partner's games against the member remain, named
// "Deleted player"; the purge outbox ends with every step done or skipped (`GET /api/dev/account-deletions/latest`)
// within 5 minutes; the PostHog sink holds `account_delete_completed` exactly once.
// Orchestrator rules: no Clerk user is created or deleted. In test envs the web's `clerk_delete` step records instead
// of calling Clerk, so the pool user's Clerk account stays; afterAll signs it in once more, which provisions its users
// row again (fixtures/auth.ts), so the next lease of this pool slot works.
import { mergeTests } from "@playwright/test";
import { expect, signIn, signInFresh, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { upstream } from "../../mocks/upstream-client";
import { P10, fixtureGame, latestDeletion, openAccount, personaHandle, userRow, resetAccountWindows } from "./_account";

const test = mergeTests(authTest, leaseTest, telemetryTest);

test.describe.configure({ mode: "serial" });

let deletedEmail: string | null = null;

test.afterAll(async ({ browser }) => {
  if (!deletedEmail) return;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, deletedEmail, "", { landing: "/home" });
  await expect.poll(async () => (await userRow(deletedEmail!)) !== null, { timeout: 60_000 }).toBe(true);
  await ctx.close();
});

test.describe("account delete", { tag: [P10, "@state:V4DeleteAccount.active_sub", "@state:V4DeleteAccount.typed", "@state:V4DeleteAccount.deleted"] }, () => {
  test("modal → typed → step-up → deleted → signed out; the opponent keeps the games", async ({ page, browser, leasePersona, telemetry }) => {
    test.setTimeout(480_000);
    const partner = await leasePersona("p10-profile", 0);
    const me = await leasePersona("p10-delete", 1);
    await resetAccountWindows(me.email);
    const username = personaHandle("p10d", me.pool);
    const partnerHandle = personaHandle("p10a", partner.pool);
    const before = (await userRow(me.email))!;
    // The persona writer's synthetic subscription id is not one the provider knows: give the row a provider-shaped id
    // and register it in the upstream mock, so the `billing_cancel` step really cancels through the provider seam.
    const subscriptionId = `sub_e2e_del_${before.id}`;
    const customerId = `cus_e2e_del_${before.id}`;
    await withE2eDb((db) =>
      db.$executeRawUnsafe(`UPDATE users SET "dodoCustomerId" = $1, "subscriptionId" = $2 WHERE id = $3::bigint`, customerId, subscriptionId, before.id),
    );
    await upstream.seedSubscription({
      subscription_id: subscriptionId,
      product_id: "pdt_ci_monthly",
      status: "active",
      next_billing_date: new Date(Date.now() + 20 * 86_400_000).toISOString(),
      cancel_at_next_billing_date: false,
      created_at: new Date(Date.now() - 60 * 86_400_000).toISOString(),
      payment_frequency_interval: "Month",
      trial_period_days: 0,
      scheduled_change: null,
      customer: { customer_id: customerId, email: me.email },
    });

    // A fresh sign-in (Clerk's `strict` step-up accepts a verification of the last 10 minutes), then a finished game.
    await signInFresh(page, me.email);
    const extraRef = await fixtureGame(page.request, partnerHandle);
    const shared = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ ref: string }[]>(
        `SELECT g."referenceId" AS ref FROM games g
          JOIN game_players a ON a."gameId" = g.id AND a."userId" = $1::bigint
          JOIN game_players b ON b."gameId" = g.id AND b."userId" <> $1::bigint
         WHERE b."userId" = (SELECT id FROM users WHERE lower(email) = lower($2))`,
        before.id,
        partner.email,
      ),
    );
    expect(shared.map((r) => r.ref)).toContain(extraRef);
    expect(shared.length, "the persona's graded game and the fixture game").toBeGreaterThanOrEqual(2);
    const games = await withE2eDb(async (db) => Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM game_players WHERE "userId" = $1::bigint`, before.id))[0]!.n));

    await openAccount(page);
    await page.getByTestId("account-delete-open").click();
    await expect(page).toHaveURL(/[?&]modal=delete-account/);
    const dialog = page.getByTestId("delete-account-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Delete your account?" })).toBeVisible();
    await expect(dialog.getByTestId("delete-account-counts")).toContainText(`${games.toLocaleString("en-GB")} ${games === 1 ? "game" : "games"} and their coach reviews`);
    await expect(dialog.getByTestId("delete-account-membership")).toContainText("Your membership is active.");
    const input = dialog.getByTestId("delete-account-input");
    await expect(input).toBeFocused();
    const submit = dialog.getByTestId("delete-account-submit");
    await expect(submit).toBeDisabled();
    await expect(dialog.getByTestId("delete-account-hint")).toHaveText("Case-sensitive, exactly as shown.");

    await input.fill(username.toUpperCase());
    await expect(dialog.getByTestId("delete-account-hint")).toHaveText("Doesn't match yet. It is case-sensitive.");
    await expect(submit).toBeDisabled();
    await input.fill(username);
    await expect(dialog.getByTestId("delete-account-hint")).toHaveText("Matches. The button is now active.");
    await expect(submit).toBeEnabled();

    const [deleted] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me" && r.request().method() === "DELETE", { timeout: 60_000 }),
      submit.click(),
    ]);
    expect(deleted.status(), "the fresh session passes Clerk's step-up").toBe(200);
    await expect(dialog.getByRole("heading", { name: "Account deleted" })).toBeVisible();
    await expect(dialog.getByTestId("delete-account-deleted")).toContainText("Backups clear within 30 days.");
    await expect(page).toHaveURL(/\/\?account=deleted$/, { timeout: 30_000 });
    deletedEmail = me.email;
    // The member's row (by id) is gone. In test envs the Clerk delete is a recorded fake, so the Clerk user and its
    // session survive until the sign-out: a request in between may provision a NEW row for the same login (a new id
    // and ref); the deleted one never comes back.
    const gone = await withE2eDb((db) => db.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text AS id FROM users WHERE id = $1::bigint`, before.id));
    expect(gone, "the users row is gone").toEqual([]);
    const me2 = await page.request.get("/api/me");
    expect(me2.status(), "signed out").toBe(401);

    // The partner keeps every shared game; the deleted side reads "Deleted player" and its FK columns are null.
    const rows = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ ref: string; whiteName: string; blackName: string; whitePlayerId: string | null; blackPlayerId: string | null }[]>(
        `SELECT "referenceId" AS ref, "whiteName", "blackName", "whitePlayerId"::text AS "whitePlayerId", "blackPlayerId"::text AS "blackPlayerId"
           FROM games WHERE "referenceId" = ANY($1::text[])`,
        shared.map((r) => r.ref),
      ),
    );
    expect(rows.length).toBe(shared.length);
    for (const g of rows) {
      expect([g.whiteName, g.blackName], g.ref).toContain("Deleted player");
      expect([g.whitePlayerId, g.blackPlayerId].filter((id) => id === before.id), g.ref).toEqual([]);
    }
    const ctx = await browser.newContext();
    const partnerPage = await ctx.newPage();
    await signIn(partnerPage, partner.email, "", { landing: "/home" });
    await partnerPage.goto(`/review/${extraRef}`, { waitUntil: "domcontentloaded" });
    // The board label and the panel title (the phone top bar's copy of the title is hidden on desktop; verify-2 TQ6).
    await expect(partnerPage.getByText("Deleted player").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });

    // The outbox: every step done or skipped (billing cancel through the provider seam on the upstream mock, the Clerk
    // delete recorded by the test-env fake, R2 on the S3 fake, PostHog and the email dry-run), within 5 minutes.
    await expect
      .poll(
        async () => {
          const d = await latestDeletion(partnerPage.request, before.ref);
          return d && d.completedAt !== null && Object.values(d.steps).every((s) => s.status === "done" || s.status === "skipped");
        },
        { timeout: 300_000, intervals: [2_000, 5_000, 10_000] },
      )
      .toBe(true);
    const d = (await latestDeletion(partnerPage.request, before.ref))!;
    expect(d.source).toBe("user");
    expect(d.steps.clerk_delete?.status).toBe("done");
    expect(d.steps.billing_cancel?.status, "billing cancelled through the provider seam").toBe("done");
    expect((await upstream.subscription(subscriptionId)).status, "the provider subscription is cancelled").toBe("cancelled");
    await telemetry.expect("account_delete_completed", { source: "user" }, { count: 1, source: "server" });
    await ctx.close();
  });
});
