// The Membership page's queries and mutations (phase-10 plan §5.1, §5.2 "Membership page and modals", §5.5). Through
// `api()` (envelope, error reactions); types only from the contracts, so no zod reaches the page's chunks (AP-12).
// Every billing action sends an Idempotency-Key where the route requires one; none is optimistic: the answer's
// `membership` is written into `qk.billing.membership()` and the viewer's entitlement is re-read.
import type {
  BillingDetails,
  ChangePlanData,
  MembershipActionData,
  MembershipOnlyData,
  MembershipView,
  PaymentMethodData,
  PlanChangePreviewData,
  PortalData,
} from "@repo/contracts/http/billing";
import type { CancelFeedback, CancelOffer } from "@repo/contracts/http/billing.plain";
import { PLAN_PREVIEW_TIMEOUT_MS } from "@repo/contracts/http/billing.plain";
import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { qk } from "@/lib/api/keys";

export type SwitchTarget = "monthly" | "yearly";

/** Errors the dialogs show in place (no toast, no paywall redirect). */
export const INLINE_META = { errorUi: "inline", paywall: "inline", rateLimitUi: "inline" } as const;

/** BIL-3 (DB only; ETag → 304 when unchanged). */
export const membershipQuery = (initial?: MembershipView) =>
  queryOptions({
    queryKey: qk.billing.membership(),
    queryFn: async ({ signal }) => (await api("/api/billing/membership", { signal })).data as unknown as MembershipView,
    ...(initial ? { initialData: initial, initialDataUpdatedAt: Date.now() } : {}),
    staleTime: 5 * 60_000,
    meta: { errorUi: "inline" },
  });

/** BIL-4: its own skeleton; a provider timeout answers the degraded body (200). */
export const detailsQuery = () =>
  queryOptions({
    queryKey: qk.billing.details(),
    queryFn: async ({ signal }) => (await api("/api/billing/details", { signal, timeoutMs: 10_000 })).data as unknown as BillingDetails,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { errorUi: "inline" },
  });

/** BIL-8 with the 4 s client timeout (→ `preview_unavailable` with the local estimate). */
export const previewQuery = (to: SwitchTarget) =>
  queryOptions({
    queryKey: qk.billing.preview(to),
    queryFn: async ({ signal }) =>
      (await api("/api/subscription/change-plan/preview", { method: "POST", body: { plan: to }, signal, timeoutMs: PLAN_PREVIEW_TIMEOUT_MS })).data as unknown as PlanChangePreviewData,
    staleTime: 60_000,
    retry: false,
    meta: INLINE_META,
  });

export async function changePlan(to: SwitchTarget, idempotencyKey: string): Promise<ChangePlanData> {
  return (await api("/api/subscription/change-plan", { method: "POST", body: { plan: to }, idempotencyKey, timeoutMs: 30_000 })).data as unknown as ChangePlanData;
}

export async function cancelPlanChange(): Promise<MembershipOnlyData> {
  return (await api("/api/subscription/change-plan", { method: "DELETE", timeoutMs: 30_000 })).data as unknown as MembershipOnlyData;
}

export async function cancelMembership(body: { feedback: CancelFeedback; comment?: string; offerShown: CancelOffer }): Promise<MembershipActionData> {
  return (await api("/api/subscription/cancel", { method: "POST", body, timeoutMs: 30_000 })).data as unknown as MembershipActionData;
}

export async function resumeMembership(what: "cancellation" | "pause"): Promise<MembershipActionData> {
  return (await api("/api/subscription/resume", { method: "POST", body: { what }, timeoutMs: 30_000 })).data as unknown as MembershipActionData;
}

export async function pauseMembership(idempotencyKey: string): Promise<MembershipActionData> {
  return (await api("/api/subscription/pause", { method: "POST", body: { months: 1 }, idempotencyKey, timeoutMs: 30_000 })).data as unknown as MembershipActionData;
}

export async function paymentMethodLink(idempotencyKey: string): Promise<PaymentMethodData> {
  return (await api("/api/subscription/payment-method", { method: "POST", body: {}, idempotencyKey, timeoutMs: 30_000 })).data as unknown as PaymentMethodData;
}

export async function portalLink(): Promise<PortalData> {
  return (await api("/api/billing/portal", { method: "POST", body: {}, timeoutMs: 30_000 })).data as unknown as PortalData;
}

/** BIL-15: one refresh after a provider return (`?payment=updated`). */
export async function refreshMembership(): Promise<{ membership?: MembershipView }> {
  return (await api("/api/billing/refresh", { method: "POST", body: {}, timeoutMs: 15_000 })).data as unknown as { membership?: MembershipView };
}

/** An action's answer into the caches: the view now, the viewer's entitlement and the billing card soon. */
export function adoptMembership(qc: QueryClient, membership: MembershipView | undefined): void {
  if (membership) qc.setQueryData(qk.billing.membership(), membership);
  void qc.invalidateQueries({ queryKey: qk.me() });
  void qc.invalidateQueries({ queryKey: qk.billing.details() });
}

/** A UUID v4 per click (the billing routes refuse anything else). */
export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}
