// The notification prompt's automatic entry points (phase-10 plan §4.11; verify-1 M6, verify-2 TQ7: the wiring had no
// test). With push still undecided (`grantNotifications`: the page sees "default"):
//   1. `bank_add`: a `mistakes:added` frame with new mistakes on the member's user room opens the prompt app-wide
//      (<AccountUserEvents/> → maybeOpenNotifPrompt → <NotifPromptHost/>), once per device: a second frame after
//      "Not now" does not open it again;
//   2. `challenge`: P9's share page offers "Tell me when they join", whose click opens the prompt (@p9: play-hub-v3).
// The frame goes through the dev emit hook (the web's signed /internal/emit to the caller's own room, the same hop the
// worker's EXTRACT_MISTAKES emit takes). `review_complete` (an `analysis:done` on the review room) is not driven here:
// the hook only reaches user rooms. Data: the leased `p10-notify` persona (no device, push undecided).
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { devEmit } from "../weakness/_lib/weakness";
import { clickReady, createChallenge } from "../play/_lib/challenge";
import { grantNotifications } from "./_notify";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);

const MISTAKES_ADDED = { v: 1, games: 1, added: 3, cardsAdded: 3, total: 3, bankDue: 3 };

test.describe("notification prompt: automatic entry points", { tag: [P10, "@local-only", "@state:V3NotifPrompt.ask"] }, () => {
  test.describe.configure({ mode: "serial" });
  test.skip(({ browserName }) => browserName !== "chromium", "permission flows need Chromium's permission control");

  test("bank_add: a Mistake Bank add opens the prompt once per device", async ({ page, context, leasePersona, baseURL }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-notify");
    await grantNotifications(context, baseURL);
    // Settings › Notifications holds the user socket (the app-wide listener attaches to it passively).
    await signIn(page, me.email, "", { landing: "/settings/notifications" });
    await expect(page.getByTestId("push-banner")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("notif-prompt")).toHaveCount(0);
    await expect
      .poll(async () => devEmit(page, "mistakes:added", MISTAKES_ADDED), { timeout: 30_000, intervals: [1_000, 2_000] })
      .toBeGreaterThan(0);
    await expect(page.getByTestId("notif-prompt-body")).toHaveAttribute("data-state", "ask", { timeout: 15_000 });
    await expect(page).toHaveURL(/[?&]modal=notif-prompt/);
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(page.getByTestId("notif-prompt")).toHaveCount(0);
    // Once per device: another add does not ask again.
    expect(await devEmit(page, "mistakes:added", MISTAKES_ADDED)).toBeGreaterThan(0);
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId("notif-prompt")).toHaveCount(0);
  });

  // The challenge pages need play-hub-v3: tagged @p9, so it runs where that flag is on (the P9 phase run) and is left
  // out of runs without it (playwright.config.ts grepInvert).
  test("challenge: Tell me when they join opens the prompt", { tag: ["@p9"] }, async ({ page, context, leasePersona, baseURL }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-notify");
    await grantNotifications(context, baseURL);
    await signIn(page, me.email, "", { landing: "/home" });
    const { code } = await createChallenge(page, { startFrom: "start", tc: "5+0", color: "random", rated: false });
    await page.goto(`/play/friend/${code}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("challenge-share")).toHaveAttribute("data-state", "waiting", { timeout: 60_000 });
    await clickReady(page, "challenge-notify-me");
    await expect(page.getByTestId("notif-prompt-body")).toHaveAttribute("data-state", "ask", { timeout: 15_000 });
    await page.getByRole("button", { name: "Not now" }).click();
    await clickReady(page, "challenge-cancel");
  });
});
