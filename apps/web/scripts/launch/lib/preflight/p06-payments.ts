// P6 · Payments live mode (plan §8.1 P6), provider-neutral (decision R3): the active provider's env facts, live
// read-only checks, dashboard ticks and checkout proof (payments.ts / payments-<provider>.ts), plus two local facts: the
// preflight provider equals the env manifest's provider block, and the Vercel production names export (when given)
// holds every name the provider needs.
import { readFileSync } from "node:fs";
import path from "node:path";
import { readNameList } from "../../check-env";
import { tickParts } from "./context";
import { ACTIVE_PAYMENTS_PROVIDER, PAYMENTS_PREFLIGHT_PROVIDERS, manifestProvider, providerRequiredWebNames } from "./payments";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

const provider = PAYMENTS_PREFLIGHT_PROVIDERS[ACTIVE_PAYMENTS_PROVIDER]!;

export default defineCheck({
  id: "P6",
  title: `Payments live mode (${provider.label}): server, products, webhook, organization, review, live checkout`,
  kind: "owner",
  ticks: [...provider.ticks, provider.checkoutProof, ...provider.manualTicks],
  async run(ctx) {
    const parts: Part[] = [];
    parts.push(
      manifestProvider() === provider.id
        ? pass("provider", `${provider.id} (env manifest block and preflight agree)`)
        : fail("provider", `preflight checks ${provider.id} but ops/env/manifest.ts PAYMENTS_PROVIDER_BLOCK is ${manifestProvider()}`),
    );
    const file = ctx.inputs.vercelNames;
    if (!file) parts.push(owner("provider env names", "pass --vercel-names <names-only export> to check the provider's production names"));
    else {
      const names = readNameList(readFileSync(path.resolve(file), "utf8")).names;
      const missing = providerRequiredWebNames().filter((n) => !names.has(n));
      parts.push(missing.length ? fail("provider env names", `missing on Vercel production: ${missing.join(", ")}`) : pass("provider env names", "all present"));
    }
    parts.push(...provider.envParts(ctx));
    parts.push(...(await provider.liveParts(ctx)));
    parts.push(...tickParts(ctx, [...provider.ticks, provider.checkoutProof]));
    return result(parts);
  },
});
