// The renewal rule of every plan line (fix-r7/fix-r8/fix-r9; tester F3, 975dac41). Kept apart from ./copy.ts (which
// re-exports it) so the activating pages can use it without the pricing FAQs (./activation-copy.ts). Pure; no React.

/** True when a period end is a valid date already past (`now`, ms). */
export function periodEndPassed(periodEnd: string | null | undefined, now: number = Date.now()): boolean {
  const at = periodEnd ? Date.parse(periodEnd) : NaN;
  return Number.isFinite(at) && at < now;
}

/** The renewal field of an active plan whose period end has passed: the renewal is not confirmed yet; access continues. */
export const RENEWAL_BEING_CONFIRMED = "Being confirmed";
/** A cancelling plan whose period end has passed (the profile's date field; fix-r8 A8). */
export const ENDING_NOW = "Ending now";

/**
 * The short renewal phrase of a plan line ("Monthly · renews 12 Nov", "Billed monthly · ends 12 Nov"), by the profile's
 * rule (copy.ts renewalValue, fix-r8 A8): a period end already past is never shown as one still to come — "renewal
 * being confirmed", or "ending now" when it is cancelling. Tester F3 (975dac41: "renews 22 Nov" on 24 Dec on /pricing
 * and /checkout/activating). Null without a readable end.
 */
export function renewalPhrase(
  periodEnd: string | null | undefined,
  cancelAtPeriodEnd: boolean,
  format: (iso: string) => string | null,
  now: number = Date.now(),
): string | null {
  if (!periodEnd) return null;
  if (periodEndPassed(periodEnd, now)) return cancelAtPeriodEnd ? ENDING_NOW.toLowerCase() : `renewal ${RENEWAL_BEING_CONFIRMED.toLowerCase()}`;
  const date = format(periodEnd);
  if (!date) return null;
  return `${cancelAtPeriodEnd ? "ends" : "renews"} ${date}`;
}
