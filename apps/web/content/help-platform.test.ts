// GET /api/help (native 11 B14): the same questions on every platform; a store app's readers get no price, no web
// checkout and no payment provider, and the store that charges them is the one named.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HelpData, HelpPlatform } from "@repo/contracts/http/help";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { HELP_ANSWERS, HELP_POPULAR, HELP_TOPICS } from "./help";
import { helpFor } from "./help-platform";

const by = (data: HelpData, id: string) => data.answers.find((a) => a.id === id)!;

describe("helpFor(platform)", () => {
  it("every platform is a valid HelpData with the web's topics and questions, in the web's order", () => {
    for (const platform of HelpPlatform.options) {
      const data = helpFor(platform);
      assert.deepEqual(HelpData.parse(data), data, platform);
      assert.equal(data.platform, platform);
      assert.deepEqual(data.topics.map((t) => t.id), HELP_TOPICS.map((t) => t.id));
      assert.deepEqual(data.answers.map((a) => [a.id, a.topic, a.q]), HELP_ANSWERS.map((a) => [a.id, a.topic, a.q]));
    }
  });

  it("web: content/help.ts as it is", () => {
    const data = helpFor("web");
    assert.deepEqual(data.answers, HELP_ANSWERS.map((a) => ({ id: a.id, topic: a.topic, q: a.q, a: a.a, links: (a.links ?? []).map((l) => ({ ...l })) })));
    assert.deepEqual(data.popular.map((p) => p.id), HELP_POPULAR.map((p) => p.id));
  });

  it("ios and android: no price, no link to /pricing, no payment provider; only their own store is named", () => {
    const prices = [BILLING_PLANS.monthly.priceCents, BILLING_PLANS.yearly.priceCents, LIFETIME_PRODUCT.priceCents].map((c) => formatPrice(c));
    for (const [platform, own, other] of [["ios", "App Store", "Google Play"], ["android", "Google Play", "App Store"]] as const) {
      const data = helpFor(platform);
      const text = JSON.stringify(data);
      for (const price of prices) assert.ok(!text.includes(price), `${platform} shows ${price}`);
      assert.doesNotMatch(text, /[$€£₹]\s?\d/, platform);
      assert.ok(!text.includes("/pricing"), platform);
      assert.ok(!text.includes(BILLING_PROVIDER_INFO.displayName), platform);
      assert.ok(text.includes(own), platform);
      assert.ok(!text.includes(other), `${platform} names ${other}`);
      for (const id of ["how-do-i-cancel", "who-processes-payments", "how-much", "delete-account"]) assert.ok(by(data, id).a.includes(own) || id === "how-much", `${platform} ${id}`);
    }
  });

  it("deleting an account: the web's answer says the membership ends with it; a store subscription must be cancelled first", () => {
    assert.match(by(helpFor("web"), "delete-account").a, /cancels an active membership at once/);
    assert.match(by(helpFor("ios"), "delete-account").a, /not stopped by it: cancel that first/);
  });

  it("does not touch the shared content (a caller may change what it got)", () => {
    const one = helpFor("ios");
    one.answers[0]!.links.push({ label: "x", href: "/x" });
    one.topics[0]!.name = "x";
    assert.notEqual(helpFor("ios").topics[0]!.name, "x");
    assert.notEqual(HELP_TOPICS[0]!.name, "x");
  });
});
