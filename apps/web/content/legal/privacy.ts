// Privacy Policy (phase-11 plan S10 "content requirements", §11 "PII retention"; interface check R0.10, R0.11, R0.12).
// A draft of what the product does with data, from the code: the processors (architecture §3.3.1; the payment provider
// by its legal name from BILLING_PROVIDER_INFO, the coach's AI provider from lib/coach/ai-provider.ts), the linked-account
// data (no Lichess token is stored: it is revoked inside the OAuth callback, schema `LinkedAccount`, D4-21), the trial
// ledger's hashes, consent records and contact messages with their retention (180 days, 24 months). Counsel's clauses,
// the dates and the periods nobody has set are OwnerContent placeholders (nothing renders in production builds).
//
// The texts about the apps, the AI coach, analytics, the stores and the retention periods come from
// docs/native/store/privacy-and-terms-draft.md §1: they need the owner's approval before they are deployed
// (docs/native/BACKEND-COMPLIANCE.md). One policy for the website and the apps: an app's reader gets every processor
// too (both stores included), because one account can use all of them; only the places to change a choice differ.
import { aiPermissionForEveryone } from "@repo/contracts/http/preferences.plain";
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { AI_PROVIDER } from "@/lib/coach/ai-provider";
import { SUPPORT_RETENTION_DAYS } from "@/lib/support/retention";
import { BACKUP_CLEAR_DAYS } from "./delete-account";
import { inApp, type LegalReader } from "./reader";
import type { LegalDoc } from "./types";

const MAIL = { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` };

/** COACH_MESSAGE_KEEP_DAYS of the worker (scheduler/recurring/coach-housekeeping.ts; legal.test.ts compares them). */
export const COACH_MESSAGE_DAYS = 180;

/**
 * The processors (architecture §3.3.1), in the table's order. `name` is what the page prints; the marketing e2e spec
 * checks each named one. The payment provider is the billing adapter's legal entity (BILLING_PROVIDER_INFO, never typed
 * here), the AI provider the one the coach's question names (AI_PROVIDER).
 */
export const PRIVACY_PROCESSORS: readonly { name: string; role: string; data: string }[] = [
  { name: "Vercel", role: "Hosts the website and the app", data: "Requests, IP addresses (in logs)" },
  { name: "Neon", role: "Database", data: "Your account, games, training and settings" },
  { name: "Oracle Cloud", role: "Runs the real-time game server", data: "Moves and clocks of live games" },
  { name: "Cloudflare", role: "DNS, file storage (R2) and email routing", data: "Images and puzzle files; emails to our addresses" },
  { name: "Clerk", role: "Sign-in and sessions", data: "Email, name, password (hashed by Clerk), sign-in history with device and approximate place" },
  {
    name: BILLING_PROVIDER_INFO.legalName,
    role: "For memberships bought on our website: payment processing, subscriptions and sales tax as merchant of record (it uses Stripe to process cards)",
    data: "Card and billing details, which we never see",
  },
  {
    name: AI_PROVIDER.name,
    role: "Passes the coach's questions to the company that runs the AI model",
    data: "What “The AI coach” lists: positions and moves, engine results, your questions. No name, no email",
  },
  { name: "PostHog", role: "Product analytics, only after you allow it", data: "Pages and features used, under the reference number of your account" },
  { name: "Sentry", role: "Error reports; session replay only after you allow it", data: "Error details without your name or email" },
  { name: "Resend", role: "Sends our emails", data: "Your email address and the message" },
  {
    name: "Apple",
    role: "App Store purchases; Sign in with Apple, if you choose it; delivers notifications on iPhone and iPad",
    data: "Purchase details; the name and email address you share, which can be a hidden one; push token and the text of the notification",
  },
  {
    name: "Google",
    role: "Google Play purchases; Sign in with Google, if you choose it; delivers notifications on Android",
    data: "Purchase details; your Google account's email address and name; push token and the text of the notification",
  },
];

/** Where games come from (not processors: sources the member links). */
export const PRIVACY_SOURCES = ["Chess.com", "Lichess"] as const;

type Env = Readonly<Record<string, string | undefined>>;

/** Who is asked before the coach sends anything: true to COACH_AI_PERMISSION, and to where the answer is changed. */
function coachPermission(everyone: boolean): string {
  return everyone
    ? "The coach works only after you allow it. We ask once, before anything is sent. You can take the permission back at any time: in the apps in Settings · Privacy, on the website in Settings · Account. Everything except the coach and its texts keeps working."
    : "In the apps the coach works only after you allow it. They ask once, before anything is sent. You can take the permission back at any time in Settings · Privacy. Everything except the coach and its texts keeps working. On the website, a question is sent when you ask it.";
}

function takeBack(reader: LegalReader, everyone: boolean): string {
  if (inApp(reader)) {
    return "Take back a permission: analytics and the AI coach in Settings · Privacy, notifications in Settings · Notifications or in the settings of your device.";
  }
  return `Take back a permission: on the website, change your cookie and analytics choices at any time with Cookie settings${everyone ? ", and the AI coach in Settings · Account" : ""}; in the apps, analytics and the AI coach in Settings · Privacy, and notifications in Settings · Notifications or in the settings of your device.`;
}

export function privacyFor(reader: LegalReader, env: Env = process.env): LegalDoc {
  const everyone = aiPermissionForEveryone(env);
  return {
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
              ["Your photo: the one you add or, if you sign in with Google, the one of your Google account. In the apps you choose one picture; we do not see your other photos."],
              ["Your chess: the games you import or play here, their analysis, your puzzles, Mistake Bank, training sessions and ratings."],
              ["Questions to the coach: the questions you ask, the answers you get and the reports you send about an answer."],
              ["Your settings and the choices you made during setup."],
              ["Messages you send us through the contact form, and reports about other players or their texts."],
              [
                "Purchases in the apps: when you buy a membership in the App Store or on Google Play, the store tells us which product you bought, when it started, when it ends or renews, whether it was cancelled or refunded, and a purchase number. We never see your card or your store password.",
              ],
              [
                "Notifications: if you turn them on, we store the address of your device or browser for messages (in the apps a push token from Apple or Google), a random number for the installation, the kind of device and the version of the app.",
              ],
              [
                "Technical data: requests, device type, app version and errors. We use IP addresses for rate limits and against abuse, and store them only as a one-way hash. Our sign-in service keeps the date, device and approximate place of each sign-in, taken from the IP address. Our hosting service keeps IP addresses and the addresses of requests, including search words, in its logs. ",
                { owner: "legal-clause", note: "How many days the hosting service keeps its logs" },
              ],
              ["Your cookie and analytics choices (consent records)."],
            ],
          },
          { kind: "p", children: ["The apps never ask for your location, your contacts or your microphone."] },
          {
            kind: "p",
            children: [
              "ReplayChess is not made for children. You must be at least 16 years old, or have the consent of a parent or guardian if you are younger. If you learn that a child has an account without that consent, write to us and we will delete it.",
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
        // AI_PROVIDER.privacyHref points here, from the question the website asks. A change of what is sent, or to whom,
        // raises AI_PERMISSION_VERSION: every earlier answer was given to the old text.
        id: "ai-coach",
        title: "The AI coach",
        blocks: [
          {
            kind: "p",
            children: [
              `The coach's explanations are written by an AI model. We send the text to ${AI_PROVIDER.name}, which passes it to the company that runs the model we have chosen. `,
              { owner: "legal-clause", note: "The companies that run the coach's AI models now" },
            ],
          },
          {
            kind: "list",
            items: [
              [
                "What is sent: the positions, moves, opening and result of the game, the results of our chess engine, the range your rating is in, your question and the earlier questions and answers of the same conversation. For a question about your play in general, also a summary of your recent games, your training and your most common mistakes.",
              ],
              ["What is not sent: your name, username, email address or payment details. Please do not write personal details into a question."],
            ],
          },
          { kind: "p", children: [`We tell ${AI_PROVIDER.name} to use only providers that do not collect the data we send.`] },
          { kind: "p", children: [coachPermission(everyone)] },
          { kind: "p", children: [`The coach can be wrong. You can report any answer. We keep questions and answers for ${COACH_MESSAGE_DAYS} days, then delete them.`] },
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
              ["To answer your messages and to look at reports."],
              ["To keep the service working and safe: rate limits, abuse checks and error reports."],
              ["To understand which features are used, only if you allow it. The events carry the reference number of your account, never your name or email."],
              ["To see that the service itself works, we count events such as a new account, a payment or a notification that failed. If you have not allowed analytics, these counts carry nothing that points to you."],
            ],
          },
          { kind: "p", children: ["We do not sell your data. We do not use it for advertising. We do not follow you across other companies' apps or websites."] },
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
          {
            kind: "p",
            children: [
              "For purchases in an app, Apple and Google decide themselves how they use your data. Their own privacy policies apply. All others work for us under contracts that ask for the same protection as this page.",
            ],
          },
          { kind: "owner", slot: "legal-clause", note: "Transfers of data outside the EU and the UK, with the legal basis" },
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
              [
                "Delete your account: Settings · Account · Delete account, in the apps and on the website. If you cannot sign in, see ",
                { text: "Delete Your Account", href: "/delete-account" },
                ". A subscription from the App Store or Google Play does not stop with your account: cancel it in the store first.",
              ],
              [takeBack(reader, everyone)],
            ],
          },
          { kind: "owner", slot: "legal-clause", note: "Rights under the applicable law and how to complain to a regulator" },
          { kind: "owner", slot: "legal-clause", note: "Representative in the EU and the UK, if the law asks for one" },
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
              [`Questions to the coach and its answers: ${COACH_MESSAGE_DAYS} days.`],
              [`Contact messages: ${SUPPORT_RETENTION_DAYS} days, and deleted with your account.`],
              ["Push tokens: until you turn notifications off, sign out or delete your account."],
              ["Consent records: 24 months; when you delete your account they are kept without the link to it."],
              ["Trial hashes: kept so the one-trial rule holds after an account is deleted. ", { owner: "legal-clause", note: "Retention period of the trial hashes" }],
              [
                `Payment records: ${BILLING_PROVIDER_INFO.legalName} keeps your orders and invoices as tax and accounting records. When you delete your account we delete your customer record there, and the name, email and address on those records are replaced by one-way hashes. Purchases in an app are kept by Apple or Google.`,
              ],
              [
                "Store purchases: when you delete your account, we keep the purchase number without any link to you, so that the same purchase cannot be used twice. ",
                { owner: "legal-clause", note: "Retention period of store purchase numbers" },
              ],
              [`Backups: ${BACKUP_CLEAR_DAYS} days.`],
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
}

export const PRIVACY: LegalDoc = privacyFor("web");
