// Polar's static facts (client-safe; no env, no network). Re-exported as BILLING_PROVIDER_INFO by ../info.ts.
// pricesIncludeTax: the setup script creates every price with tax_behavior "inclusive" and the runbook sets the
// organization's default_tax_behavior to "inclusive", so the US$5.00 shown is what Polar charges in every country
// (Polar's "location" default would add tax on top in the US, Canada and India: polar-api-notes §12).
import type { ProviderInfo } from "../types";

export const POLAR_INFO: ProviderInfo = {
  id: "polar",
  displayName: "Polar",
  legalName: "Polar Software, Inc.",
  website: "https://polar.sh",
  merchantOfRecord: true,
  pricesIncludeTax: true,
};

/** The Polar API version every request and the webhook endpoint are pinned to (polar-api-notes §1). */
export const POLAR_API_VERSION = "2027-01";
