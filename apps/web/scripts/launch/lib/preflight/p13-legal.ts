// P13 · Legal pages final (plan §8.1 P13, OD-16). Local: the Terms, Privacy and Cookies documents
// (apps/web/content/legal/*.ts, P11) hold no owner placeholder any more (`{ owner: … }` / `kind: "owner"` render NOTHING
// in production builds, so a placeholder left is missing legal text), the Terms carry the refund text (the
// payments decision: a 15-day money-back guarantee), and the Privacy names the payment processor from the billing
// provider's info (BILLING_PROVIDER_INFO.legalName: the processor list follows the provider, never typed). Final
// wording on next.playchess.tech: owner tick.
import { readFileSync } from "node:fs";
import path from "node:path";
import { tickParts } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const LEGAL_FILES = ["terms", "privacy", "cookies"] as const;
// The public review share (`review-share`, plan §7.10 "per owner decision P3-Q2"; P3 §11.3) publishes a member's game
// on /r/<code>: a privacy decision the launch must not leave implicit (verify-1 re-run N9). The registry keeps it off in
// production until the owner records the decision; turning it on is a PostHog change, never code.
const TICKS = [
  { id: "P13.legal-final", what: "Terms, Privacy (processors and retention), Cookies and the refund text are final on next.playchess.tech" },
  { id: "P13.review-share-decision", what: "owner decision P3-Q2 recorded: review-share stays off at launch, or goes on in PostHog production with the P3 §11.3 masking and the Privacy text covering public /r/ links" },
] as const;

export function ownerPlaceholders(src: string): number {
  return (src.match(/\{\s*owner\s*:/g) ?? []).length + (src.match(/kind\s*:\s*"owner"/g) ?? []).length;
}

export function legalParts(root: string): Part[] {
  const parts: Part[] = [];
  const counts = LEGAL_FILES.map((f) => [f, ownerPlaceholders(readFileSync(path.join(root, "apps/web/content/legal", `${f}.ts`), "utf8"))] as const);
  const open = counts.filter(([, n]) => n > 0);
  parts.push(open.length ? fail("placeholders", `owner text still missing: ${open.map(([f, n]) => `${f} ${n}`).join(", ")}`) : pass("placeholders", "none left"));
  const terms = readFileSync(path.join(root, "apps/web/content/legal/terms.ts"), "utf8");
  parts.push(/refund/i.test(terms) ? pass("refund text", "the Terms carry refund text") : fail("refund text", "the Terms have no refund text"));
  const privacy = readFileSync(path.join(root, "apps/web/content/legal/privacy.ts"), "utf8");
  parts.push(
    /BILLING_PROVIDER_INFO\.legalName/.test(privacy)
      ? pass("payment processor", "the Privacy names the processor from BILLING_PROVIDER_INFO.legalName")
      : fail("payment processor", "the Privacy does not name the payment processor from BILLING_PROVIDER_INFO.legalName"),
  );
  return parts;
}

export default defineCheck({
  id: "P13",
  title: "Legal: Terms, Privacy, Cookies and the refund text final",
  kind: "owner",
  ticks: TICKS,
  async run(ctx) {
    return result([...legalParts(ctx.root), ...tickParts(ctx, TICKS)]);
  },
});
