// Terms of Service (phase-11 plan S10, Q5, Q6; interface check R0.7, R0.11, R0.12). A draft that states only what the
// product does (prices, trial, lifetime, refunds, fair use, cancellation): every number comes from its one source
// (lib/billing, COACH_LIMITS). Clauses only counsel can write (the legal entity, liability, governing law, dates) are
// OwnerContent placeholders, which render nothing in production builds; the owner action lists them. The payment
// provider (merchant of record) is named only through BILLING_PROVIDER_INFO, never typed here.
//
// "Acceptable use", "Memberships bought in the apps", "The apps" and the sentences about Apple, the coach's texts and
// store subscriptions are proposals (docs/native/store/privacy-and-terms-draft.md §3): they need the owner's approval
// before they are deployed (docs/native/BACKEND-COMPLIANCE.md).
import { COACH_LIMITS } from "@/lib/billing/coach-limits";
import { MONEY_BACK_DAYS, PRICES_TAX_LINE, SUPPORT_EMAIL, fairUseSummary } from "@/lib/billing/copy";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { inApp, storeWords, type LegalReader } from "./reader";
import type { Block, LegalDoc, LegalSection } from "./types";

const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY = formatPrice(BILLING_PLANS.yearly.priceCents);
const LIFETIME = formatPrice(LIFETIME_PRODUCT.priceCents);
const PROVIDER = BILLING_PROVIDER_INFO.displayName;
const MAIL = { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` };

const IN_THE_APPS = "Memberships bought in the apps";

/** The rules of a purchase on the website: the web page only (prices, checkout, guarantee). */
const WEBSITE_BILLING: readonly Block[] = [
  { kind: "p", children: [`These rules are for memberships bought on our website. For memberships bought in an app, see “${IN_THE_APPS}”.`] },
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
];

/** The rules of a purchase in an app. The store shows the price; no price of the website is named to an app's reader. */
function storeBilling(reader: LegalReader): Block[] {
  const s = storeWords(reader);
  return [
    ...(inApp(reader)
      ? ([{ kind: "p", children: ["Coaching is a membership: monthly, yearly, or lifetime access bought once."] }] satisfies Block[])
      : []),
    {
      kind: "list",
      items: [
        [`You buy from ${s.seller}, who takes the payment, sends the receipt and calculates the tax. The price is shown in the store before you confirm.`],
        [
          `A monthly or yearly membership renews automatically until you cancel it. Cancel at least 24 hours before the end of the period ${s.cancel}. You keep access until the end of the period.`,
        ],
        ["If the store offers you a free trial, it tells you how long it lasts and what you pay afterwards. The store decides who can get a trial."],
        ["Lifetime access is a single payment. It does not end a subscription that is already running in the store: cancel that yourself."],
        [
          `Refunds for purchases in an app are decided by ${s.refunds}. ${inApp(reader) ? "" : `Our ${MONEY_BACK_DAYS}-day guarantee is only for purchases on our website. `}Your legal rights are not affected.`,
        ],
        ["One membership works in the apps and on the website when you sign in with the same account."],
        ["Deleting your account or the app does not cancel a store subscription."],
      ],
    },
    ...(inApp(reader) ? ([{ kind: "p", children: ["Memberships bought on our website follow the billing rules shown at the time of purchase."] }] satisfies Block[]) : []),
  ];
}

/** An app's reader gets one billing section with the store's rules; the web page has both. */
function billingSections(reader: LegalReader): LegalSection[] {
  const id = "memberships-and-billing";
  const title = "Memberships and billing";
  if (inApp(reader)) return [{ id, title, blocks: storeBilling(reader) }];
  return [
    { id, title, blocks: WEBSITE_BILLING },
    { id: "memberships-in-the-apps", title: IN_THE_APPS, blocks: storeBilling(reader) },
  ];
}

const APPLE_LICENCE = "For the app from the App Store, Apple's standard licence agreement also applies.";
const APPLE_AND_GOOGLE = "Apple and Google are not parties to them and are not responsible for the apps or for their content.";
const ABOUT_THE_APPS: Record<LegalReader, string> = {
  web: `These terms also apply to our apps for iPhone, iPad and Android. ${APPLE_AND_GOOGLE} ${APPLE_LICENCE}`,
  app: `These terms also apply to our apps for iPhone, iPad and Android. ${APPLE_AND_GOOGLE} ${APPLE_LICENCE}`,
  ios: `These terms also apply to our app for iPhone and iPad. Apple is not a party to them and is not responsible for the app or for its content. ${APPLE_LICENCE}`,
  android: "These terms also apply to our app for Android. Google is not a party to them and is not responsible for the app or for its content.",
};

export function termsFor(reader: LegalReader): LegalDoc {
  const store = storeWords(reader);
  return {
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
          { kind: "p", children: ["You need an account to use coaching. You sign in with an email and password, with Google or with Apple."] },
          // Minimum age: owner/counsel to confirm (added with the billing provider move because the terms had no age
          // clause, only the placeholder below; 16+, or younger with a parent's or guardian's consent).
          { kind: "p", children: ["You must be at least 16 years old to create an account, or have the consent of a parent or guardian if you are younger."] },
          { kind: "owner", slot: "legal-clause", note: "Account eligibility and age requirements" },
        ],
      },
      ...billingSections(reader),
      {
        id: "acceptable-use",
        title: "Acceptable use",
        blocks: [
          { kind: "p", children: [`The coach answers questions about any move, under a fair-use limit that keeps it fast for everyone. ${fairUseSummary(COACH_LIMITS)}`] },
          {
            kind: "p",
            children: [
              "Other people can see your username, photo and bio, your notes on shared positions, and the names and descriptions of tournaments you create. Do not use them, or the reports, to post:",
            ],
          },
          {
            kind: "list",
            items: [
              ["hate, threats, insults or harassment,"],
              ["sexual content, or anything that harms or exploits children,"],
              ["calls to violence, or praise of it,"],
              ["private information about others, or a false identity,"],
              ["advertising, spam, or links to harmful software,"],
              ["anything that is against the law or takes somebody else's work."],
            ],
          },
          { kind: "p", children: ["Do not cheat: no chess engine and no help from others in games against people."] },
          {
            kind: "p",
            children: [
              "You can report and block other players in the app. We look at reports within 24 hours. We can remove content, limit an account or close it. If you think we were wrong, write to ",
              MAIL,
              ".",
            ],
          },
        ],
      },
      {
        id: "content-and-games",
        title: "Content and games",
        blocks: [
          { kind: "p", children: ["Games you import from Chess.com or Lichess and games you play here are analysed to build your reviews, puzzles, Mistake Bank and Weakness Profile."] },
          { kind: "p", children: ["The coach's texts are written by an AI model and can be wrong. They are for learning chess, nothing else. You may use them for yourself."] },
          { kind: "owner", slot: "legal-clause", note: "Ownership and licence of your content" },
        ],
      },
      {
        id: "ending-the-agreement",
        title: "Ending the agreement",
        blocks: [
          {
            kind: "p",
            children: [
              `You can delete your account at any time in Settings · Account. If you have an active membership, cancel it first. If you bought it ${store.store}, only you can cancel it, in the store.`,
            ],
          },
          { kind: "p", children: ["If you cancel, your games, reviews and Mistake Bank stay saved; new games are not analysed, and puzzles and the coach pause until you renew."] },
          { kind: "owner", slot: "legal-clause", note: "When we may suspend or close an account" },
        ],
      },
      { id: "the-apps", title: "The apps", blocks: [{ kind: "p", children: [ABOUT_THE_APPS[reader]] }] },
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
}

export const TERMS: LegalDoc = termsFor("web");
