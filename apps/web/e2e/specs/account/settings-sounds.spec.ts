// Settings › Sounds and voice (phase-10 plan §4.8, §12.5 settings-sounds): with the browser holding audio back until
// a gesture (`--autoplay-policy=document-user-activation-required`) the page shows `autoplay_blocked` ("Turn sound on",
// tests disabled); the click resumes the shared AudioContext and enables the tests; volume 0 → the row summary
// "Muted" and the silent-test note. Data: pool user leased to `p10-profile`.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, openSettings } from "./_settings";

const test = mergeTests(authTest, leaseTest);
test.use({ launchOptions: { args: ["--autoplay-policy=document-user-activation-required"] } });

// Leases a persona other spec files lease too (fixtures/users.test.ts: serial mode in all of them).
test.describe.configure({ mode: "serial" });

test.describe("settings sounds", { tag: [P10, "@state:V4SettingsSounds.autoplay_blocked", "@state:V4SettingsSounds.muted"] }, () => {
  test("autoplay blocked → Turn sound on → tests; volume 0 → Muted", async ({ page: signInPage, leasePersona, browserName }) => {
    test.skip(browserName !== "chromium", "the autoplay switch is a Chromium flag");
    test.setTimeout(150_000);
    const me = await leasePersona("p10-profile");
    await signIn(signInPage, me.email, "", { landing: "/settings/sounds" });
    // Playwright's headless Chromium (headless shell) starts every AudioContext "running" whatever the autoplay flag
    // (probed: `new AudioContext().state` is "running" with --autoplay-policy=document-user-activation-required), so
    // the browser's hold is reproduced the way a holding browser behaves: a context created by the page starts
    // suspended until the page resumes it from a click. The flag above still applies where the browser honours it.
    // A new tab, so no sign-in gesture carries over ("sticky activation before navigation" within one tab).
    await signInPage.context().addInitScript(() => {
      const Native = window.AudioContext;
      if (!Native) return;
      class HeldAudioContext extends Native {
        constructor(options?: AudioContextOptions) {
          super(options);
          void this.suspend();
        }
      }
      window.AudioContext = HeldAudioContext;
    });
    const page = await signInPage.context().newPage();
    await signInPage.close();
    await openSettings(page, "/settings/sounds");
    await expect(page.getByTestId("sounds-state")).toHaveAttribute("data-state", "autoplay_blocked", { timeout: 15_000 });
    await expect(page.getByTestId("sound-test-move")).toBeDisabled();
    await page.getByTestId("sound-turn-on").click();
    await expect(page.getByTestId("sounds-state")).toHaveAttribute("data-state", "default", { timeout: 10_000 });
    await expect(page.getByTestId("sound-test-move")).toBeEnabled();
    await page.getByTestId("sound-test-move").click();
    await expect(page.getByTestId("sound-note")).toContainText(/Playing at \d+%|Tap a sound/);

    await page.getByTestId("sound-volume").fill("0");
    await expect(page.getByTestId("settings-summary-sounds")).toHaveText("Muted");
    await expect(page.getByTestId("sounds-state")).toHaveAttribute("data-state", "muted");
    await expect(page.getByTestId("sound-note")).toHaveText("Master volume is off, so tests are silent.");
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 10_000 });
  });
});
