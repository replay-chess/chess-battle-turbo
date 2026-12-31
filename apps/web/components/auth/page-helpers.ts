// Server helpers of the (auth) pages (phase-11 plan S11–S15, D5): the query values, the return path and its target,
// the close-X destination. Server only (the catalogue adapter behind resolveReturnTarget).
import "server-only";
import { cookies, headers } from "next/headers";
import type { ReturnTarget } from "@repo/contracts/http/return-target";
import { classify } from "@/lib/auth/route-classes";
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { resolveReturnTarget } from "@/lib/navigation/return-target.server";
import { returnPathFromParam } from "@/lib/navigation/return-to";
import { firstTouchFromCookieValue, type FirstTouch } from "@/lib/auth/signup-source";

export type AuthSearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The first value of a query parameter, or "". */
export function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

/** An email to prefill: trimmed, ≤ 254 chars, one `@`; anything else is dropped. */
export function prefillEmail(v: string | string[] | undefined): string {
  const s = one(v).trim();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(s) ? s : "";
}

/**
 * The safe return path of `redirect_url` and its target (a failed lookup never breaks the page: no target). Clerk's
 * middleware redirect writes `redirect_url` as an absolute URL of this host; it counts as its path (returnPathFromParam).
 */
export async function returnOf(sp: Record<string, string | string[] | undefined>): Promise<{ returnPath: string | null; target: ReturnTarget | null }> {
  const returnPath = returnPathFromParam(one(sp.redirect_url), (await headers()).get("host"));
  if (!returnPath) return { returnPath: null, target: null };
  try {
    return { returnPath, target: await resolveReturnTarget(returnPath) };
  } catch {
    return { returnPath, target: null };
  }
}

/** The close X (phones, iPad portrait): the public page the visitor came from, else the landing page. */
export function closeHrefFor(returnPath: string | null): string {
  if (!returnPath) return "/";
  const cls = classify(returnPath.split(/[?#]/, 1)[0] ?? "/");
  return cls === "public" || cls === "public_static" ? returnPath : "/";
}

/** "7 days free, then $5 a month or $50 a year. A card is needed at checkout; one trial per person." (plan S12) */
export function signUpPriceLine(): string {
  return `${TRIAL_DAYS} days free, then ${formatPrice(BILLING_PLANS.monthly.priceCents)} a month or ${formatPrice(BILLING_PLANS.yearly.priceCents)} a year. A card is needed at checkout; one trial per person.`;
}

/**
 * fix-r28: the visitor's first-touch values (campaign and referring host) from the `rc_ft` cookie, which is written only
 * after analytics consent (lib/consent/apply.ts). No cookie (no consent, or a first visit) → nothing.
 */
export async function firstTouchOfRequest(): Promise<FirstTouch> {
  try {
    const raw = (await cookies()).get("rc_ft")?.value;
    return raw ? firstTouchFromCookieValue(safeDecode(raw)) : {};
  } catch {
    return {};
  }
}

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return "";
  }
}
