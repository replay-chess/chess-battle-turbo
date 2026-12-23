// The payments seam of preflight (plan §8.1 P6; orchestrator decision R3: the billing provider move, with a 15-day
// money-back guarantee; DESIGN.md). P6 talks only to this interface. The provider-specific items (dashboard
// ticks, its env and live reads) live in ONE module per provider, registered below (the registry line is the only
// place that names it). Live reads are read-only and go through preflight's guarded ctx.http.
import { PAYMENTS_PROVIDER_BLOCK } from "../../../../../../ops/env/manifest";
import type { PreflightContext } from "./context";
// The registry line: the active provider's preflight module.
import { POLAR_PREFLIGHT as ACTIVE_PROVIDER } from "./payments-polar";
import type { Part, TickSpec } from "./types";

export interface PaymentsPreflightProvider {
  /** Same id as ops/env/manifest.ts PAYMENTS_PROVIDER_BLOCK.provider. */
  id: string;
  label: string;
  /** Dashboard facts the owner confirms (ids `P6.<provider>-<slug>`), always required. */
  ticks: readonly TickSpec[];
  /** Ticks read only as the manual fallback of a live part that cannot run (listed by --list-ticks). */
  manualTicks: readonly TickSpec[];
  /** The live checkout-creation proof (a session created, never paid) is always an owner step. */
  checkoutProof: TickSpec;
  /** Facts of the launch shell's env (no network; values are never printed). */
  envParts(ctx: PreflightContext): Part[];
  /** The provider's live read-only checks (behind LAUNCH_LIVE_READS and LAUNCH_ALLOWED_HOSTS). */
  liveParts(ctx: PreflightContext): Promise<Part[]>;
}

export const PAYMENTS_PREFLIGHT_PROVIDERS: Readonly<Record<string, PaymentsPreflightProvider>> = {
  [ACTIVE_PROVIDER.id]: ACTIVE_PROVIDER,
};

/** The provider production uses at launch (must equal the env manifest's provider block). */
export const ACTIVE_PAYMENTS_PROVIDER: string = ACTIVE_PROVIDER.id;

/** The web's required production env names of the active provider (from the manifest's provider block). */
export function providerRequiredWebNames(): string[] {
  return PAYMENTS_PROVIDER_BLOCK.entries.filter((e) => e.requiredInProduction.includes("web")).map((e) => e.name);
}

export function manifestProvider(): string {
  return PAYMENTS_PROVIDER_BLOCK.provider;
}
