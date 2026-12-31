// The billing provider's static facts (name, legal entity, merchant-of-record, tax display), safe for client and
// server code: copy reads them from here and never names the provider itself. One of the two registry files that pick
// the adapter (with ./index.ts); changing provider changes this import only.
import type { ProviderInfo } from "./types";
import { POLAR_INFO } from "./polar/info";

export const BILLING_PROVIDER_INFO: ProviderInfo = POLAR_INFO;
