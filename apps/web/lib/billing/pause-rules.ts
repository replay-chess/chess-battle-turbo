/**
 * Pause rules (P10 D6, §8.4). Pure: the routes (`POST /api/subscription/pause`, `POST /api/subscription/resume
 * {what:"pause"}`) call these with a fresh provider read and the user row, then act on the decision.
 *
 * A pause starts at the end of the paid period (`from = currentPeriodEnd`, so access continues through what was paid
 * for) and lasts one calendar month (`until = addMonthsUtc(from, 1)`); the provider's next charge moves to `until`.
 * One pause per 365 days. `PAUSE_MODE` (`defer` default, `provider` fallback = the provider's own pause, `off`) chooses
 * the executor; the window and the eligibility are the same in `defer` and `provider`.
 */
import type { PauseMode } from "@repo/contracts/http/billing.plain";
import { formatDateLong, formatMonthName } from "./format";

export const DAY_MS = 24 * 60 * 60 * 1000;
/** One pause per this many days (§8.1 `pauseEligible`, §8.4 `paused_recently`). */
export const PAUSE_COOLDOWN_DAYS = 365;

/** `PAUSE_MODE` values (= `PAUSE_MODES` of CT/http/billing.plain.ts; the unit test asserts both lists agree). */
export const PAUSE_MODES = ["defer", "provider", "off"] as const satisfies readonly PauseMode[];
export type { PauseMode };

/**
 * Reads `PAUSE_MODE`; anything unknown is the default `defer`. The plan's original value `dodo` (§8.4 fallback) is
 * read as its provider-neutral name `provider`.
 */
export function parsePauseMode(raw: string | null | undefined): PauseMode {
  const value = raw?.trim().toLowerCase() ?? "";
  if (value === "dodo") return "provider";
  return (PAUSE_MODES as readonly string[]).includes(value) ? (value as PauseMode) : "defer";
}

/** The membership states a pause decision looks at (a subset of `MembershipViewState`). */
export type PauseViewState =
  | "active"
  | "active_yearly"
  | "trial"
  | "trial_cancelled"
  | "cancelling"
  | "switching"
  | "past_due"
  | "legacy"
  | "expired"
  | "free"
  | "paused";

/** What `decidePause` needs from the derived view. */
export interface PauseView {
  state: PauseViewState;
  trial: { active: boolean };
  pause?: { phase: "scheduled" | "active"; from: string; until: string } | null;
}

/** What `decidePause` needs from the user row (after the provider refresh). */
export interface PauseRow {
  lastPausedAt: Date | null;
  currentPeriodEnd: Date | null;
}

export type PauseRejection =
  | "trial_active"
  | "already_cancelling"
  | "past_due"
  | "already_paused"
  | "paused_recently"
  | "not_active";

export type PauseDecision =
  | { ok: true; from: Date; until: Date; newNextBillingDate: Date }
  | { ok: false; reason: PauseRejection };

/**
 * Adds calendar months in UTC keeping the day of month, clamped to the target month's last day (Jan 31 + 1 →
 * Feb 28, or Feb 29 in a leap year); the time of day is kept. Negative `months` go back.
 */
export function addMonthsUtc(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(date.getUTCDate(), lastDay);
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      day,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

/** True when the last pause began less than 365 days before `now`. */
export function pausedRecently(lastPausedAt: Date | null, now: Date): boolean {
  return !!lastPausedAt && now.getTime() - lastPausedAt.getTime() < PAUSE_COOLDOWN_DAYS * DAY_MS;
}

/** The states a pause can start from. */
const PAUSABLE: ReadonlySet<PauseViewState> = new Set(["active", "active_yearly", "legacy"]);

/**
 * `pauseEligible` (§8.1): a paid, not-cancelling membership that has not paused in the last 365 days, while pausing
 * is switched on. `knownProduct` is false for a subscription on a product we do not sell (shown as `legacy`, §4.17:
 * the pause offer is hidden for "legacy with an unknown product").
 */
export function isPauseEligible(input: {
  state: PauseViewState;
  cancelAtPeriodEnd: boolean;
  lastPausedAt: Date | null;
  currentPeriodEnd: Date | null;
  mode: PauseMode;
  knownProduct?: boolean;
  now: Date;
}): boolean {
  if (input.mode === "off") return false;
  if (!PAUSABLE.has(input.state)) return false;
  if (input.cancelAtPeriodEnd) return false;
  if (input.knownProduct === false) return false;
  if (!input.currentPeriodEnd) return false;
  return !pausedRecently(input.lastPausedAt, input.now);
}

/** §8.4 `decidePause`, in the plan's precedence order. */
export function decidePause(v: PauseView, row: PauseRow, now: Date): PauseDecision {
  if (v.trial.active) return { ok: false, reason: "trial_active" };
  if (v.state === "cancelling") return { ok: false, reason: "already_cancelling" };
  if (v.state === "past_due") return { ok: false, reason: "past_due" };
  if (v.state === "paused") return { ok: false, reason: "already_paused" };
  if (pausedRecently(row.lastPausedAt, now)) return { ok: false, reason: "paused_recently" };
  if (!PAUSABLE.has(v.state) || !row.currentPeriodEnd) return { ok: false, reason: "not_active" };
  const from = row.currentPeriodEnd;
  const until = addMonthsUtc(from, 1);
  return { ok: true, from, until, newNextBillingDate: until };
}

export type UnpauseDecision =
  | {
      ok: true;
      /** `cancel_pause` (scheduled phase): put the provider's next charge back on `from`, drop the edge jobs. */
      kind: "cancel_pause";
      nextBillingDate: Date;
      clearWindow: true;
      deleteEdgeJobs: true;
    }
  | {
      ok: true;
      /**
       * `resume_now` (active phase): clear the local window so access returns at once; the provider's next charge
       * stays on `until` (the member gets the rest of the paused month free, no surprise charge).
       */
      kind: "resume_now";
      keepNextBillingDate: Date;
      clearWindow: true;
      deleteEdgeJobs: true;
    }
  | { ok: false; reason: "not_paused" };

/** Which pause is set, read from the row's window (scheduled before `from`, active inside `[from, until)`). */
export function pausePhase(window: { pausedFrom: Date | null; pausedUntil: Date | null }, now: Date): "scheduled" | "active" | null {
  const { pausedFrom, pausedUntil } = window;
  if (!pausedFrom || !pausedUntil) return null;
  if (now.getTime() >= pausedUntil.getTime()) return null;
  return now.getTime() < pausedFrom.getTime() ? "scheduled" : "active";
}

/** §8.4 Cancel pause (scheduled) / Resume now (active). */
export function decideUnpause(
  window: { pausedFrom: Date | null; pausedUntil: Date | null },
  now: Date,
): UnpauseDecision {
  const phase = pausePhase(window, now);
  if (phase === "scheduled") {
    return { ok: true, kind: "cancel_pause", nextBillingDate: window.pausedFrom!, clearWindow: true, deleteEdgeJobs: true };
  }
  if (phase === "active") {
    return { ok: true, kind: "resume_now", keepNextBillingDate: window.pausedUntil!, clearWindow: true, deleteEdgeJobs: true };
  }
  return { ok: false, reason: "not_paused" };
}

/**
 * The `MEMBERSHIP_PAUSE_EDGE` jobs a pause enqueues (§8.4 step 4): `start` at `from`, `end` at `until + 6 h` (the
 * provider renews by itself at `until`; the end job only refreshes when the window is still set by then).
 */
export const PAUSE_END_EDGE_DELAY_MS = 6 * 60 * 60 * 1000;
export function pauseEdgeJobs(from: Date, until: Date): { edge: "start" | "end"; runAt: Date }[] {
  return [
    { edge: "start", runAt: from },
    { edge: "end", runAt: new Date(until.getTime() + PAUSE_END_EDGE_DELAY_MS) },
  ];
}

/**
 * The values the pause copy interpolates (§8.4 "No charge in {month(from, tz)}", "Everything resumes on
 * {date(until)}"): the skipped charge is the one on `from`, so the month is `from`'s month in the member's zone.
 * The sentences themselves live in the membership copy module.
 */
export function pauseCopyValues(
  window: { from: Date | string; until: Date | string },
  locale?: string,
  timeZone?: string,
): { skippedMonth: string; fromDate: string; resumesOn: string } {
  return {
    skippedMonth: formatMonthName(window.from, locale, timeZone),
    fromDate: formatDateLong(window.from, locale, timeZone),
    resumesOn: formatDateLong(window.until, locale, timeZone),
  };
}
