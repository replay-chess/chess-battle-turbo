// P8 · Edge Config and the consent bar (plan §8.1 P8; P11 D15). The Edge Config store `replay-ops` connected to the
// production project with `{ notice, flags: { auth_custom_flows: true } }` is a dashboard fact (owner tick); the names
// half is local when the owner passes the Vercel production names export: EDGE_CONFIG, NEXT_PUBLIC_CONSENT_BAR and the
// four deploy switches the launch depends on (NEXT_PUBLIC_PUBLIC_V3, NEXT_PUBLIC_PWA_V3, NEXT_PUBLIC_LAUNCH_EDGE and P8's
// LEARN_PUBLIC_V3, which decides the catalogue's slug 308s; verify-1 re-run N1) must be set there; their VALUES (`on`) are confirmed by the ticks, never read here (verify-1 plan-completeness F1), and
// proven after the deploy by the @prod-smoke rows (tombstone 410s, the custom worker's legacy eviction, the v3 hero).
import { readFileSync } from "node:fs";
import path from "node:path";
import { readNameList } from "../../check-env";
import { tickParts } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

const TICKS = [
  { id: "P8.edge-config", what: "Edge Config store replay-ops connected to replay-chess (production) with { notice, flags: { auth_custom_flows: true } }" },
  { id: "P8.consent-bar-on", what: "NEXT_PUBLIC_CONSENT_BAR=on in the Vercel production env" },
  { id: "P8.public-v3-on", what: "NEXT_PUBLIC_PUBLIC_V3=on in the Vercel production env (the v3 marketing site)" },
  { id: "P8.pwa-v3-on", what: "NEXT_PUBLIC_PWA_V3=on in the Vercel production env (the v3 service worker with the legacy eviction)" },
  { id: "P8.launch-edge-on", what: "NEXT_PUBLIC_LAUNCH_EDGE=on in the Vercel production env and on the launch preview (tombstones, gate, rollout)" },
  { id: "P8.learn-public-v3-on", what: "LEARN_PUBLIC_V3=on in the Vercel production env and on the launch preview (the public catalogue, uuid/cuid → slug 308s, /try → /legends/positions)" },
] as const;
export const P8_NAMES = ["EDGE_CONFIG", "NEXT_PUBLIC_CONSENT_BAR", "NEXT_PUBLIC_PUBLIC_V3", "NEXT_PUBLIC_PWA_V3", "NEXT_PUBLIC_LAUNCH_EDGE", "LEARN_PUBLIC_V3"] as const;

export default defineCheck({
  id: "P8",
  title: "Edge Config replay-ops connected; consent bar and the launch deploy switches on in production",
  kind: "owner",
  ticks: TICKS,
  async run(ctx) {
    const parts: Part[] = [];
    if (!ctx.inputs.vercelNames) parts.push(owner("names", "pass --vercel-names <names-only export>"));
    else {
      const names = readNameList(readFileSync(path.resolve(ctx.inputs.vercelNames), "utf8")).names;
      const missing = P8_NAMES.filter((n) => !names.has(n));
      parts.push(missing.length ? fail("names", `missing on Vercel production: ${missing.join(", ")}`) : pass("names", P8_NAMES.join(", ")));
    }
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
