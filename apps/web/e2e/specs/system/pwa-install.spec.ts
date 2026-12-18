// The install prompt and the v3 manifest (phase-11 plan S22, §8.7, §12.3 `pwa-install.spec.ts`, D14; owner WP-H).
// Builds with NEXT_PUBLIC_PWA_V3 on (the main e2e servers; the flags-off project proves the off path).
//
// Real members on the local stack (rc-p11 Postgres, Clerk development users): the prompt is reached from real (app)
// pages, not from /dev/ui. The only stand-ins are the browser's own install machinery: Chromium's
// `beforeinstallprompt` is dispatched by the spec (its `prompt()` and `userChoice` controlled here) and `appinstalled`
// likewise; iPhone and iPad are the P1 device contexts (viewport, touch, Safari user agent) on the project's engine —
// the iPhone case is `@smoke`, so CI's webkit-iphone project also runs it on real WebKit.
//
// Visits: the spec seeds `rc:visits:v1` before the first page load, so the session that opens /home is the member's
// second (the plan's "visit2"); `rc.firstGameDone` stands for P2's game-over flag in the first-game case.
import { mergeTests, type Page } from "@playwright/test";
import { test as authTest } from "../../fixtures/auth";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";
import { DEVICES } from "../review/_lib/devices";
import { signInMember } from "./_lib/sw";

const test = mergeTests(authTest, telemetryTest);

const PROMPT = "pwa-install";
const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
const TOAST_SNOOZED = "We’ll ask again in 14 days.";
const TOAST_INSTALLED = "ReplayChess is installed. Open it from your apps.";
/**
 * P10 (cross-phase swap, install-copy.ts `iosDismissedToast`): with `account-v3` on for the server under test (the same
 * reading as playwright.config.ts P10_FLAGS_ON) the iOS toast points at Settings · Notifications' Install row; with it
 * off (the flags-off project) it is the snooze line.
 */
const P10_ACCOUNT_ON = !/(?:^|,)\s*account-v3:off\b/.test(process.env.FLAGS_OVERRIDE ?? "") && process.env.E2E_ACCOUNT_V3 !== "off";
const TOAST_IOS = P10_ACCOUNT_ON ? "You can install any time from Settings · Notifications." : TOAST_SNOOZED;

type Seed = { visits?: number; firstGameDone?: boolean };

/** Seeds the stored install state once per context (before any app script runs; later loads keep what the app wrote). */
async function seedInstallState(page: Page, seed: Seed): Promise<void> {
  await page.addInitScript((s: Seed) => {
    try {
      if (localStorage.getItem("e2e.pwa-seeded") === "1") return;
      localStorage.setItem("e2e.pwa-seeded", "1");
      if (s.visits != null) localStorage.setItem("rc:visits:v1", String(s.visits));
      if (s.firstGameDone) localStorage.setItem("rc.firstGameDone", "1");
    } catch {
      // storage blocked: the spec's assertions will say so
    }
  }, seed);
}

/** InstallPromptRoot has mounted (it counts the session as a visit), so lib/pwa/usePwaInstall is listening. */
async function installRootReady(page: Page): Promise<void> {
  // Every script of the document has run by `load`, so this page's lib/pwa/usePwaInstall listens (a module-level
  // listener); the visit marker below is set once per session by the root's first mount.
  await page.waitForLoadState("load");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("rc:visit-counted:v1")).catch(() => null), {
      message: "InstallPromptRoot mounted",
      timeout: 60_000,
    })
    .toBe("1");
}

/**
 * Chromium's `beforeinstallprompt`, dispatched as the browser would. `prompt()` counts calls; `userChoice` resolves when
 * the spec calls `window.__bipChoose()` (the member answering the native dialog).
 */
/** Resolves once every animation of the element and its subtree (and its ancestors' transitions) has finished. */
async function settled(locator: import("@playwright/test").Locator): Promise<void> {
  await locator.evaluate(async (el) => {
    const all = [...el.getAnimations({ subtree: true })];
    for (let p = el.parentElement; p; p = p.parentElement) all.push(...p.getAnimations());
    await Promise.all(all.map((a) => a.finished.catch(() => undefined)));
  });
}

async function fireBeforeInstallPrompt(page: Page, outcome: "accepted" | "dismissed"): Promise<void> {
  await page.evaluate((o) => {
    const w = window as unknown as { __bipPrompted: number; __bipChoose?: () => void };
    w.__bipPrompted = 0;
    const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string; platform: string }>;
    };
    e.prompt = async () => {
      w.__bipPrompted += 1;
    };
    e.userChoice = new Promise((resolve) => {
      w.__bipChoose = () => resolve({ outcome: o, platform: "web" });
    });
    window.dispatchEvent(e);
  }, outcome);
}

async function storedSnooze(page: Page): Promise<{ pwaInstallSnoozeUntil?: number; iosStepsDismissedAt?: number }> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("rc:dismissed:v1") ?? "{}"));
}

async function openAccountMenu(page: Page): Promise<void> {
  await page.getByTestId("shell-account-button").click();
  await expect(page.getByTestId("account-menu")).toBeVisible();
}

/** A PNG's width and height from its IHDR chunk. */
function pngSize(buf: Buffer): [number, number] {
  expect(buf.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test.describe("install prompt @p11", () => {
  test("manifest: v3 fields, icons incl. maskable, shortcuts and screenshots that exist at their stated sizes", async ({ request }) => {
    const res = await request.get("/app.webmanifest");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/manifest+json");
    const m = await res.json();
    expect(m).toMatchObject({
      id: "/",
      name: "ReplayChess: Chess Coaching From Your Own Games",
      short_name: "ReplayChess",
      start_url: "/home?source=pwa",
      scope: "/",
      display: "standalone",
      orientation: "any",
      background_color: "#FAF9F6",
      theme_color: "#FAF9F6",
      categories: ["education", "games"],
    });
    const icons = m.icons as { src: string; sizes: string; type: string; purpose?: string }[];
    expect(icons.filter((i) => i.purpose === "maskable").map((i) => i.sizes)).toEqual(["512x512"]);
    for (const size of ["192x192", "512x512"]) expect(icons.some((i) => i.sizes === size && i.purpose === "any"), size).toBe(true);
    expect((m.shortcuts as { name: string; url: string }[]).map((s) => [s.name, s.url])).toEqual([
      ["Train", "/train?source=pwa"],
      ["Play", "/play?source=pwa"],
      ["Mistake Bank", "/train/bank?source=pwa"],
    ]);
    const shots = m.screenshots as { src: string; sizes: string; form_factor: string }[];
    expect(shots.map((s) => s.form_factor).sort()).toEqual(["narrow", "wide"]);

    const files = [
      ...icons.map((i) => ({ src: i.src, sizes: i.sizes })),
      ...shots.map((s) => ({ src: s.src, sizes: s.sizes })),
      ...(m.shortcuts as { icons: { src: string; sizes: string }[] }[]).flatMap((s) => s.icons),
    ];
    for (const f of files) {
      const r = await request.get(f.src);
      expect(r.status(), f.src).toBe(200);
      expect(r.headers()["content-type"], f.src).toBe("image/png");
      expect(pngSize(await r.body()).join("x"), f.src).toBe(f.sizes);
    }
    // The 180 px home-screen icon iOS uses (opaque, its own size).
    const touch = await request.get("/icons/apple-touch-icon-180.png");
    expect(pngSize(await touch.body())).toEqual([180, 180]);
  });

  test("the document links the v3 manifest and the 180 px touch icon", async ({ page }) => {
    await page.goto("/about", { waitUntil: "domcontentloaded" });
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/app.webmanifest");
    await expect(page.locator('link[rel="apple-touch-icon"]').first()).toHaveAttribute("href", /\/icons\/apple-touch-icon-180\.png/);
  });

  test("desktop Chromium: second visit → popover; Not now snoozes 14 days; the account menu opens it anyway; Install → installed (member A) @state:V3PwaInstall.prompt @state:V3PwaInstall.snoozed @state:V3PwaInstall.gone @state:V3PwaInstall.installing @state:V3PwaInstall.installed", async ({ page, telemetry }) => {
    test.setTimeout(240_000);
    await seedInstallState(page, { visits: 1 });
    await signInMember(page, "A");
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "accepted");

    const prompt = page.getByTestId(PROMPT);
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveAttribute("role", "dialog");
    await expect(prompt).toHaveAttribute("data-platform", "chromium");
    await expect(page.getByRole("dialog", { name: "Install ReplayChess" })).toBeVisible();
    await expect(prompt).toContainText("Opens in its own window. Your Mistake Bank, downloaded lessons and bot games work offline.");
    await expect(prompt).toContainText("localhost");
    await expect(prompt.getByRole("button", { name: "Install" })).toBeFocused();
    // Beside the navigation (board V3PwaInstall: left 232, top 72 at 1440).
    const box = (await prompt.boundingBox())!;
    expect(Math.round(box.x)).toBe(232);
    expect(Math.round(box.y)).toBe(72);
    expect(Math.abs(box.width - 340)).toBeLessThanOrEqual(1.5);
    await telemetry.expect("pwa_prompt_shown", { platform: "chromium", trigger: "visit2" }, { source: "client", count: 1 });

    // Not now: snoozed for 14 days, the toast says so.
    const before = Date.now();
    await prompt.getByRole("button", { name: "Not now" }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.getByText(TOAST_SNOOZED)).toBeVisible();
    const snooze = await storedSnooze(page);
    expect(snooze.pwaInstallSnoozeUntil).toBeGreaterThanOrEqual(before + SNOOZE_MS - 1000);
    expect(snooze.pwaInstallSnoozeUntil).toBeLessThanOrEqual(Date.now() + SNOOZE_MS + 1000);
    await telemetry.expect("pwa_install_result", { outcome: "snoozed" }, { source: "client", count: 1 });

    // A later load: the browser offers again, the app does not ask (snoozed) …
    await page.reload({ waitUntil: "domcontentloaded" });
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "accepted");
    await openAccountMenu(page);
    await expect(prompt).toHaveCount(0);
    // … but the account menu's "Install App" opens it at once (explicit: no snooze).
    await page.getByTestId("account-item-install").click();
    await expect(prompt).toBeVisible();
    await telemetry.expect("pwa_prompt_shown", { platform: "chromium", trigger: "menu" }, { source: "client", count: 1 });

    // Install: Chromium's dialog is open → "Waiting for your browser…"; accepted → gone; appinstalled → the toast.
    await prompt.getByRole("button", { name: "Install" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __bipPrompted: number }).__bipPrompted)).toBe(1);
    await expect(prompt.getByRole("button", { name: /Waiting for your browser/ })).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => (window as unknown as { __bipChoose: () => void }).__bipChoose());
    await expect(prompt).toHaveCount(0);
    await telemetry.expect("pwa_install_result", { outcome: "accepted" }, { source: "client", count: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(page.getByText(TOAST_INSTALLED)).toBeVisible();
    await telemetry.expect("pwa_installed", {}, { source: "client", count: 1 });
    // Installed: the menu item is gone.
    await openAccountMenu(page);
    await expect(page.getByTestId("account-item-install")).toHaveCount(0);
  });

  // fix-r9 item 6 (staging c2ef30cd: the prompt came back after "Not now", on Home and later on the profile, where it
  // covered the membership card). Not now holds for 14 days (plan S22) across client navigations and full loads, and the
  // automatic prompt is shown on Home only (the popover is drawn for V3Home, left 232 / top 72): never over another
  // page's content. Explicit opens (account menu, Settings) still work anywhere.
  test("Not now is remembered across navigations and loads; the automatic prompt shows on Home only (member A)", async ({ page }) => {
    test.setTimeout(240_000);
    await seedInstallState(page, { visits: 1 });
    await signInMember(page, "A", "/settings");
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "accepted");
    const prompt = page.getByTestId(PROMPT);
    await page.waitForTimeout(1_500);
    await expect(prompt, "not on Settings: the popover is drawn for Home").toHaveCount(0);

    await page.goto("/home", { waitUntil: "domcontentloaded" });
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "accepted");
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Not now" }).click();
    await expect(prompt).toHaveCount(0);

    // A client navigation (the sidebar) and back, then full loads of Home and the profile: never again.
    for (const step of ["client", "home", "profile", "home"] as const) {
      if (step === "client") {
        await page.locator('a[href^="/train"]').filter({ visible: true }).first().click();
        await page.waitForURL(/\/train/, { timeout: 60_000 });
        await page.goBack();
      } else {
        await page.goto(step === "home" ? "/home" : "/profile", { waitUntil: "domcontentloaded" });
        await installRootReady(page);
        await fireBeforeInstallPrompt(page, "accepted");
      }
      await page.waitForTimeout(1_500);
      await expect(prompt, `after Not now (${step})`).toHaveCount(0);
    }
  });

  test("first visit: no prompt until the first game is done; never on a board route", async ({ page, telemetry }) => {
    test.setTimeout(360_000);
    await seedInstallState(page, { visits: 0, firstGameDone: false });
    await signInMember(page, "B");
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "dismissed");
    // The event is held (the menu offers Install App) but this is the first visit.
    await openAccountMenu(page);
    await expect(page.getByTestId("account-item-install")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(PROMPT)).toHaveCount(0);

    // P2's game-over flag is set (a finished game on this device): the next page may ask, but not on a board route.
    await page.evaluate(() => localStorage.setItem("rc.firstGameDone", "1"));
    await page.goto("/practice", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "dismissed");
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId(PROMPT)).toHaveCount(0);
    await telemetry.none("pwa_prompt_shown", { source: "client" });

    await page.goto("/home", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await installRootReady(page);
    await fireBeforeInstallPrompt(page, "dismissed");
    await expect(page.getByTestId(PROMPT)).toBeVisible();
    await telemetry.expect("pwa_prompt_shown", { platform: "chromium", trigger: "first_game" }, { source: "client", count: 1 });
  });

  test.describe("in-app browser", () => {
    test.use({
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 345.0.0.32.97 Android",
    });

    test("an Instagram in-app browser never shows a prompt or the menu item", async ({ page, telemetry }) => {
      test.setTimeout(180_000);
      await seedInstallState(page, { visits: 5 });
      await signInMember(page, "C");
      await installRootReady(page);
      await fireBeforeInstallPrompt(page, "dismissed");
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId(PROMPT)).toHaveCount(0);
      await openAccountMenu(page);
      await expect(page.getByTestId("account-item-install")).toHaveCount(0);
      await telemetry.none("pwa_prompt_shown", { source: "client" });
    });
  });

  test.describe("Android", () => {
    test.use({ ...DEVICES.android });

    test("bottom card above the tab bar; Chromium's dialog dismissed → snoozed; Esc = Not now @state:V3AndroidPwaInstall.prompt @state:V3AndroidPwaInstall.installing @state:V3AndroidPwaInstall.snoozed @state:V3AndroidPwaInstall.gone", async ({ page, telemetry }) => {
      test.setTimeout(180_000);
      await seedInstallState(page, { visits: 1 });
      await signInMember(page, "D");
      await installRootReady(page);
      await fireBeforeInstallPrompt(page, "dismissed");
      const card = page.getByTestId(PROMPT);
      await expect(card).toBeVisible();
      await expect(card).toHaveAttribute("data-platform", "android");
      // Measure the card where it rests, not mid-way through its entrance animation.
      await settled(card);
      const box = (await card.boundingBox())!;
      const vp = page.viewportSize()!;
      expect(Math.round(box.x)).toBe(12);
      expect(Math.round(vp.width - box.x - box.width)).toBe(12);
      // Above the tab bar, 12 px clear of it.
      const tabBar = (await page.locator("[data-rc-tabbar]").first().boundingBox())!;
      expect(Math.abs(tabBar.y - (box.y + box.height) - 12)).toBeLessThanOrEqual(1.5);
      await telemetry.expect("pwa_prompt_shown", { platform: "android", trigger: "visit2" }, { source: "client", count: 1 });

      await card.getByRole("button", { name: "Install" }).click();
      // installing: the system dialog is open, the card waits for the browser.
      await expect(card.getByRole("button", { name: /Waiting for your browser/ })).toHaveAttribute("aria-busy", "true");
      await page.evaluate(() => (window as unknown as { __bipChoose: () => void }).__bipChoose());
      await expect(card).toHaveCount(0);
      await expect(page.getByText(TOAST_SNOOZED)).toBeVisible();
      await telemetry.expect("pwa_install_result", { outcome: "dismissed" }, { source: "client", count: 1 });
      expect((await storedSnooze(page)).pwaInstallSnoozeUntil).toBeGreaterThan(Date.now() + SNOOZE_MS - 60_000);

      // Explicitly again (account sheet on phones), then Esc = Not now.
      await fireBeforeInstallPrompt(page, "dismissed");
      await page.getByTestId("shell-account-avatar").click();
      await expect(page.getByTestId("account-sheet")).toBeVisible();
      await page.getByTestId("account-item-install").click();
      await expect(card).toBeVisible();
      await expect(card.getByRole("button", { name: "Install" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await telemetry.expect("pwa_install_result", { outcome: "snoozed" }, { source: "client", count: 1 });
    });
  });

  test.describe("iPhone Safari", () => {
    test.use({ ...DEVICES.iphone });

    test("steps sheet: 3 steps, auto-advance, roving keys, Got it → toast @smoke @state:V3iPhonePwaInstall.steps @state:V3iPhonePwaInstall.dismissed @state:V3iPhonePwaInstall.gone", async ({ page, telemetry }) => {
      test.setTimeout(180_000);
      await seedInstallState(page, { visits: 1 });
      await signInMember(page, "E");
      const sheet = page.getByTestId(PROMPT);
      await expect(sheet).toBeVisible({ timeout: 60_000 });
      await expect(sheet).toHaveAttribute("data-platform", "ios");
      await expect(page.getByRole("dialog", { name: "Add ReplayChess to Your Home Screen" })).toHaveAttribute("aria-modal", "true");
      await expect(sheet).toContainText("Three taps in Safari. Needed for reminders on iPhone.");
      await expect(sheet).toContainText("Share is in the bar below");
      const steps = sheet.locator("ol button");
      await expect(steps).toHaveCount(3);
      await expect(steps.nth(0)).toContainText("Tap Share");
      await expect(steps.nth(1)).toContainText("Choose Add to Home Screen");
      await expect(steps.nth(2)).toContainText("Tap Add");
      await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
      // Auto-advance every 3 s (no reduced motion here).
      await expect(steps.nth(1)).toHaveAttribute("aria-current", "step", { timeout: 6_000 });
      await telemetry.expect("pwa_prompt_shown", { platform: "ios", trigger: "visit2" }, { source: "client", count: 1 });

      // Picking a step stops the auto-advance; ←/→ move between steps.
      await steps.nth(0).click();
      await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
      await page.keyboard.press("ArrowRight");
      await expect(steps.nth(1)).toHaveAttribute("aria-current", "step");
      await expect(steps.nth(1)).toBeFocused();
      await page.waitForTimeout(3_500);
      await expect(steps.nth(1)).toHaveAttribute("aria-current", "step");

      await sheet.getByRole("button", { name: "Got it" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByText(TOAST_IOS)).toBeVisible();
      await telemetry.expect("pwa_install_result", { outcome: "steps_done" }, { source: "client", count: 1 });
      const stored = await storedSnooze(page);
      expect(stored.iosStepsDismissedAt).toBeGreaterThan(0);
      expect(stored.pwaInstallSnoozeUntil).toBeGreaterThan(Date.now() + SNOOZE_MS - 60_000);
    });
  });

  test.describe("iPad portrait Safari", () => {
    test.use({ ...DEVICES["ipad-portrait"] });

    test("popover at the top right under Safari's Share button; Not now → toast @state:V3iPadPPwaInstall.steps @state:V3iPadPPwaInstall.dismissed @state:V3iPadPPwaInstall.gone", async ({ page, telemetry }) => {
      test.setTimeout(180_000);
      await seedInstallState(page, { visits: 1 });
      await signInMember(page, "F");
      const pop = page.getByTestId(PROMPT);
      await expect(pop).toBeVisible({ timeout: 60_000 });
      await expect(pop).toHaveAttribute("data-platform", "ipad");
      await expect(pop).toHaveAttribute("role", "dialog");
      await expect(pop).toContainText("Share is at the top right of Safari");
      await expect(pop.locator("ol button")).toHaveCount(3);
      await settled(pop);
      const box = (await pop.boundingBox())!;
      const vp = page.viewportSize()!;
      expect(Math.abs(vp.width - box.x - box.width - 16)).toBeLessThanOrEqual(1.5);
      expect(box.y).toBeLessThan(120);
      expect(Math.abs(box.width - 380)).toBeLessThanOrEqual(1.5);
      await telemetry.expect("pwa_prompt_shown", { platform: "ipad", trigger: "visit2" }, { source: "client", count: 1 });

      await pop.getByRole("button", { name: "Not now" }).click();
      await expect(pop).toHaveCount(0);
      await expect(page.getByText(TOAST_IOS)).toBeVisible();
      await telemetry.expect("pwa_install_result", { outcome: "snoozed" }, { source: "client", count: 1 });
    });
  });
});
