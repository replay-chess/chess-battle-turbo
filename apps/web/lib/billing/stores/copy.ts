// What the web pages say about a membership the App Store or Google Play bills. We know neither the price nor the card, and
// cannot change anything: the pages say who bills it and link to that store's own subscription page. Client-safe.
import { STORE_IN_SENTENCE, STORE_MANAGE_URLS, STORE_NAMES } from "@repo/contracts/http/billing.plain";
import type { StoreId } from "./ids";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type StoreBillingCopy = {
  name: string;
  /** "the App Store" / "Google Play". */
  inSentence: string;
  href: string;
  /** Link label. */
  manage: string;
  billedBy: string;
  /** The billing card and the legacy sections: where the card, the receipts and the cancel button are. */
  details: string;
  /** One sentence for a failed renewal. */
  paymentFailed: string;
  /** Account deletion (native 11 B9: the same words as the apps). */
  deletion: { strong: string; note: string };
};

export function storeBillingCopy(store: StoreId): StoreBillingCopy {
  const inSentence = STORE_IN_SENTENCE[store];
  return {
    name: STORE_NAMES[store],
    inSentence,
    href: STORE_MANAGE_URLS[store],
    manage: store === "app_store" ? "Manage in the App Store" : "Manage on Google Play",
    billedBy: `Billed by ${inSentence}`,
    details: `This membership is billed by ${inSentence}. Your payment method and receipts are there, and you change or cancel the plan there.`,
    paymentFailed: `${capital(inSentence)} couldn't take your last payment.`,
    deletion: { strong: `Your membership is billed by ${inSentence}.`, note: "Deleting your account does not cancel it. Cancel it there first." },
  };
}

/** The shell's payment banner for a store membership; `ended`: access is over while the store still tries to collect. */
export function storePaymentBanner(store: StoreId, ended: boolean, dateLabel: string | null): string {
  const { paymentFailed, inSentence } = storeBillingCopy(store);
  const access = ended ? " Your membership is on hold." : dateLabel ? ` You keep access until ${dateLabel}.` : "";
  return `${paymentFailed}${access} Update your payment method in ${inSentence}.`;
}
