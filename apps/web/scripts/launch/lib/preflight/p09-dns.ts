// P9 · DNS and HTTPS (plan §8.1 P9, §7.8). Live: H's scripts/ops/dns.ts `get --json` reads the Cloudflare zone
// (CLOUDFLARE_DNS_TOKEN, read-only use): every §7.8 name the launch needs exists and no Vercel/Clerk record is proxied
// (dns.ts exits 1 on that); then HTTPS answers on next, ws-next, status and media (any HTTP status over a valid TLS
// connection; a TLS or connection error fails). "Answers from jacqueline.ns.cloudflare.com" is what the Cloudflare zone
// read proves for a zone whose nameservers are that pair (the nameserver pair itself: owner tick, `dig NS`).
import { livePart, tickParts, type PreflightContext } from "./context";
import { opsPart, runOpsTool } from "./ops-tools";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const REQUIRED_RECORDS = ["playchess.tech", "www.playchess.tech", "next.playchess.tech", "ws-chess.playchess.tech", "ws-next.playchess.tech", "status.playchess.tech", "media.playchess.tech", "clerk.playchess.tech", "accounts.playchess.tech", "_dmarc.playchess.tech", "_vercel.playchess.tech"] as const;
export const HTTPS_PROBES = ["https://next.playchess.tech/", "https://ws-next.playchess.tech/ready", "https://status.playchess.tech/", "https://media.playchess.tech/"] as const;
const TICKS = [{ id: "P9.nameservers", what: "`dig NS playchess.tech` shows only jacqueline.ns.cloudflare.com and jimmy.ns.cloudflare.com" }] as const;

export function judgeRecords(json: unknown): Part {
  const recs = ((json as { records?: { name?: string }[] } | null)?.records ?? []).map((r) => (r.name ?? "").toLowerCase());
  const missing = REQUIRED_RECORDS.filter((n) => !recs.includes(n));
  return missing.length ? fail("records", `missing: ${missing.join(", ")}`) : pass("records", `${REQUIRED_RECORDS.length} required names present`);
}

export default defineCheck({
  id: "P9",
  title: "DNS records (Cloudflare zone, none proxied wrongly) and HTTPS on next, ws-next, status, media",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts: Part[] = [];
    parts.push(
      ...(await livePart("zone", async () => {
        const r = await runOpsTool(ctx, "scripts/ops/dns.ts", ["get", "--json"], "api.cloudflare.com");
        if (r.code !== 0 && r.code !== 1) return opsPart("zone", r);
        let json: unknown = null;
        try {
          json = JSON.parse(r.out.join("\n"));
        } catch {
          return fail("zone", "dns.ts get --json printed no JSON");
        }
        const proxied = (json as { violations?: string[] }).violations ?? [];
        return [judgeRecords(json), proxied.length ? fail("dns only", `proxied Vercel/Clerk records: ${proxied.length}`) : pass("dns only", "no Vercel/Clerk record proxied")];
      })),
    );
    for (const url of HTTPS_PROBES) {
      const host = new URL(url).host;
      parts.push(
        ...(await livePart(`https ${host}`, async () => {
          const r = await ctx.http(url, { label: host });
          return pass(`https ${host}`, `HTTP ${r.status}`);
        })),
      );
    }
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
