// The email templates by notification kind (phase-10 plan §7.9, WP3 file list: layout, reminder, weekly,
// trial-ending, export-ready, export-failed, account-deleted, payment-failed, email-changed). ACCOUNT rows name their
// template in `data.template`.
import type { NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { accountDeletedEmail } from "./account-deleted";
import { emailChangedEmail } from "./email-changed";
import { exportFailedEmail } from "./export-failed";
import { exportReadyEmail } from "./export-ready";
import { genericEmail } from "./generic";
import type { RenderedEmail } from "./layout";
import { paymentFailedEmail } from "./payment-failed";
import { reminderEmail } from "./reminder";
import { trialEndingEmail } from "./trial-ending";
import type { TemplateInput } from "./types";
import { weeklyEmail } from "./weekly";

export const ACCOUNT_TEMPLATES = ["export_ready", "export_failed", "account_deleted", "email_changed"] as const;
export type AccountTemplate = (typeof ACCOUNT_TEMPLATES)[number];

export function renderAccountEmail(template: AccountTemplate, input: TemplateInput): RenderedEmail {
  switch (template) {
    case "export_ready":
      return exportReadyEmail(input);
    case "export_failed":
      return exportFailedEmail(input);
    case "account_deleted":
      return accountDeletedEmail(input);
    case "email_changed":
      return emailChangedEmail(input);
  }
}

/** The email of one notification row (null = this kind sends no email, e.g. TEST). */
export function renderEmail(kind: NotificationKindName, input: TemplateInput): RenderedEmail | null {
  switch (kind) {
    case "MISTAKES_DUE":
      return reminderEmail(input);
    case "WEEKLY_PROGRESS":
      return weeklyEmail(input);
    case "TRIAL_ENDING":
      return trialEndingEmail(input);
    case "PAYMENT_FAILED":
      return paymentFailedEmail(input);
    case "ACCOUNT": {
      const t = input.data.template;
      return (ACCOUNT_TEMPLATES as readonly unknown[]).includes(t) ? renderAccountEmail(t as AccountTemplate, input) : null;
    }
    case "REVIEW_READY":
      return genericEmail(input, "Open the review");
    case "CHALLENGE":
      return genericEmail(input, "Join the game");
    case "TOURNAMENT_STARTING":
    case "TOURNAMENT_NEW":
      return genericEmail(input, "Open the tournament");
    case "PRODUCT_NEWS":
    case "IMPORT_DONE":
      return genericEmail(input);
    case "TEST":
      return null;
  }
}

export type { RenderedEmail } from "./layout";
export type { TemplateInput } from "./types";
