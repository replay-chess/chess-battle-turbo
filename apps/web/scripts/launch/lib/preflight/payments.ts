// The payments seam of preflight (plan §8.1 P6; orchestrator decision R3: payments move from Dodo to Polar before
// launch, with a 15-day money-back guarantee). P6 talks only to this interface. The provider-specific items (dashboard
// ticks, the env names a provider needs) live in ONE module per provider; today `payments-dodo.ts`. The Polar migration
// adds `payments-polar.ts`, registers it in PAYMENTS_PREFLIGHT_PROVIDERS and switches ACTIVE_PAYMENTS_PROVIDER — no
// other preflight file changes. No provider API is called from preflight (no new direct provider calls: the billing
// seam WEB/lib/billing/dodo-api.ts has no catalogue or webhook listing, and a live checkout is an owner step).
import { PAYMENTS_PROVIDER_BLOCK } from "../../../../../../ops/env/manifest";
import type { TickSpec } from "./types";
import { DODO_PREFLIGHT } from "./payments-dodo";

export interface PaymentsPreflightProvider {
  /** Same id as ops/env/manifest.ts PAYMENTS_PROVIDER_BLOCK.provider. */
  id: string;
  label: string;
  /** Dashboard facts the owner confirms (ids `P6.<provider>-<slug>`). */
  ticks: readonly TickSpec[];
  /** The live checkout-creation proof (a session created, never paid) is always an owner step. */
  checkoutProof: TickSpec;
}

export const PAYMENTS_PREFLIGHT_PROVIDERS: Readonly<Record<string, PaymentsPreflightProvider>> = {
  [DODO_PREFLIGHT.id]: DODO_PREFLIGHT,
};

/** The provider production uses at launch (must equal the env manifest's provider block). */
export const ACTIVE_PAYMENTS_PROVIDER: string = DODO_PREFLIGHT.id;

/** The web's required production env names of the active provider (from the manifest's provider block). */
export function providerRequiredWebNames(): string[] {
  return PAYMENTS_PROVIDER_BLOCK.entries.filter((e) => e.requiredInProduction.includes("web")).map((e) => e.name);
}

export function manifestProvider(): string {
  return PAYMENTS_PROVIDER_BLOCK.provider;
}
