// Terms of Service (phase-11 plan S10, Q5, Q6; interface check R0.7, R0.11, R0.12). A draft that states only what the
// product does (prices, trial, lifetime, refunds, fair use, cancellation): every number comes from its one source
// (lib/billing, COACH_LIMITS). Clauses only counsel can write (the legal entity, liability, governing law, dates) are
// OwnerContent placeholders, which render nothing in production builds; the owner action lists them. The payment
// provider (merchant of record) is named only through BILLING_PROVIDER_INFO, never typed here.
import { COACH_LIMITS } from "@/lib/billing/coach-limits";
import { MONEY_BACK_DAYS, PRICES_TAX_LINE, SUPPORT_EMAIL, fairUseSummary } from "@/lib/billing/copy";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import type { LegalDoc } from "./types";

const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY = formatPrice(BILLING_PLANS.yearly.priceCents);
const LIFETIME = formatPrice(LIFETIME_PRODUCT.priceCents);
const PROVIDER = BILLING_PROVIDER_INFO.displayName;
const MAIL = { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` };

export const TERMS: LegalDoc = {
  id: "terms",
  title: "Terms of Service",
  label: "Terms",
  href: "/terms",
  description: "The terms for using ReplayChess: your account, the Coaching membership, the free trial, lifetime access, refunds and fair use.",
  sections: [
    {
      id: "who-we-are",
      title: "Who we are",
      blocks: [
        { kind: "p", children: ["ReplayChess is a chess coaching service at playchess.tech. These terms apply when you use the site and the app."] },
        { kind: "owner", slot: "legal-entity" },
      ],
    },
    {
      id: "your-account",
      title: "Your account",
      blocks: [
        { kind: "p", children: ["You need an account to use coaching. You sign in with an email and password or with Google."] },
        // Minimum age: owner/counsel to confirm (added with the billing provider move because the terms had no age
        // clause, only the placeholder below; 16+, or younger with a parent's or guardian's consent).
        { kind: "p", children: ["You must be at least 16 years old to create an account, or have the consent of a parent or guardian if you are younger."] },
        { kind: "owner", slot: "legal-clause", note: "Account eligibility and age requirements" },
      ],
    },
    {
      id: "memberships-and-billing",
      title: "Memberships and billing",
      blocks: [
        { kind: "p", children: [`Coaching costs ${MONTHLY} a month or ${YEARLY} a year, or ${LIFETIME} once for lifetime access. ${PRICES_TAX_LINE}`] },
        {
          kind: "list",
          items: [
            [`The free trial lasts ${TRIAL_DAYS} days and is available once per person, on the monthly and yearly memberships. Checkout needs a card.`],
            [`The card is charged on day ${TRIAL_DAYS + 1} unless you cancel before then. Cancelling during the trial means you are never charged.`],
            ["You can cancel a monthly or yearly membership at any time. You keep access until the end of the period you paid for."],
            ["Lifetime access: you pay once. There are no renewals, and access lasts for the life of the service. It has no free trial. Buying it while you hold a monthly or yearly membership ends that membership at once, and the unused days of its last payment are refunded."],
            [
              `${MONEY_BACK_DAYS}-day money-back guarantee: you can ask for a full refund within ${MONEY_BACK_DAYS} days of the first paid charge of a membership (when a trial converts to a paid membership, or at a purchase without a trial, lifetime access included). It applies once per person. Write to `,
              MAIL,
              " to ask for it. The refund ends access to the membership it refunds.",
            ],
            ["Upgrading from monthly to yearly applies now, prorated. Moving to monthly starts at your renewal date."],
          ],
        },
        {
          kind: "p",
          children: [
            `Orders are processed by ${PROVIDER}, our online reseller and merchant of record, which takes the payment and handles sales tax and VAT, receipts and refunds. ${PROVIDER}'s buyer terms also apply to your purchase. We never see your card number.`,
          ],
        },
      ],
    },
    {
      id: "acceptable-use",
      title: "Acceptable use",
      blocks: [
        { kind: "p", children: [`The coach answers questions about any move, under a fair-use limit that keeps it fast for everyone. ${fairUseSummary(COACH_LIMITS)}`] },
        { kind: "owner", slot: "legal-clause", note: "Acceptable-use clause" },
      ],
    },
    {
      id: "content-and-games",
      title: "Content and games",
      blocks: [
        { kind: "p", children: ["Games you import from Chess.com or Lichess and games you play here are analysed to build your reviews, puzzles, Mistake Bank and Weakness Profile."] },
        { kind: "owner", slot: "legal-clause", note: "Ownership and licence of your content" },
      ],
    },
    {
      id: "ending-the-agreement",
      title: "Ending the agreement",
      blocks: [
        { kind: "p", children: ["You can delete your account at any time in Settings · Account. If you have an active membership, cancel it first."] },
        { kind: "p", children: ["If you cancel, your games, reviews and Mistake Bank stay saved; new games are not analysed, and puzzles and the coach pause until you renew."] },
        { kind: "owner", slot: "legal-clause", note: "When we may suspend or close an account" },
      ],
    },
    {
      id: "liability",
      title: "Liability",
      blocks: [{ kind: "owner", slot: "legal-clause", note: "Liability and warranty clause" }, { kind: "owner", slot: "governing-law" }],
    },
    {
      id: "contact",
      title: "Contact",
      blocks: [{ kind: "p", children: ["Questions about these terms: ", MAIL, ", or the ", { text: "contact form", href: "/contact" }, "."] }],
    },
  ],
};
