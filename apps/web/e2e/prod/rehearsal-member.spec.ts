// Rehearsal: the member journey on next.playchess.tech (phase-13 plan §12.3 `rehearsal-member.spec.ts`, S6 "Member",
// §8.9 R#1/R#2). @rehearsal only: it runs against the `launch` preview on the rehearsal branch, signed in as the smoke
// account whose storageState scripts/launch/save-session.ts saved by a MANUAL sign-in (never automated against Clerk).
//
//   PROD_SMOKE_BASE_URL=https://next.playchess.tech PROD_SMOKE_LIVE=1 PROD_SMOKE_STORAGE_STATE=~/replay-launch/smoke-state.json \
//   EXPECTED_LEGACY_GAMES=<from launch/sql/old-db-probe.sql> pnpm --filter web exec playwright test \
//     -c playwright.prod.config.ts --grep @rehearsal --retries=0
//
// Steps: /home → /games (the count the old-DB probe gave) → a legacy game's review → analysis streams (socket) →
// summary → key moments → the bank toggle → /train/bank/session and one grade → /play bot game ended by resign → its
// review; /pricing → the provider sandbox checkout (provider specifics in lib/provider-checkout.ts) → /checkout/activating →
// member; /tournaments (variant tag); /weakness; /@<username>; /settings/membership; one-viewport checks on /game, /review and
// /train/bank/session at desktop 100 % and 125 %, iPhone, Android and iPad portrait (the projects this spec runs in).
import { expectOneViewport } from "../devices/layout/assertions";
import { payWithTestCard } from "./lib/provider-checkout";
import { baseUrl, expect, test } from "./lib/target";

const STATE = process.env.PROD_SMOKE_STORAGE_STATE;
const EXPECTED_GAMES = process.env.EXPECTED_LEGACY_GAMES ? Number(process.env.EXPECTED_LEGACY_GAMES) : null;

test.use({ storageState: STATE });
test.describe.configure({ mode: "serial" });

test.describe("rehearsal: the member journey", { tag: ["@rehearsal", "@smoke-member"] }, () => {
  test.beforeAll(() => {
    if (!STATE) throw new Error("PROD_SMOKE_STORAGE_STATE is required (scripts/launch/save-session.ts, a manual sign-in)");
    if (EXPECTED_GAMES === null || !Number.isInteger(EXPECTED_GAMES)) throw new Error("EXPECTED_LEGACY_GAMES is required (the old-DB probe's count)");
  });

  test("home → games → a legacy game's review: badges, summary, key moments, the bank toggle", async ({ page }) => {
    await page.goto("/home", { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-testid^="home-"]').first()).toBeVisible({ timeout: 60_000 });

    await page.goto("/games", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("games-list")).toBeVisible({ timeout: 60_000 });
    // G1 meta: page 1 with limit=0 carries counts.all (every game of the member).
    const list = await page.request.get("/api/me/games?limit=0");
    expect(list.status()).toBe(200);
    const { meta } = (await list.json()) as { meta: { counts?: { all: number } } };
    expect(meta.counts?.all, "the member's games came over with the data").toBe(EXPECTED_GAMES);

    await page.getByTestId("games-row").first().click();
    await page.waitForURL(/\/review\//, { timeout: 60_000 });
    await expect(page.getByTestId("review-screen")).toHaveAttribute("data-status", "done", { timeout: 180_000 });
    await expect(page.getByTestId("review-summary")).toBeVisible();
    await expectOneViewport(page, { board: true });

    const moment = page.getByTestId("moment-panel");
    if (await page.getByTestId("moment-header").count()) {
      await expect(moment).toBeVisible();
      const toggle = page.getByTestId("moment-bank-toggle").filter({ visible: true });
      const before = await toggle.getAttribute("aria-checked");
      await toggle.click();
      await expect(toggle).not.toHaveAttribute("aria-checked", before ?? "");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", before ?? "true");
    }
  });

  test("the bank session: one card graded", { tag: "@smoke-weakness" }, async ({ page }) => {
    await page.goto("/train/bank/session", { waitUntil: "domcontentloaded" });
    const grades = page.getByTestId("trainer-grades").filter({ visible: true }).first();
    const empty = page.locator('[data-testid^="bank-empty"], [data-testid="bank-caughtup-puzzles"]').first();
    await expect(grades.or(page.getByTestId("trainer-solution").filter({ visible: true }).first()).or(empty)).toBeVisible({ timeout: 60_000 });
    // An empty bank grades nothing: say so in the report instead of passing as if the step ran (verify-1 tests F8).
    const bankEmpty = await empty.isVisible();
    if (bankEmpty) test.info().annotations.push({ type: "not-run", description: "the smoke account's Mistake Bank is empty: no card was graded" });
    test.skip(bankEmpty, "the smoke account's Mistake Bank is empty (seed one card before the rehearsal: docs/runbooks/launch.md)");
    await expectOneViewport(page, { board: true });
    await page.getByTestId("trainer-solution").filter({ visible: true }).first().click();
    await expect(grades).toBeVisible({ timeout: 60_000 });
    await grades.locator('[data-grade="good"]').click();
  });

  test("play: a bot game ended by resign, then its review", { tag: "@smoke-play" }, async ({ page }) => {
    await page.goto("/play?tab=bot", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("play-hub")).toHaveAttribute("data-tab", "bot", { timeout: 60_000 });
    await page.getByTestId("hub-cta").click();
    await page.waitForURL(/\/game\//, { timeout: 60_000 });
    await expectOneViewport(page, { board: true });
    await page.getByTestId("game-menu-button").click();
    await page.getByTestId("resign-button").click();
    await page.getByTestId("confirm-resign-button").click();
    await expect(page.getByTestId("game-result-method")).toContainText(/resign/i, { timeout: 30_000 });
    const ref = new URL(page.url()).pathname.split("/").pop()!;
    await page.goto(`/review/${ref}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("review-screen")).toBeVisible({ timeout: 60_000 });
  });

  test("pricing → test checkout → activating → member", async ({ page }) => {
    const me0 = (await (await page.request.get("/api/me")).json()) as { data: { entitlement: { member: boolean } } };
    if (me0.data.entitlement.member) {
      await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
      await expect(page.locator("main")).toContainText(/member|trial/i);
      return;
    }
    await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Start (your )?7-day free trial/ }).or(page.getByRole("link", { name: /Start (your )?7-day free trial/ })).first().click();
    await payWithTestCard(page, new URL(baseUrl()).origin);
    await page.waitForURL(/\/checkout\/activating|\/home|\/onboarding/, { timeout: 120_000 });
    await expect.poll(async () => ((await (await page.request.get("/api/me")).json()) as { data: { entitlement: { member: boolean } } }).data.entitlement.member, { timeout: 120_000 }).toBe(true);
  });

  test("tournaments", { tag: "@smoke-tournaments" }, async ({ page }) => {
    const res = await page.goto("/tournaments", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    await expect(page.locator("main")).toBeVisible();
  });

  // S6 Member rows (verify-1 re-run N6): the Weakness Profile and the member's own public profile.
  test("weakness: /weakness lands on the Weakness Profile", { tag: "@smoke-weakness" }, async ({ page }) => {
    await page.goto("/weakness", { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/train\/weakness(?:[/?#]|$)/, { timeout: 60_000 });
    await expect(page.getByTestId("weakness")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("weakness")).not.toHaveAttribute("data-status", "loading", { timeout: 60_000 });
  });

  test("profile: /@<username> shows the member's profile", async ({ page }) => {
    // GET /api/me/profile (P10 ME-6a, MyProfile): the viewer's own username.
    const profile = await page.request.get("/api/me/profile");
    expect(profile.status()).toBe(200);
    const username = ((await profile.json()) as { data: { username: string | null } }).data.username;
    test.skip(!username, "the smoke account has no username yet (backfill B8 sets one at launch)");
    const res = await page.goto(`/@${username}`, { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("profile")).toBeVisible({ timeout: 60_000 });
  });

  test("settings: membership", async ({ page }) => {
    const res = await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    await expect(page.locator("main")).toContainText(/membership|trial|plan/i);
  });
});
