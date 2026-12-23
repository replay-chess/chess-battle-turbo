// P12 · Email sending domain (plan §8.1 P12). Live: Resend's `GET /domains` (RESEND_API_KEY, read) shows
// playchess.tech verified. The deliverability proof (a test email to the owner passing SPF, DKIM and DMARC in Gmail's
// "Show original") is an owner tick.
import { livePart, needEnv, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result } from "./types";

export const RESEND_DOMAINS_URL = "https://api.resend.com/domains";
const TICKS = [{ id: "P12.test-email", what: "a test email to the owner's inbox passes SPF, DKIM and DMARC (Gmail: Show original)" }] as const;

export function judgeResend(json: unknown) {
  const rows = ((json as { data?: { name?: string; status?: string }[] } | null)?.data ?? []).filter((d) => d.name === "playchess.tech");
  if (rows.length === 0) return fail("domain", "playchess.tech is not a Resend domain");
  return rows.some((d) => d.status === "verified") ? pass("domain", "playchess.tech verified") : fail("domain", `playchess.tech status ${rows.map((d) => d.status).join(", ")}`);
}

export default defineCheck({
  id: "P12",
  title: "Resend: playchess.tech verified; SPF, DKIM, DMARC pass",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts = await livePart("domain", async () => {
      const key = needEnv(ctx, "RESEND_API_KEY");
      const r = await ctx.http(RESEND_DOMAINS_URL, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, label: "Resend" });
      if (r.status !== 200) return fail("domain", `Resend answered HTTP ${r.status}`);
      return judgeResend(r.json);
    });
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
