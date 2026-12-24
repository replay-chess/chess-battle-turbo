// Notification dispatch rules (phase-10 plan §8.11 table, D17): which channels a kind uses by default, its push TTL,
// whether quiet hours apply, which emails are bulk for the daily budget, and what a push endpoint's HTTP answer
// means for the subscription. Pure: the producers (web) decide the initial delivery statuses with these, the worker's
// dispatcher applies the failure policy with these.
import {
  KIND_CHANNEL,
  PUSH_MAX_FAILURES,
  type ChannelKey,
  type NotificationKindName,
} from "@repo/contracts/http/notifications.plain";

export type Medium = "push" | "email";
export type DeliveryStatusName = "PENDING" | "SENT" | "SKIPPED" | "FAILED";

/**
 * `channel` = the member's switch for the kind's row; `always` = sent regardless of switches (transactional);
 * `if_device` = push when the member has any push subscription; `one_device` = the test push to the device that asked;
 * `never` = the kind does not use the medium.
 */
export type ChannelRule = "channel" | "always" | "if_device" | "one_device" | "never";

export interface KindRule {
  push: ChannelRule;
  email: ChannelRule;
  /** Push TTL (web-push `TTL`), seconds; 0 when the kind sends no push. */
  pushTtlSec: number;
  /** Whether quiet hours defer the medium. */
  quiet: Record<Medium, boolean>;
  /** Bulk emails may use the first 70 of the day's budget; transactional ones up to 90 (D17). */
  emailClass: "bulk" | "transactional" | "none";
}

const H = 3600;

/** §8.11 table. TOURNAMENT_* rows are produced by P12; IMPORT_DONE is declared for P4's later use. */
export const DISPATCH_RULES: Readonly<Record<NotificationKindName, KindRule>> = {
  TEST: { push: "one_device", email: "never", pushTtlSec: 60, quiet: { push: false, email: false }, emailClass: "none" },
  MISTAKES_DUE: { push: "channel", email: "channel", pushTtlSec: 4 * H, quiet: { push: true, email: true }, emailClass: "bulk" },
  WEEKLY_PROGRESS: { push: "channel", email: "channel", pushTtlSec: 24 * H, quiet: { push: true, email: true }, emailClass: "bulk" },
  REVIEW_READY: { push: "channel", email: "channel", pushTtlSec: 12 * H, quiet: { push: true, email: true }, emailClass: "bulk" },
  // An accepted challenge says "The game is starting.": held to 08:00 it would be wrong, so its push is never quiet.
  CHALLENGE: { push: "channel", email: "channel", pushTtlSec: 1 * H, quiet: { push: false, email: true }, emailClass: "bulk" },
  ACCOUNT: { push: "never", email: "always", pushTtlSec: 0, quiet: { push: false, email: false }, emailClass: "transactional" },
  PAYMENT_FAILED: { push: "always", email: "always", pushTtlSec: 24 * H, quiet: { push: true, email: false }, emailClass: "transactional" },
  TRIAL_ENDING: { push: "if_device", email: "always", pushTtlSec: 24 * H, quiet: { push: true, email: false }, emailClass: "transactional" },
  TOURNAMENT_STARTING: { push: "channel", email: "channel", pushTtlSec: 5 * 60, quiet: { push: false, email: false }, emailClass: "bulk" },
  TOURNAMENT_NEW: { push: "channel", email: "channel", pushTtlSec: 24 * H, quiet: { push: true, email: true }, emailClass: "bulk" },
  PRODUCT_NEWS: { push: "channel", email: "channel", pushTtlSec: 24 * H, quiet: { push: true, email: true }, emailClass: "bulk" },
  IMPORT_DONE: { push: "channel", email: "never", pushTtlSec: 12 * H, quiet: { push: true, email: false }, emailClass: "none" },
};

/** The kinds whose emails count as bulk for the budget (and carry `List-Unsubscribe`). */
export function isBulkEmail(kind: NotificationKindName): boolean {
  return DISPATCH_RULES[kind].emailClass === "bulk";
}

export type ChannelSwitches = Partial<Record<ChannelKey, { push?: boolean; email?: boolean }>>;

/**
 * The initial delivery statuses of a new notification row (`pushStatus`, `emailStatus`): PENDING when the medium is
 * used for this member, SKIPPED otherwise. `hasPushSubscription` = the member has at least one enabled device.
 */
export function initialDelivery(
  kind: NotificationKindName,
  channels: ChannelSwitches,
  hasPushSubscription: boolean,
): { pushStatus: DeliveryStatusName; emailStatus: DeliveryStatusName } {
  const rule = DISPATCH_RULES[kind];
  const row = KIND_CHANNEL[kind];
  const on = (medium: Medium, r: ChannelRule): boolean => {
    switch (r) {
      case "never":
        return false;
      case "always":
        return medium === "push" ? hasPushSubscription : true;
      case "if_device":
      case "one_device":
        return hasPushSubscription;
      case "channel":
        return !!row && channels[row]?.[medium] === true && (medium === "email" || hasPushSubscription);
    }
  };
  return {
    pushStatus: on("push", rule.push) ? "PENDING" : "SKIPPED",
    emailStatus: on("email", rule.email) ? "PENDING" : "SKIPPED",
  };
}

/**
 * The kinds a member opted into on a medium (`user_settings."emailOptIns"` / `"pushOptIns"`, §8.10): the channel keys
 * switched on, mapped to their `NotificationKind`.
 */
export function optInKinds(channels: ChannelSwitches, medium: Medium): NotificationKindName[] {
  const out: NotificationKindName[] = [];
  for (const [kind, row] of Object.entries(KIND_CHANNEL) as [NotificationKindName, ChannelKey][]) {
    if (channels[row]?.[medium] === true) out.push(kind);
  }
  return out;
}

/** Back-off of a push retry after a 429/5xx: 1, 5, 15, 60 minutes. */
export const PUSH_RETRY_BACKOFF_SEC = [60, 300, 900, 3600] as const;

export type PushOutcome =
  | { action: "sent"; failures: 0 }
  | { action: "delete_subscription" }
  | { action: "truncate_and_retry_once" }
  | { action: "retry"; failures: number; retryInSec: number; disable: boolean }
  | { action: "failed"; failures: number; disable: boolean };

/**
 * §8.11 per-send policy from the push service's HTTP status: 201 sent (failures reset); 404/410 the subscription is
 * gone; 413 truncate the body and retry once; 429/5xx back off and count a failure; anything else counts a failure
 * without a retry. Five consecutive failures disable the device (`disabledAt`, the page shows `push_off`).
 */
export function pushOutcome(status: number, failuresBefore: number, alreadyTruncated = false): PushOutcome {
  if (status >= 200 && status < 300) return { action: "sent", failures: 0 };
  if (status === 404 || status === 410) return { action: "delete_subscription" };
  const failures = failuresBefore + 1;
  const disable = failures >= PUSH_MAX_FAILURES;
  if (status === 413 && !alreadyTruncated) return { action: "truncate_and_retry_once" };
  if (status === 429 || status >= 500) {
    const retryInSec = PUSH_RETRY_BACKOFF_SEC[Math.min(failures - 1, PUSH_RETRY_BACKOFF_SEC.length - 1)]!;
    return { action: "retry", failures, retryInSec, disable };
  }
  return { action: "failed", failures, disable };
}

/** A notification is SENT on a medium when at least one device accepted it. */
export function pushStatusFromDevices(accepted: number, pending: number): DeliveryStatusName {
  if (accepted > 0) return "SENT";
  return pending > 0 ? "PENDING" : "FAILED";
}
