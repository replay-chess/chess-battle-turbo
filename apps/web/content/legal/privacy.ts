// Privacy Policy (phase-11 plan S10 "content requirements", §11 "PII retention"; interface check R0.10, R0.11, R0.12).
// A draft of what the product does with data, from the code: the processors (architecture §3.3.1; the payment provider
// by its legal name from BILLING_PROVIDER_INFO, the coach's AI model provider generically until the owner authors it), the linked-account data (no
// Lichess token is stored: it is revoked inside the OAuth callback, schema `LinkedAccount`, D4-21), the trial ledger's
// hashes, consent records and contact messages with their retention (180 days, 24 months). Counsel's clauses and the
// dates are OwnerContent placeholders (nothing renders in production builds).
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { SUPPORT_RETENTION_DAYS } from "@/lib/support/retention";
import type { LegalDoc } from "./types";

const MAIL = { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` };

/**
 * The processors (architecture §3.3.1), in the table's order. `name` is what the page prints; the marketing e2e spec
 * checks each named one. The payment provider is the billing adapter's legal entity (BILLING_PROVIDER_INFO, never typed
 * here); the AI model provider stays generic (R0.12). Langfuse (owner, 2026-12-31; docs/decisions.md "Langfuse") is the
 * LLM tracing tool: the one processor besides the model provider that receives coach questions and answers.
 */
export const PRIVACY_PROCESSORS: readonly { name: string; role: string; data: string }[] = [
  { name: "Vercel", role: "Hosts the website and the app", data: "Requests, IP addresses (in logs)" },
  { name: "Neon", role: "Database", data: "Your account, games, training and settings" },
  { name: "Oracle Cloud", role: "Runs the real-time game server", data: "Moves and clocks of live games" },
  { name: "Cloudflare", role: "DNS, file storage (R2) and email routing", data: "Images and puzzle files; emails to our addresses" },
  { name: "Clerk", role: "Sign-in and sessions", data: "Email, name, password (hashed by Clerk), sign-in history" },
  {
    name: BILLING_PROVIDER_INFO.legalName,
    role: "Payment processing, subscriptions and sales tax as merchant of record (it uses Stripe to process cards)",
    data: "Card and billing details, which we never see",
  },
  { name: "An AI model provider", role: "Writes the coach's explanations", data: "The positions and moves of the game being explained" },
  { name: "Langfuse", role: "Keeps a record of coach conversations so we can check and improve the answers", data: "Your questions to the coach and its answers, under a random id" },
  { name: "PostHog", role: "Product analytics, only after you allow it", data: "Pages and features used, under a random id" },
  { name: "Sentry", role: "Error reports; session replay only after you allow it", data: "Error details without your name or email" },
  { name: "Resend", role: "Sends our emails", data: "Your email address and the message" },
  { name: "Google", role: "Sign in with Google, if you choose it", data: "Your Google account email and name" },
];

/** Where games come from (not processors: sources the member links). */
export const PRIVACY_SOURCES = ["Chess.com", "Lichess"] as const;

export const PRIVACY: LegalDoc = {
  id: "privacy",
  title: "Privacy Policy",
  label: "Privacy",
  href: "/privacy",
  description: "What ReplayChess collects, why, who processes it, how long it is kept and how to use your rights.",
  sections: [
    {
      id: "what-we-collect",
      title: "What we collect",
      blocks: [
        {
          kind: "list",
          items: [
            ["Your account: email address, name, username and avatar."],
            ["Your chess: the games you import or play here, their analysis, your puzzles, Mistake Bank, training sessions and ratings."],
            ["Your settings and the choices you made during setup."],
            ["Messages you send us through the contact form."],
            ["Technical data: requests, device type and errors. IP addresses are used for rate limits and abuse checks and stored only as a one-way hash."],
            ["Your cookie choices (consent records)."],
          ],
        },
      ],
    },
    {
      id: "linked-chess-accounts",
      title: "Linked chess accounts",
      blocks: [
        { kind: "p", children: ["Chess.com: you give us your username and we read your public games and ratings through Chess.com's public API. We never ask for your Chess.com password."] },
        { kind: "p", children: ["Lichess: you approve read-only access on Lichess. The access token Lichess returns is revoked during the connection step; we do not store it. After that we read your public games."] },
        { kind: "p", children: ["We import rated games and ratings per time control; never messages or friends. Disconnecting an account in Settings · Connected accounts stops new imports."] },
      ],
    },
    {
      id: "how-we-use-it",
      title: "How we use it",
      blocks: [
        {
          kind: "list",
          items: [
            ["To analyse your games and build your reviews, puzzles, Mistake Bank and Weakness Profile."],
            ["To run your membership and the free trial. To offer one trial per person we keep one-way hashes of the email address and chess usernames that started a trial."],
            ["To answer your messages."],
            ["To keep the service working and safe: rate limits, abuse checks and error reports."],
            ["To understand which features are used, only if you allow analytics."],
          ],
        },
        { kind: "p", children: ["We do not sell your data."] },
      ],
    },
    {
      id: "processors",
      title: "Processors",
      blocks: [
        { kind: "p", children: ["These companies process data for us, each only for its own part of the service:"] },
        {
          kind: "table",
          caption: "Processors",
          head: ["Processor", "What it does", "Data"],
          rows: PRIVACY_PROCESSORS.map((p) => [p.name, p.role, p.data]),
        },
        { kind: "p", children: [`Your games come from ${PRIVACY_SOURCES.join(" and ")}, when you link those accounts.`] },
      ],
    },
    {
      id: "your-rights",
      title: "Your rights",
      blocks: [
        {
          kind: "list",
          items: [
            ["See or correct your data: Settings, or write to ", MAIL, "."],
            ["Delete your account: Settings · Account · Delete account."],
            ["Change your cookie choices at any time with Cookie settings."],
          ],
        },
        { kind: "owner", slot: "legal-clause", note: "Rights under the applicable law and how to complain to a regulator" },
      ],
    },
    {
      id: "retention",
      title: "Retention",
      blocks: [
        {
          kind: "list",
          items: [
            ["Your account data: until you delete your account."],
            [`Contact messages: ${SUPPORT_RETENTION_DAYS} days, and deleted with your account.`],
            ["Consent records: 24 months; when you delete your account they are kept without the link to it."],
            ["Trial hashes: kept so the one-trial rule holds after an account is deleted. ", { owner: "legal-clause", note: "Retention period of the trial hashes" }],
            [
              `Payment records: ${BILLING_PROVIDER_INFO.legalName} keeps your orders and invoices as tax and accounting records. When you delete your account we delete your customer record there, and the name, email and address on those records are replaced by one-way hashes.`,
            ],
          ],
        },
      ],
    },
    {
      id: "contact",
      title: "Contact",
      blocks: [{ kind: "p", children: ["Privacy questions: ", MAIL, ", or the ", { text: "contact form", href: "/contact" }, "."] }],
    },
  ],
};
