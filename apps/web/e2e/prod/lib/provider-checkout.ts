// ── Provider specifics: the billing provider's hosted checkout ─────────────────────────────────────────────────────
// The one place the rehearsal touches the payment provider's own page: the hosted checkout in its SANDBOX on the
// `launch` preview (phase-13 plan §12.3 rehearsal-member, §5.3). Everything before (the pricing CTA) and after
// (/checkout/activating → member) is the app's provider-neutral flow. The page's fields are the ones the sandbox matrix
// meets on the real sandbox (e2e/specs/billing/sandbox-matrix.spec.ts): the email (prefilled and possibly locked), the
// card number, expiry and CVC (inside the provider's card iframe), the cardholder name, the billing-address Country
// combobox, and one submit button ("Subscribe now", "Start trial" or "Pay").
import { expect, type Frame, type Locator, type Page } from "@playwright/test";

/** The sandbox's test card (success). Sandbox only: the rehearsal never runs against a live checkout. */
export const TEST_CARD = { number: "4242 4242 4242 4242", expiry: "12 / 34", cvc: "123", name: "Replay Smoke" } as const;

/** The provider's sandbox serves its pages from a `sandbox.` host; anything else is a live checkout and is refused. */
export const SANDBOX_CHECKOUT_HOST = /^sandbox\./;

/** A field by label or placeholder on the page or in any of its frames (the card fields live in an iframe). */
async function field(page: Page, name: RegExp, tries = 30): Promise<Locator | null> {
  for (let attempt = 0; attempt < tries; attempt++) {
    const scopes: (Page | Frame)[] = [page, ...page.frames()];
    for (const scope of scopes) {
      for (const loc of [scope.getByLabel(name), scope.getByPlaceholder(name)]) {
        if ((await loc.count()) > 0 && (await loc.first().isVisible().catch(() => false))) return loc.first();
      }
    }
    await page.waitForTimeout(1_000);
  }
  return null;
}

async function mustFill(page: Page, name: RegExp, value: string): Promise<void> {
  const loc = await field(page, name);
  if (!loc) throw new Error(`hosted checkout: no field matching ${name}`);
  await loc.fill(value);
}

/** Fills an empty, editable field (a prefilled email may be locked: it is left as it is). */
async function fillIfEmpty(page: Page, name: RegExp, value: string | undefined, tries = 5): Promise<boolean> {
  const loc = await field(page, name, tries);
  if (!loc || (await loc.inputValue().catch(() => "")) || !(await loc.isEditable().catch(() => false))) return false;
  if (!value) throw new Error(`hosted checkout: ${name} is empty and editable; set PROD_SMOKE_BUYER_EMAIL (an address on a real domain)`);
  await loc.fill(value);
  return true;
}

/** On the provider's hosted checkout page: pay with the test card and wait to be sent back to the app. */
export async function payWithTestCard(page: Page, appOrigin: string): Promise<void> {
  await page.waitForURL((u) => u.origin !== appOrigin, { timeout: 60_000 });
  expect(new URL(page.url()).hostname, "a sandbox checkout host (never a live checkout)").toMatch(SANDBOX_CHECKOUT_HOST);
  await fillIfEmpty(page, /^email$|email address/i, process.env.PROD_SMOKE_BUYER_EMAIL);
  await mustFill(page, /card number/i, TEST_CARD.number);
  await mustFill(page, /expir|MM ?\/ ?YY/i, TEST_CARD.expiry);
  await mustFill(page, /cvc|cvv|security code/i, TEST_CARD.cvc);
  await fillIfEmpty(page, /cardholder|name on card|full name|billing name/i, TEST_CARD.name);
  // Billing country (required; outside the US no street address is asked). The picker is a combobox without an
  // accessible name whose text reads "Country". Germany: VAT is included in the price.
  const country = page.getByRole("combobox").filter({ hasText: /^Country$/ }).first();
  if (await country.isVisible().catch(() => false)) {
    await country.click();
    await page.getByRole("listbox").getByRole("option", { name: "Germany", exact: true }).click({ timeout: 15_000 });
  }
  await page.getByRole("button", { name: /^(subscribe now|start trial|pay|subscribe|confirm|buy)/i }).first().click();
  await page.waitForURL((u) => u.origin === appOrigin, { timeout: 120_000 });
}
