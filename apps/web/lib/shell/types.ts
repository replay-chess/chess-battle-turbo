// Shell contracts (SPEC 3.4). Changes are additive only.

import type { StoreId } from "../billing/stores/ids";

export type DestinationKey =
  | "home" | "play" | "tournaments" | "train" | "learn" | "legends" | "openings" | "review" | "profile" | "settings"
  // P5 (phase-05 plan §3.2): the Train sections.
  | "train-today" | "bank" | "puzzles"
  // P6 (phase-06 plan §7.8): the Weakness Profile, a Train section.
  | "weakness";

export type ChromeMode = "shell" | "marketing";

/**
 * V3PaymentFailed state (plan §4.5, §8.2): `banner` while access lasts more than 36 h, `last_day` within 36 h,
 * `expired` once the grace period has ended (a non-member, so only the demo user reaches the shell with it).
 * Same thresholds as `/api/me` `entitlement.paymentIssue.state`.
 */
export type PaymentIssueState = "banner" | "last_day" | "expired";

export type ShellUser = {
  referenceId: string;
  name: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  /** "Blitz 1184" (Chess.com blitz, else rapid); uppercased by CSS. null hides the line. */
  ratingLabel: string | null;
  /** Whole days left in an active trial, rounded up, so always >= 1. null when not trialling. */
  trialDaysLeft: number | null;
  /** Subscription status is past_due or on_hold: show the payment-failed banner. */
  paymentFailed: boolean;
  /** ISO timestamp that access lasts until (currentPeriodEnd). */
  paymentFailedUntil: string | null;
  /** The same date preformatted on the server in UTC ("Nov 12"), so SSR and hydration agree. */
  paymentFailedUntilLabel: string | null;
  /**
   * Which payment banner to show (1A·P7). Optional for older callers: when absent, `paymentFailed` means `banner`.
   * null: no payment issue.
   */
  paymentIssueState?: PaymentIssueState | null;
  /** The App Store or Google Play bills the membership: its card is updated there. Absent for a web membership. */
  paymentIssueStore?: StoreId;
  /** The user has a billing provider customer id, so "Manage Billing" (/api/customer-portal) works. */
  hasBillingPortal: boolean;
};
