// The real payment provider's hosted checkout, SANDBOX (phase-04 plan §12.4; owner test §1.1; DESIGN "Activation").
// @p4 @provider-hosted
//
// Runs only with PROVIDER_HOSTED=1 (every other run leaves it out: playwright.config.ts grepInvert), in one of two ways:
//   - nightly's `provider-hosted` job / a local run: the local web talks to the provider's sandbox (playwright.config.ts
//     providerSandboxEnv: the POLAR_SANDBOX_* values instead of the fake). The sandbox cannot call a localhost webhook,
//     so the activation completes through the server's own read of the checkout (DESIGN "Activation").
//   - E2E_BASE_URL=https://… (a deployed sandbox site): its webhook endpoint receives the real events.
// Never live mode: the adapter refuses a production server outside a production app.
//
// Persona `onboarding-plan` (at Plan, the trial available) → Start trial → the provider's hosted checkout (another
// origin) → the sandbox test card 4242 4242 4242 4242 → back on /onboarding/activating?…&checkout_id=… → `success`
// → Continue → Done.
import type { Frame, Locator, Page } from "@playwright/test";
import { DEVICES, clickReady, expect, expectStep, gotoStep, stage, test } from "../onboarding/_lib/p04";

test.describe.configure({ mode: "serial", retries: 2 });
test.use(DEVICES["desktop-1440"]);

const BASE = process.env.E2E_BASE_URL ?? "";
const REMOTE = /^https:\/\//.test(BASE);
const SANDBOX_LOCAL = !!process.env.POLAR_SANDBOX_ACCESS_TOKEN;

/** The first visible match of `name` (a label or placeholder) on the page or in any of its frames (card fields). */
async function field(page: Page, name: RegExp): Promise<Locator> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const scopes: (Page | Frame)[] = [page, ...page.frames()];
    for (const scope of scopes) {
      for (const loc of [scope.getByLabel(name), scope.getByPlaceholder(name)]) {
        if ((await loc.count()) > 0 && (await loc.first().isVisible())) return loc.first();
      }
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error(`hosted checkout: no field matching ${name}`);
}

async function fillIfPresent(page: Page, name: RegExp, value: string): Promise<void> {
  const loc = await field(page, name).catch(() => null);
  if (loc && !(await loc.inputValue().catch(() => ""))) await loc.fill(value);
}

test(
  "the provider's sandbox hosted checkout with 4242 activates the trial",
  { tag: ["@p4", "@provider-hosted"] },
  async ({ page, leasePersona }) => {
    test.skip(process.env.PROVIDER_HOSTED !== "1" || (!REMOTE && !SANDBOX_LOCAL), "PROVIDER_HOSTED=1 with a sandbox site (E2E_BASE_URL=https://…) or POLAR_SANDBOX_* in the env");
    test.setTimeout(300_000);
    await leasePersona("onboarding-plan");
    await gotoStep(page, "plan");
    await expectStep(page, "plan");
    const appOrigin = new URL(page.url()).origin;
    await clickReady(page, "onb-start-checkout");
    await page.waitForURL((url) => url.origin !== appOrigin, { timeout: 60_000 });

    await (await field(page, /card number/i)).fill("4242 4242 4242 4242");
    await (await field(page, /expir|MM ?\/ ?YY/i)).fill("12 / 34");
    await (await field(page, /cvc|cvv|security code/i)).fill("123");
    await fillIfPresent(page, /cardholder|name on card|full name|billing name/i, "Replay Chess E2E");
    await fillIfPresent(page, /zip|postal/i, "10001");
    await page.getByRole("button", { name: /pay|subscribe|start trial|confirm/i }).first().click();

    await page.waitForURL(/\/onboarding\/activating\?/, { timeout: 120_000 });
    expect(new URL(page.url()).searchParams.get("checkout_id"), "the provider substituted its checkout id").toMatch(/^[0-9a-f-]{36}$/);
    await expect(stage(page, "activating")).toHaveAttribute("data-state", "success", { timeout: 120_000 });
    await clickReady(page, "onb-activating-continue");
    await expectStep(page, "done");
  },
);
