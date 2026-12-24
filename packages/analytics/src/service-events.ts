// The server events that may be sent for an account that has NOT allowed analytics (docs/native/BACKEND-COMPLIANCE.md
// C1). Every other server event needs the account's stored consent. These are sent without the account: the gate
// (@repo/domain/consent/analytics) replaces the distinct id by "system:service" and asks PostHog for no person
// profile, and their property sets (closed schemas in ./events) hold kinds, counts and codes only.
//
// To be on this list an event must be needed to run the service, and its reason must be written here. "We would like
// to know" is not a reason: such an event waits for consent. No zod in this file, so a server can load it alone.

/** Event name → why the service needs to count it when the person said no, or was never asked. */
export const SERVICE_EVENT_REASONS = {
  webhook_processed: "Payment and sign-in webhooks: shows that the payment provider and Clerk reach us and that nothing is lost.",
  billing_refreshed: "Payment provider health: whether a membership could be read again from the provider.",
  billing_degraded: "Payment provider health: the billing page had to be shown without the provider's answer.",
  trial_started: "Sales totals: compared with the payment provider's own count. No account, so not a record of a person.",
  subscription_activated: "Sales totals: compared with the payment provider's own count. No account, so not a record of a person.",
  trial_ledger_hit: "Abuse: how often a second free trial was refused, and by which rule.",
  coach_breaker_tripped: "Cost guard: the site-wide daily AI budget was used up. It is about the site, not about a person.",
  notification_sent: "Delivery: whether push and e-mail messages leave on time, per kind and medium.",
  notification_failed: "Delivery: why push and e-mail messages fail, per kind and medium.",
  account_created: "Sign-up count: the account exists before its owner could be asked, so no choice can be stored yet.",
  account_delete_completed: "Deletion duty: proves that deletions finish. The account and its stored choice are gone by then.",
  account_delete_failed: "Deletion duty: a deletion that failed must be seen and repaired.",
} as const satisfies Readonly<Record<string, string>>;

export type ServiceEventName = keyof typeof SERVICE_EVENT_REASONS;

/** Whether `name` may be sent without consent, and then without a reference to the account. */
export function isConsentExempt(name: string): name is ServiceEventName {
  return Object.hasOwn(SERVICE_EVENT_REASONS, name);
}
