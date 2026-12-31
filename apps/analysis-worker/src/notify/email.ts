// Email messages from notification rows (phase-10 plan §7.9 Resend, §8.11, §12.1 `templates.test`): the template for
// the kind, absolute links to WEB_APP_URL, and for bulk kinds the RFC 8058 one-click headers
//
//   List-Unsubscribe: <{base}/api/email/unsubscribe?t=…>, <mailto:unsubscribe@{domain}?subject=unsubscribe>
//   List-Unsubscribe-Post: List-Unsubscribe=One-Click
//
// with a token signed by UNSUBSCRIBE_SECRET (@repo/domain/notify/tokens) for that kind's channel row. Transactional
// kinds (ACCOUNT, PAYMENT_FAILED, TRIAL_ENDING) carry neither. A message that cannot be built correctly (no WEB_APP_URL,
// a bulk email without an unsubscribe secret) is not sent: the caller marks it SKIPPED with the reason.
import { KIND_CHANNEL, type NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { isBulkEmail } from "@repo/domain/notify/dispatch-rules";
import { signUnsubscribeToken } from "@repo/domain/notify/tokens";
import type { AccountSettings } from "../config/env";
import { renderAccountEmail, renderEmail } from "./email/templates";
import { firstNameOf } from "./email/templates/layout";
import { emailFrom, type EmailMessage } from "./transport";

export const UNSUBSCRIBE_API_PATH = "/api/email/unsubscribe";
export const UNSUBSCRIBE_PAGE_PATH = "/email/unsubscribe";

export type EmailSkip = "web_app_url_missing" | "unsubscribe_not_configured" | "no_template";

export interface NotificationEmailInput {
  /** notifications."referenceId" (the idempotency key's root). */
  ref: string;
  kind: NotificationKindName;
  userRef: string;
  /** users.name (only the first word is used). */
  name: string | null;
  title: string;
  body: string;
  url: string | null;
  data: Record<string, unknown> | null;
  /** The address `notification_recipient_email(id)` returned. */
  to: string;
}

/** The mailbox domain of EMAIL_FROM (`ReplayChess <hello@playchess.tech>` → `playchess.tech`). */
export function fromDomain(from: string): string {
  const m = /@([A-Za-z0-9.-]+)>?\s*$/.exec(from);
  return m?.[1] ?? "playchess.tech";
}

export function unsubscribeHeaders(base: string, token: string, from: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${base}${UNSUBSCRIBE_API_PATH}?t=${token}>, <mailto:unsubscribe@${fromDomain(from)}?subject=unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** The message for one notification row, or why it cannot be sent. */
export function notificationEmail(
  input: NotificationEmailInput,
  settings: AccountSettings,
  now: Date,
): { ok: true; message: EmailMessage } | { ok: false; skip: EmailSkip } {
  const base = settings.webAppUrl?.replace(/\/+$/, "") ?? null;
  if (!base) return { ok: false, skip: "web_app_url_missing" };
  const from = emailFrom(settings);
  let headers: Record<string, string> = {};
  let unsubscribeUrl: string | null = null;
  if (isBulkEmail(input.kind)) {
    const channel = KIND_CHANNEL[input.kind];
    if (!channel || !settings.unsubscribeSecret) return { ok: false, skip: "unsubscribe_not_configured" };
    const token = signUnsubscribeToken({ userRef: input.userRef, kind: channel, now }, settings.unsubscribeSecret);
    headers = unsubscribeHeaders(base, token, from);
    unsubscribeUrl = `${base}${UNSUBSCRIBE_PAGE_PATH}?t=${token}`;
  }
  const rendered = renderEmail(input.kind, {
    base,
    firstName: firstNameOf(input.name),
    unsubscribeUrl,
    title: input.title,
    body: input.body,
    url: input.url,
    data: input.data ?? {},
  });
  if (!rendered) return { ok: false, skip: "no_template" };
  return {
    ok: true,
    message: { to: input.to, from, subject: rendered.subject, html: rendered.html, text: rendered.text, headers, idempotencyKey: `email:${input.ref}`, template: input.kind.toLowerCase() },
  };
}

/**
 * The deletion confirmation for P10-WP5's ACCOUNT_PURGE `email` step: the account is already gone, so there is no
 * notification row; the address comes from the sealed `AccountDeletion.emailEnc`.
 */
export function accountDeletedEmail(
  input: { to: string; name: string | null; deletionId: string },
  settings: AccountSettings,
): { ok: true; message: EmailMessage } | { ok: false; skip: EmailSkip } {
  const base = settings.webAppUrl?.replace(/\/+$/, "") ?? null;
  if (!base) return { ok: false, skip: "web_app_url_missing" };
  const rendered = renderAccountEmail("account_deleted", {
    base,
    firstName: firstNameOf(input.name),
    unsubscribeUrl: null,
    title: "",
    body: "",
    url: null,
    data: {},
  });
  return {
    ok: true,
    message: {
      to: input.to,
      from: emailFrom(settings),
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers: {},
      idempotencyKey: `deleted:${input.deletionId}`,
      template: "account_deleted",
    },
  };
}
