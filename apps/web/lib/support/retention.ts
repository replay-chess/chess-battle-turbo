// Retention of contact messages (phase-11 plan §11 "PII retention", §6.3 cron prune): one constant for the cron task
// (lib/support/contact.server.ts) and the privacy page (content/legal/privacy.ts), so the two never disagree.

/** support_requests rows are deleted after this many days (and with the account, ON DELETE CASCADE). */
export const SUPPORT_RETENTION_DAYS = 180;
