// ── Provider specifics: Dodo (replaced by the Polar migration) ──────────────────────────────────────────────────────
// The one place the rehearsal touches the payment provider's own page: the hosted checkout in TEST mode on the
// `launch` preview (phase-13 plan §12.3 rehearsal-member, §5.3). Everything before (the pricing CTA) and after
// (/checkout/activating → member) is the app's provider-neutral flow. When payments move to Polar, this file is
// replaced by the Polar hosted-checkout steps; nothing else in e2e/prod changes.
import { expect, type Page } from "@playwright/test";

/** Dodo's documented test card (success). Test mode only: the rehearsal never runs against a live-mode checkout. */
export const TEST_CARD = { number: "4242 4242 4242 4242", expiry: "12/34", cvc: "123", name: "Replay Smoke" } as const;

/** Hosts the provider's hosted checkout runs on in test mode. */
export const CHECKOUT_HOSTS = /(^|\.)dodopayments\.com$/;

/** On the provider's hosted checkout page: pay with the test card and wait to be sent back to the app. */
export async function payWithTestCard(page: Page, appOrigin: string): Promise<void> {
  await page.waitForURL((u) => CHECKOUT_HOSTS.test(u.hostname), { timeout: 60_000 });
  expect(new URL(page.url()).hostname, "a test-mode checkout host").toMatch(/test/);
  const frame = page.frameLocator("iframe").first();
  const field = async (label: RegExp, value: string) => {
    const onPage = page.getByLabel(label).first();
    if (await onPage.isVisible().catch(() => false)) await onPage.fill(value);
    else await frame.getByLabel(label).first().fill(value);
  };
  await field(/card number/i, TEST_CARD.number);
  await field(/expir/i, TEST_CARD.expiry);
  await field(/cvc|cvv|security code/i, TEST_CARD.cvc);
  const name = page.getByLabel(/name on card|cardholder/i).first();
  if (await name.isVisible().catch(() => false)) await name.fill(TEST_CARD.name);
  await page.getByRole("button", { name: /pay|subscribe|start trial|complete/i }).first().click();
  await page.waitForURL((u) => u.origin === appOrigin, { timeout: 120_000 });
}
