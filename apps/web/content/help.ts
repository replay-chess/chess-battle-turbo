// Help center content (phase-11 plan S8, §6.5 "content seed", D22, §8.15; board V3Help). 31 answers: the board's 30
// plus `fair-use` under Coach & review. Read by the server page (`app/(marketing)/help/page.tsx`, FAQPage JSON-LD) and
// handed to the search island as plain data; nothing here ships as code to the browser.
//
// Copy rules (plan S8 "copy fixes against decisions"): numbers come from their one source and are never typed here:
// prices and the trial from lib/billing (plans, trial-rules, copy), the money-back guarantee from MONEY_BACK_DAYS
// (15 days, interface check R0.7), the coach's fair-use limits from COACH_LIMITS (D22; content/help.test.ts fails on a
// hard-coded number), the reconnect window from P2's GRACE_MS. The payment provider is named only in the payments
// answer, as the merchant of record, through BILLING_PROVIDER_INFO (the pricing FAQ's answer); no AI vendor is named
// (R0.10, R0.12). The password answer describes the 6-digit code flow (S14); importing starts with the trial (pub Q13).
import { GRACE_MS } from "@repo/game-core/constants";
import { COACH_LIMITS } from "@/lib/billing/coach-limits";
import { MONEY_BACK_DAYS, PRICES_TAX_LINE, SALES_FAQS, SUPPORT_EMAIL } from "@/lib/billing/copy";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice, monthlyEquivalentCents } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";

export const HELP_TOPIC_IDS = ["getting-started", "training", "coach-review", "billing", "account"] as const;
export type HelpTopicId = (typeof HELP_TOPIC_IDS)[number];

export type HelpTopic = { id: HelpTopicId; name: string; description: string };

/** A link inside an answer (rendered after the answer text). Every href is a known route (content/help.test.ts). */
export type HelpLink = { label: string; href: string };

export type HelpAnswer = {
  /** Anchor `#<id>` (the answer's element id; the older `#a-<id>` still resolves); analytics `answer_id`. */
  id: string;
  topic: HelpTopicId;
  q: string;
  a: string;
  links?: readonly HelpLink[];
};

export const HELP_TOPICS: readonly HelpTopic[] = [
  { id: "getting-started", name: "Getting started", description: "Linking Chess.com, importing, pricing" },
  { id: "training", name: "Training", description: "Puzzles, patterns, time controls" },
  { id: "coach-review", name: "Coach & review", description: "Verified lines, grades, Mistake Bank" },
  { id: "billing", name: "Billing", description: "Prices, cancelling, payments" },
  { id: "account", name: "Account", description: "Password, email, connected accounts" },
];

const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY = formatPrice(BILLING_PLANS.yearly.priceCents);
const YEARLY_PER_MONTH = formatPrice(monthlyEquivalentCents(BILLING_PLANS.yearly));
const LIFETIME = formatPrice(LIFETIME_PRODUCT.priceCents);
const RECONNECT_SECONDS = Math.round(GRACE_MS / 1000);

const salesFaq = (id: (typeof SALES_FAQS)[number]["id"]) => {
  const f = SALES_FAQS.find((x) => x.id === id);
  if (!f) throw new Error(`content/help.ts: SALES_FAQS has no "${id}"`);
  return f.answer;
};

/** The fair-use answer (D22): the coach's limits from COACH_LIMITS, never typed. */
export function fairUseAnswer(
  limits: { member: { perDay: number; perMonth: number }; trial: { perDay: number; perTrial: number } } = COACH_LIMITS,
): string {
  return (
    `Ask about any move. To keep the coach fast for everyone there is a fair-use limit: ` +
    `${limits.member.perDay} questions a day and ${limits.member.perMonth} a month; during the free trial, ` +
    `${limits.trial.perDay} a day and ${limits.trial.perTrial} in total.`
  );
}

export const HELP_ANSWERS: readonly HelpAnswer[] = [
  // ── Getting started (6) ──────────────────────────────────────────────────────────────────────────────────────
  {
    id: "link-chesscom",
    topic: "getting-started",
    q: "How do I link my Chess.com account?",
    a: "Go to Settings · Connected accounts and enter your Chess.com username. We read your public games only, never your password.",
    links: [{ label: "Connected accounts", href: "/settings/connected" }],
  },
  {
    id: "connect-lichess",
    topic: "getting-started",
    q: "Can I connect Lichess?",
    a: "Yes. Connect Lichess opens Lichess so you can approve read-only access, then brings you back.",
  },
  {
    id: "free-trial",
    topic: "getting-started",
    q: "Is there a free trial?",
    a: `${salesFaq("trial")} There is no free plan.`,
    links: [{ label: "Pricing", href: "/pricing" }],
  },
  {
    id: "what-the-coach-does",
    topic: "getting-started",
    q: "What does the coach do with my games?",
    a: "It analyses every game you import, finds the two or three moments that decided it, and saves each mistake to your Mistake Bank as a puzzle.",
  },
  {
    id: "importing-time",
    topic: "getting-started",
    q: "How long does importing take?",
    a: "Importing starts when your trial begins and runs in the background, so you can start training straight away.",
  },
  {
    id: "change-level-goals",
    topic: "getting-started",
    q: "Can I change my level and goals later?",
    a: "Yes. Everything you picked during setup can be changed later in Settings.",
  },
  // ── Training (6) ────────────────────────────────────────────────────────────────────────────────────────────
  {
    id: "daily-puzzles",
    topic: "training",
    q: "Where do my daily puzzles come from?",
    a: "From your own games. Each mistake the coach finds becomes a puzzle, and it comes back on a schedule until you solve it quickly.",
  },
  {
    id: "weakness-profile",
    topic: "training",
    q: "What is the Weakness Profile?",
    a: "The patterns that cost you the most games, ranked, with drills for each. It updates as new games are analysed.",
  },
  {
    id: "study-phase",
    topic: "training",
    q: "What is the study phase?",
    a: "Before a legend position starts, both players get a short timed look at the board. Moves are blocked until the study timer ends.",
  },
  {
    id: "disconnect",
    topic: "training",
    q: "What happens if I disconnect?",
    a: `You have ${RECONNECT_SECONDS} seconds to reconnect. After that the game is lost on time, even against the bot.`,
  },
  {
    id: "friends-and-bots",
    topic: "training",
    q: "Can I play friends and bots?",
    a: "Yes, as often as you like. The coach reviews those games too.",
  },
  {
    id: "time-control",
    topic: "training",
    q: "Which time control does a position use?",
    a: "Each legend position has its own time control, shown on its card, for example 5+3.",
  },
  // ── Coach & review (7) ──────────────────────────────────────────────────────────────────────────────────────
  {
    id: "verified",
    topic: "coach-review",
    q: "What does Verified mean?",
    a: "Each coach sentence was checked against the board and the engine before it was shown. Sentences that fail are dropped.",
  },
  {
    id: "move-grades",
    topic: "coach-review",
    q: "How are moves graded?",
    a: "By how much each move changes your winning chances. The full method is on How We Grade.",
    links: [{ label: "How We Grade", href: "/how-we-grade" }],
  },
  {
    id: "ask-the-coach",
    topic: "coach-review",
    q: "Can I ask the coach about a move?",
    a: "Yes, about any move of any game. A short fair-use pause applies if a lot of questions arrive at once.",
    links: [{ label: "Fair use", href: "/help#fair-use" }],
  },
  {
    id: "fair-use",
    topic: "coach-review",
    q: "Is there a limit on questions to the coach?",
    a: fairUseAnswer(),
  },
  {
    id: "mistake-bank",
    topic: "coach-review",
    q: "What is the Mistake Bank?",
    a: "Positions where you went wrong, saved so you can drill them again. Every mistake is kept.",
  },
  {
    id: "review-speed",
    topic: "coach-review",
    q: "How fast is a game reviewed?",
    a: "Usually within a minute of the game ending, whether you played it here or on Chess.com.",
  },
  {
    id: "legend-comparison",
    topic: "coach-review",
    q: "What is the narrated legend comparison?",
    a: "The coach compares a moment in your game with a legend game that turned on the same idea, and narrates each one.",
  },
  // ── Billing (6) ─────────────────────────────────────────────────────────────────────────────────────────────
  {
    id: "how-do-i-cancel",
    topic: "billing",
    q: "How do I cancel?",
    a: `Profile · Membership · Cancel. During the trial you are not charged at all; after it, you keep access until the end of the paid period. New memberships have a ${MONEY_BACK_DAYS}-day money-back guarantee: a full refund within ${MONEY_BACK_DAYS} days of your first payment, once per person. Lifetime access has nothing to cancel.`,
  },
  {
    id: "payment-failed",
    topic: "billing",
    q: "My payment failed. Do I lose access?",
    a: "Not straight away. You keep access until the end of the paid period while you update your card.",
  },
  {
    id: "who-processes-payments",
    topic: "billing",
    q: "Who processes payments?",
    a: salesFaq("payment"),
  },
  {
    id: "how-much",
    topic: "billing",
    q: "How much does it cost?",
    a: `${MONTHLY} a month, or ${YEARLY} a year (about ${YEARLY_PER_MONTH} a month), or ${LIFETIME} once for lifetime access with no renewals. ${PRICES_TAX_LINE}`,
    links: [{ label: "Pricing", href: "/pricing" }],
  },
  {
    id: "switch-plans",
    topic: "billing",
    q: "Can I switch between monthly and yearly?",
    a: salesFaq("switch"),
  },
  {
    id: "data-after-cancel",
    topic: "billing",
    q: "What happens to my data if I cancel?",
    a: "Your games, reviews and Mistake Bank stay saved. New games aren't analysed, and puzzles and the coach pause until you renew.",
  },
  // ── Account (6) ─────────────────────────────────────────────────────────────────────────────────────────────
  {
    id: "delete-account",
    topic: "account",
    q: "How do I delete my account?",
    a: `Settings · Account · Delete account. It cancels an active membership at once. If you paid in the last ${MONEY_BACK_DAYS} days and want a refund, write to ${SUPPORT_EMAIL} first.`,
  },
  {
    id: "disconnect-accounts",
    topic: "account",
    q: "How do I disconnect Chess.com or Lichess?",
    a: "Settings · Connected accounts. Disconnecting stops new games from being imported.",
  },
  {
    id: "reset-password",
    topic: "account",
    q: "How do I reset my password?",
    a: "Choose Forgot password on the sign-in page and we'll email you a 6-digit code.",
    links: [{ label: "Reset password", href: "/reset-password" }],
  },
  {
    id: "what-we-import",
    topic: "account",
    q: "What do you import from my chess accounts?",
    a: "Your rated games and ratings per time control. Never your password, messages or friends.",
  },
  {
    id: "change-email",
    topic: "account",
    q: "How do I change my email address?",
    a: "Settings · Account. We send a 6-digit code to the new address; enter it and the change applies.",
  },
  {
    id: "sign-out",
    topic: "account",
    q: "How do I sign out?",
    a: "Use Sign out in the top bar, or in Settings · Account.",
  },
];

/** The trial length, for the popular-article card (V3Help "The 7-day free trial, the price and what's included."). */
export const HELP_TRIAL_DAYS = TRIAL_DAYS;

/** Popular articles (V3Help): "Link Chess.com" goes to Settings when signed in, to the Getting started topic otherwise. */
export const HELP_POPULAR = [
  { id: "how-we-grade", label: "Coach & review", title: "How We Grade Moves", body: "How each move's grade is worked out.", href: "/how-we-grade" },
  { id: "whats-included", label: "Billing", title: "What’s Included", body: `The ${TRIAL_DAYS}-day free trial, the price and what’s included.`, href: "/pricing" },
  {
    id: "link-chesscom",
    label: "Getting started",
    title: "Link Chess.com",
    body: "Connect once and every game is analysed.",
    href: "/help#getting-started",
    signedInHref: "/settings/connected",
  },
] as const;

export function answersOf(topic: HelpTopicId): HelpAnswer[] {
  return HELP_ANSWERS.filter((a) => a.topic === topic);
}

export function topicCount(topic: HelpTopicId): number {
  return answersOf(topic).length;
}

// Search and deep links: lib/help/search.ts (pure, used by the client island with the data below).
export { helpTokens, normaliseHelpText, searchHelp } from "@/lib/help/search";
