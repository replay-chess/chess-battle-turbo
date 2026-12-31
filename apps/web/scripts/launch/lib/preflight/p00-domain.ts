// P0 · Domain (plan §8.1 P0, D21; HARD BLOCKER). RDAP for playchess.tech: expiry ≥ launch day + 730 d (D21, §1 row 9
// and §15: "renewed ≥ 2 years"; it read 365 d before verify-1 plan-completeness F13) and status
// `client transfer prohibited` (registrar lock); the owner ticks auto-renew on and 2FA on the registrar account
// (the registrar is named in the gitignored CLAUDE.local.md, never in the repository: OD-13).
// RDAP is read through rdap.org (plan §7.8), which redirects to the registry's server: every hop's host must be listed in
// LAUNCH_ALLOWED_HOSTS (e.g. `rdap.org,rdap.centralnic.com`).
import { livePart, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const DOMAIN = "playchess.tech";
export const RDAP_URL = `https://rdap.org/domain/${DOMAIN}`;
export const MIN_DAYS_AFTER_LAUNCH = 730;
const MAX_REDIRECTS = 3;
const TICKS = [
  { id: "P0.registrar-auto-renew", what: "registrar: auto-renew ON for playchess.tech" },
  { id: "P0.registrar-2fa", what: "registrar account: 2FA ON" },
] as const;

interface RdapDomain {
  status?: string[];
  events?: { eventAction?: string; eventDate?: string }[];
}

export async function readRdap(ctx: PreflightContext): Promise<RdapDomain> {
  let url = RDAP_URL;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await ctx.http(url, { headers: { accept: "application/rdap+json, application/json" }, label: "RDAP" });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get("location");
      if (!loc) throw new Error(`RDAP redirect without a location (HTTP ${r.status})`);
      url = new URL(loc, url).toString();
      continue;
    }
    if (r.status !== 200 || typeof r.json !== "object" || r.json === null) throw new Error(`RDAP answered HTTP ${r.status}`);
    return r.json as RdapDomain;
  }
  throw new Error(`RDAP: more than ${MAX_REDIRECTS} redirects`);
}

export function judgeRdap(d: RdapDomain, launchDate: Date): Part[] {
  const parts: Part[] = [];
  const exp = d.events?.find((e) => e.eventAction === "expiration")?.eventDate;
  const expiry = exp ? new Date(exp) : null;
  const need = new Date(launchDate.getTime() + MIN_DAYS_AFTER_LAUNCH * 86_400_000);
  if (!expiry || Number.isNaN(expiry.getTime())) parts.push(fail("expiry", "RDAP shows no expiration event"));
  else if (expiry < need) parts.push(fail("expiry", `expires ${expiry.toISOString().slice(0, 10)}, needs ≥ ${need.toISOString().slice(0, 10)} (launch + ${MIN_DAYS_AFTER_LAUNCH} d): renew first`));
  else parts.push(pass("expiry", `expires ${expiry.toISOString().slice(0, 10)}`));
  const statuses = (d.status ?? []).map((s) => s.toLowerCase());
  if (statuses.includes("client transfer prohibited")) parts.push(pass("registrar lock", "client transfer prohibited"));
  else parts.push(fail("registrar lock", `status is [${statuses.join(", ") || "none"}], needs "client transfer prohibited"`));
  return parts;
}

export default defineCheck({
  id: "P0",
  title: "Domain playchess.tech: expiry, registrar lock, auto-renew, 2FA",
  kind: "live",
  hardBlocker: true,
  ticks: TICKS,
  async run(ctx) {
    const parts = await livePart("rdap", async () => judgeRdap(await readRdap(ctx), ctx.inputs.launchDate));
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
