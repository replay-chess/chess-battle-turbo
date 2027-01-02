// The hub's "game in progress" banner follows the game live (fix-r3 follow-up; two-player pass on 98637e74: a
// `/play?tab=friend` tab opened DURING the game kept "You have a game in progress" with Create Challenge Link disabled
// for 40 s and more after the game ended by abandonment, for the player who left and for the one who stayed).
// B (here "j") and C ("k") play a seeded friend game on the app's socket; each also has a Friend tab open in another page of the same
// browser. When the game ends — a resignation, an agreed draw, an abandonment (the real 30 s grace) — both tabs lose the
// banner and enable Create Challenge Link within 5 s, with nobody touching them (the socket's `games:changed`).
// The reverse direction: a Friend tab open BEFORE a game starts shows the banner and blocks Create the moment the
// member's link is accepted elsewhere (`challenge:accepted`). Data: users B and C (casual games only: the queue specs rely on their ratings); live games cleared around each test.
import type { Page } from "@playwright/test";
import { byColor, expect, startSeeded, test, type Seat } from "../../fixtures/games";
import { clearLiveGames } from "./_lib/queue";
import { createChallenge, pageFetch } from "./_lib/challenge";

const HEAL_MS = 5_000;

async function friendTab(seat: Seat): Promise<Page> {
  const p = await seat.context.newPage();
  await p.goto("/play?tab=friend", { waitUntil: "load" });
  await expect(p.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
  return p;
}

async function expectBlocked(tab: Page): Promise<void> {
  await expect(tab.getByTestId("hub-live-game")).toBeVisible({ timeout: HEAL_MS });
  await expect(tab.getByTestId("hub-cta")).toBeDisabled();
}

async function expectFreeWithin(tab: Page, endedAt: number, what: string): Promise<void> {
  await expect(tab.getByTestId("hub-live-game"), `${what}: the banner goes without a navigation`).toHaveCount(0, { timeout: HEAL_MS });
  await expect(tab.getByTestId("hub-cta")).toBeEnabled({ timeout: 1_000 });
  expect(Date.now() - endedAt, `${what}: within ${HEAL_MS} ms of the end`).toBeLessThan(HEAL_MS + 1_500);
}

async function offerDraw(s: Seat): Promise<void> {
  const button = s.byTestId("offer-draw-button");
  if (await button.isVisible().catch(() => false)) return button.click();
  await s.byTestId("game-menu-button").click();
  await s.page.getByTestId("offer-draw-menu-item").click();
}

/** J and K in a seeded friend game, one move each; both have a Friend tab open showing the banner. */
async function liveGameWithTabs(seat: (l: string) => Promise<Seat>, seedGame: (n: "G-THREEFOLD", w: Seat, b: Seat) => Promise<{ ref: string }>) {
  const j = await seat("B");
  const k = await seat("C");
  const g = await seedGame("G-THREEFOLD", j, k);
  await startSeeded(j, k, g.ref);
  const s = await byColor(j, k);
  await s.w.move("e2e4");
  await s.b.move("e7e5");
  await s.w.waitPly(2);
  const tabs = { j: await friendTab(j), k: await friendTab(k) };
  for (const t of Object.values(tabs)) await expectBlocked(t);
  return { j, k, s, tabs, ref: g.ref };
}

// The tests share their two members: one after the other (the chromium project runs files fully parallel), and never
// while queue-match pairs the same two in the play-queue project (CI run 53246538382: each one's clean-up and games broke the other).
test.describe.configure({ mode: "serial" });
test.use({ heldLetters: ["B", "C"] });

test.describe("the hub banner follows the game @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["B", "C"]);
  });
  test.afterEach(async () => {
    await clearLiveGames(["B", "C"]);
  });

  test("a resignation frees both open Friend tabs within 5 s", async ({ seat, seedGame }, testInfo) => {
    testInfo.setTimeout(180_000);
    const { s, tabs } = await liveGameWithTabs(seat, seedGame);
    await s.b.board.resign();
    await s.w.waitPhase(/^over_/, 30_000);
    const endedAt = Date.now();
    await expectFreeWithin(tabs.j, endedAt, "J");
    await expectFreeWithin(tabs.k, endedAt, "K");
  });

  test("an agreed draw frees both open Friend tabs within 5 s", async ({ seat, seedGame }, testInfo) => {
    testInfo.setTimeout(180_000);
    const { s, tabs } = await liveGameWithTabs(seat, seedGame);
    await offerDraw(s.w);
    await s.b.waitPhase("draw_received");
    await s.b.page.getByTestId("accept-draw").click();
    await s.w.waitPhase("over_agreement", 30_000);
    const endedAt = Date.now();
    await expectFreeWithin(tabs.j, endedAt, "J");
    await expectFreeWithin(tabs.k, endedAt, "K");
  });

  test("an abandonment frees the leaver's and the stayer's open Friend tabs within 5 s", async ({ seat, seedGame }, testInfo) => {
    testInfo.setTimeout(240_000);
    const { s, tabs, j } = await liveGameWithTabs(seat, seedGame);
    // Black leaves the game for good (its game page closes; its Friend tab stays open).
    const leaver = s.b;
    const stayer = s.w;
    await leaver.page.close();
    await stayer.waitPhase("over_abandoned", 90_000);
    const endedAt = Date.now();
    const leaverTab = leaver === j ? tabs.j : tabs.k;
    const stayerTab = leaver === j ? tabs.k : tabs.j;
    await expectFreeWithin(stayerTab, endedAt, "the stayer");
    await expectFreeWithin(leaverTab, endedAt, "the leaver");
  });

  test("a Friend tab open before the game shows the banner the moment the link is accepted elsewhere", async ({ seat }, testInfo) => {
    testInfo.setTimeout(150_000);
    const j = await seat("B");
    const k = await seat("C");
    const tab = await friendTab(j);
    await expect(tab.getByTestId("hub-live-game")).toHaveCount(0);
    await expect(tab.getByTestId("hub-cta")).toBeEnabled();
    await k.page.goto("/home", { waitUntil: "load" });
    const link = await createChallenge(tab, { startFrom: "start", tc: "10+0", color: "white", rated: false });
    const acc = await pageFetch<{ data: { gameRef: string } }>(k.page, `/api/challenges/${link.code}/accept`, { method: "POST", body: {} });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    await expectBlocked(tab);
    await expect(tab.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${acc.body.data.gameRef}`);
  });

  // fix-r5 F7 (staging 2026-12-16 N3): only the creator's tab reacted; the ACCEPTER's own tab opened before the game
  // stayed free (CHL-3 now sends `games:changed` to the accepter's user room too).
  test("the accepter's Friend tab open before the game shows the banner when the member accepts in another page", async ({ seat }, testInfo) => {
    testInfo.setTimeout(150_000);
    const j = await seat("B");
    const k = await seat("C");
    const accepterTab = await friendTab(k);
    await expect(accepterTab.getByTestId("hub-live-game")).toHaveCount(0);
    await expect(accepterTab.getByTestId("hub-cta")).toBeEnabled();
    const link = await createChallenge(j.page, { startFrom: "start", tc: "10+0", color: "white", rated: false });
    const acc = await pageFetch<{ data: { gameRef: string } }>(k.page, `/api/challenges/${link.code}/accept`, { method: "POST", body: {} });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    await expectBlocked(accepterTab);
    await expect(accepterTab.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${acc.body.data.gameRef}`);
  });

  // fix-r5 F7: neither player's tab opened before picked up a game started by REMATCH (the socket now sends
  // `games:changed {gameRef}` to both players' user rooms when it creates the rematch).
  test("both Friend tabs opened before a rematch show the banner the moment the rematch starts", async ({ seat, seedGame }, testInfo) => {
    testInfo.setTimeout(240_000);
    const { s, tabs, ref } = await liveGameWithTabs(seat, seedGame);
    await s.b.board.resign();
    await s.w.waitPhase(/^over_/, 30_000);
    const endedAt = Date.now();
    await expectFreeWithin(tabs.j, endedAt, "J");
    await expectFreeWithin(tabs.k, endedAt, "K");
    await s.w.page.getByTestId("rematch-button").click();
    await s.b.waitPhase("over_rematch_received");
    await s.b.page.getByTestId("accept-rematch").click();
    await s.w.page.waitForURL((u) => u.pathname.startsWith("/game/") && !u.pathname.endsWith(ref), { timeout: 60_000 });
    const rematchRef = new URL(s.w.page.url()).pathname.split("/").pop()!;
    for (const tab of [tabs.j, tabs.k]) {
      await expectBlocked(tab);
      await expect(tab.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${rematchRef}`);
    }
  });
});
