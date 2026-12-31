// /llms.txt (FIX-1, verify-1 plan M6): the switch-off text is today's file; the v3 text carries the catalogue prices.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import { priceLabel } from "@/lib/billing/activation-copy";
import { LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { LLMS_LEGACY, LLMS_V3 } from "./llms";

describe("/llms.txt text", () => {
  // The public/llms.txt it replaced (b5ad278), byte for byte except the billing line, which names the current billing
  // provider since the provider move: the hash is taken with that line's link normalised to a placeholder.
  it("switch off: the public/llms.txt it replaced, with the billing line naming the current provider", () => {
    const billing = /- \[[^\]]+\]\([^)]+\): Subscription billing and payments/;
    assert.ok(LLMS_LEGACY.includes(`- [${BILLING_PROVIDER_INFO.displayName}](${BILLING_PROVIDER_INFO.website}/): Subscription billing and payments`));
    const normalised = LLMS_LEGACY.replace(billing, "- [X](https://x/): Subscription billing and payments");
    assert.equal(createHash("sha256").update(normalised).digest("hex"), "bb03ad60546e1b5b8d5d04b7bc91f62618d68b528084b43afdcfa8241f71f8f4");
  });

  it("switch on: coaching positioning, catalogue prices and trial, no API docs, no vendor or model names", () => {
    assert.match(LLMS_V3, /^# ReplayChess\n/);
    assert.ok(LLMS_V3.includes(`${priceLabel("month").price} a month or ${priceLabel("year").price} a year, with a ${TRIAL_DAYS}-day free trial`));
    assert.ok(LLMS_V3.includes(`or ${formatPrice(LIFETIME_PRODUCT.priceCents)} once for lifetime access`));
    assert.ok(!LLMS_V3.includes("/docs/api"), "the API docs page is gone in v3");
    assert.ok(!/replay iconic positions/i.test(LLMS_V3));
    assert.ok(!LLMS_V3.includes(BILLING_PROVIDER_INFO.displayName));
    assert.ok(!/\b(OpenRouter|Anthropic|Claude|OpenAI|GPT)\b/.test(LLMS_V3));
    // fix-r22 B: the links use the public origin (NEXT_PUBLIC_SITE_URL; www.playchess.tech without it).
    for (const line of LLMS_V3.split("\n").filter((l) => l.startsWith("- ["))) assert.match(line, /\]\(https:\/\/www\.playchess\.tech\/[a-z-]*\)/, line);
    assert.ok(!LLMS_V3.includes("shatranj"), "never the redirecting domain");
  });

  it("the route file replaced the public file (a public file and a route cannot share a path)", () => {
    assert.throws(() => readFileSync(new URL("../public/llms.txt", import.meta.url)));
  });
});
