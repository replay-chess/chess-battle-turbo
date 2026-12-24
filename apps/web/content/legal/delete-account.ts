// `/delete-account` (docs/native 12-toolchain-and-stores.md §8 item 4): the public page Google Play asks for. It names
// the app, gives the steps, says what is deleted and what is kept, and offers an email route for someone who cannot
// sign in. The facts are the deletion's own (lib/services/account-deletion.ts, packages/domain/src/account/
// deletion-plan.ts, content/legal/privacy.ts "Retention"); it promises nothing the code does not do.
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import type { LegalDoc } from "./types";

const MAIL = {
  text: SUPPORT_EMAIL,
  href: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Delete my ReplayChess account")}`,
};

/** Database backups that still hold a deleted account are gone after this. */
export const BACKUP_CLEAR_DAYS = 30;

export const DELETE_ACCOUNT: LegalDoc = {
  id: "delete-account",
  title: "Delete Your Account",
  label: "Delete your account",
  href: "/delete-account",
  description: "How to delete a ReplayChess account and its data, in the app, on the website or by email, and what is kept.",
  sections: [
    {
      id: "how",
      title: "How to delete it",
      blocks: [
        { kind: "p", children: ["This page is for ReplayChess: the app for iPhone, iPad and Android, and the website playchess.tech. They share one account."] },
        {
          kind: "list",
          items: [
            ["Sign in to the app or to the website."],
            ["Open Settings, then Account, then Delete account."],
            ["Read what is removed, type your username to confirm and confirm that it is you."],
            ["The account is deleted at once. We email you a confirmation."],
          ],
        },
        { kind: "p", children: ["Finish or resign a game you are playing first. If you host an upcoming tournament, cancel it or hand it over first."] },
      ],
    },
    {
      id: "by-email",
      title: "If you cannot sign in",
      blocks: [
        { kind: "p", children: ["Write to ", MAIL, " from the email address of your account, and give your username. We check that the account is yours before we delete it."] },
      ],
    },
    {
      id: "subscriptions",
      title: "Subscriptions",
      blocks: [
        { kind: "p", children: ["A membership you bought on our website ends when you delete the account, and nothing more is charged."] },
        {
          kind: "p",
          children: ["A subscription you bought in the App Store or on Google Play is billed by the store, and deleting your account does not stop it. Cancel it first in the store's subscription settings."],
        },
      ],
    },
    {
      id: "deleted",
      title: "What is deleted",
      blocks: [
        {
          kind: "list",
          items: [
            ["Your profile: name, username, email address, avatar and bio."],
            ["The games you imported, their reviews and your coach conversations."],
            ["Your Mistake Bank, puzzles, training sessions, ratings and settings."],
            ["Your linked Chess.com and Lichess accounts here. Your accounts on those sites are not touched."],
            ["Your devices for notifications and the messages you sent us through the contact form."],
          ],
        },
        { kind: "p", children: [`Backups that still hold the data clear within ${BACKUP_CLEAR_DAYS} days. Your username is not reserved: someone else can take it afterwards.`] },
      ],
    },
    {
      id: "kept",
      title: "What is kept",
      blocks: [
        {
          kind: "list",
          items: [
            ["Games and tournament results you share with other people stay in their history, with your name replaced by “Deleted player”."],
            ["One-way hashes that show a free trial was used, so that the one-trial rule holds."],
            ["Consent records, for 24 months, without a link to you."],
            [`Orders and invoices, which ${BILLING_PROVIDER_INFO.legalName} or the store keeps as tax and accounting records.`],
            ["The number of a purchase in an app, without a link to you, so that the same purchase cannot be used twice."],
          ],
        },
      ],
    },
    {
      id: "some-data",
      title: "Delete some data only",
      blocks: [
        { kind: "p", children: ["To remove the games of one linked account and keep yours, open Settings, then Connected accounts, unlink the account and choose to delete its games."] },
        { kind: "p", children: ["Our ", { text: "Privacy Policy", href: "/privacy" }, " says what we collect and why."] },
      ],
    },
  ],
};
