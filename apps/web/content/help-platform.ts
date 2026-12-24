// The help content by platform (native 11 B14). The web's answers (content/help.ts) are the base. A membership bought in
// an app is charged, cancelled and refunded by that store, so the App Store and Google Play readers get other billing
// answers: no price (the store shows its own, in the reader's currency), no web checkout, no link to /pricing.
import type { HelpData, HelpPlatform } from "@repo/contracts/http/help";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { HELP_ANSWERS, HELP_POPULAR, HELP_TOPICS, type HelpAnswer } from "./help";

type Store = { name: string; account: string; cancelAt: string; refunds: string };

const STORES: Record<Exclude<HelpPlatform, "web">, Store> = {
  ios: {
    name: "the App Store",
    account: "Apple Account",
    cancelAt: "in Settings · your name · Subscriptions on your iPhone or iPad",
    refunds: "Apple decides on refunds for App Store purchases: ask at reportaproblem.apple.com.",
  },
  android: {
    name: "Google Play",
    account: "Google Account",
    cancelAt: "in the Google Play app under Payments & subscriptions",
    refunds: "Google Play handles refunds for its purchases: ask from your Google Play order history.",
  },
};

const WEB_MEMBERSHIP = "Settings · Membership";

/** The answers that differ in a store app. Links replace the web's (an empty list drops them). */
function storeAnswers(s: Store): Readonly<Record<string, Pick<HelpAnswer, "a"> & { links?: HelpAnswer["links"] }>> {
  const Name = s.name[0]!.toUpperCase() + s.name.slice(1);
  return {
    "free-trial": {
      a: `Yes, ${TRIAL_DAYS} days, once per person. ${Name} charges your ${s.account} when the trial ends unless you cancel at least a day before. There is no free plan.`,
      links: [],
    },
    "how-do-i-cancel": {
      a: `If you subscribed in the app, cancel ${s.cancelAt}. If you subscribed on our website, cancel in ${WEB_MEMBERSHIP}. Cancel during the trial and you are not charged; after it, you keep access until the end of the paid period. ${s.refunds} Lifetime access has nothing to cancel.`,
    },
    "payment-failed": {
      a: `Not straight away. You keep access until the end of the paid period. If you subscribed in the app, update the payment method of your ${s.account}.`,
    },
    "who-processes-payments": {
      a: `${Name} takes payments made in the app and charges your ${s.account}. We never see your card number.`,
    },
    "how-much": {
      a: `Monthly, yearly and lifetime access are listed with their prices in ${WEB_MEMBERSHIP}. ${Name} shows the exact amount in your currency before you confirm.`,
      links: [],
    },
    "switch-plans": {
      a: `Yes. If you subscribed in the app, change the plan ${s.cancelAt}; ${s.name} shows when the change applies and what you pay. Lifetime access is a one-time purchase and does not end a subscription, so cancel the subscription as well.`,
    },
    "delete-account": {
      a: `Settings · Account · Delete account. It cancels a membership you bought on our website. A subscription bought through ${s.name} is not stopped by it: cancel that first ${s.cancelAt}.`,
    },
    "sign-out": { a: "Use Sign out in Settings · Account." },
  };
}

/** The whole help center for one platform. */
export function helpFor(platform: HelpPlatform): HelpData {
  const swaps = platform === "web" ? {} : storeAnswers(STORES[platform]);
  return {
    platform,
    topics: HELP_TOPICS.map((t) => ({ ...t })),
    answers: HELP_ANSWERS.map((answer) => {
      const swap = swaps[answer.id];
      const links = swap?.links ?? answer.links ?? [];
      return { id: answer.id, topic: answer.topic, q: answer.q, a: swap?.a ?? answer.a, links: links.map((l) => ({ ...l })) };
    }),
    // "What's Included" is the pricing page: the web's prices and checkout stay out of a store app.
    popular: HELP_POPULAR.filter((p) => platform === "web" || p.href !== "/pricing").map((p) => ({ ...p })),
  };
}
