/**
 * Membership formatting (P10 §8.1, §8.3): dates in the viewer's locale and `User.timeZone`, and the plan-price
 * figures the membership screens and modals print. Pure: no database, no network, no React, so the server view model,
 * the client screens and the unit tests share one implementation.
 *
 * Dates: `Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone })` →
 * "12 Nov 2026" (en-GB), "Nov 12, 2026" (en-US); the short form drops the year when it is the current year in that
 * zone ("21 Oct"). Bad or missing input renders "—" so a half-filled row never throws in a render.
 */
import { BILLING_PLANS, formatPrice } from "./plans";

/** The locale the boards are drawn in ("12 Nov 2026"); callers pass the viewer's own when they know it. */
export const DEFAULT_MEMBERSHIP_LOCALE = "en-GB";
/** Shown for a missing or unparsable date. */
export const NO_DATE = "—";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, timeZone: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone ?? ""}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
      // An unknown zone or locale (a stale `User.timeZone`, a bad Accept-Language) falls back to UTC / en-GB rather
      // than failing the page.
      f = new Intl.DateTimeFormat(DEFAULT_MEMBERSHIP_LOCALE, { ...options, timeZone: "UTC" });
    }
    formatters.set(key, f);
  }
  return f;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "12 Nov 2026" in `locale` and `timeZone`; "—" for bad input. */
export function formatDateLong(
  value: string | Date | null | undefined,
  locale: string = DEFAULT_MEMBERSHIP_LOCALE,
  timeZone?: string,
): string {
  const date = toDate(value);
  if (!date) return NO_DATE;
  return formatter(locale, timeZone, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

/** The calendar year of `date` in `timeZone`. */
function yearIn(date: Date, timeZone: string | undefined): number {
  const part = formatter("en-US", timeZone, { year: "numeric" })
    .formatToParts(date)
    .find((p) => p.type === "year");
  return Number(part?.value ?? date.getUTCFullYear());
}

/** "21 Oct" when the date falls in the current year (in `timeZone`), else the long form; "—" for bad input. */
export function formatDateShort(
  value: string | Date | null | undefined,
  locale: string = DEFAULT_MEMBERSHIP_LOCALE,
  timeZone?: string,
  now: Date = new Date(),
): string {
  const date = toDate(value);
  if (!date) return NO_DATE;
  if (yearIn(date, timeZone) !== yearIn(now, timeZone)) return formatDateLong(date, locale, timeZone);
  return formatter(locale, timeZone, { day: "numeric", month: "short" }).format(date);
}

/** The month name of `value` in `timeZone` ("November"), for "No charge in November"; "—" for bad input. */
export function formatMonthName(
  value: string | Date | null | undefined,
  locale: string = DEFAULT_MEMBERSHIP_LOCALE,
  timeZone?: string,
): string {
  const date = toDate(value);
  if (!date) return NO_DATE;
  return formatter(locale, timeZone, { month: "long" }).format(date);
}

/**
 * "save 17%" (§8.3): `round((1 − yearly / (monthly × 12)) × 100)`, the same rounding as `yearlySavings()` in plans.ts,
 * so the membership screens and the pricing page always print the same figure ($50 vs 12 × $5: 16.67 % → 17 %, the
 * owner's "Save 17%").
 */
export function yearlySavePercent(
  monthlyCents: number = BILLING_PLANS.monthly.priceCents,
  yearlyCents: number = BILLING_PLANS.yearly.priceCents,
): number {
  if (monthlyCents <= 0) return 0;
  return Math.round(((monthlyCents * 12 - yearlyCents) / (monthlyCents * 12)) * 100);
}

/** "works out at $4.17 a month" (§8.3): `ceil(yearly / 12)` cents, rounded up so it is never understated. */
export function yearlyPerMonthCents(yearlyCents: number = BILLING_PLANS.yearly.priceCents): number {
  return Math.ceil(yearlyCents / 12);
}

/** Cents as "$5" / "$4.50" (whole dollars drop ".00"), the price style of every membership screen. */
export function formatPlanPrice(cents: number): string {
  return formatPrice(cents);
}

/** Cents as "$4.17" (always two decimals), for amounts that are not list prices (per-month figures, credits). */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "−" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}
