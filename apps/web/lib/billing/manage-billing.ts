// Where "Manage Billing" goes (pricing for a member, the contact page's billing line). Phase 11 shipped this as a
// cross-phase adapter pointing at today's billing portal route (GET /api/customer-portal: the member's own customer,
// resolved server side; no customer yet → /pricing), a document navigation in a new tab. Phase 10 (WP4, the P11 swap)
// makes it flag-aware: with `account-v3` on it is the Settings › Membership page (an app page, a client-side Link);
// with the flag off it is exactly today's value. Client callers use `useManageBilling()` (./useManageBilling.ts).
import { MEMBERSHIP_PATH } from "@repo/contracts/http/billing.plain";

export type ManageBilling = { href: string; external: boolean };

/** Today's value (account-v3 off). */
export const MANAGE_BILLING = { href: "/api/customer-portal", external: true } as const satisfies ManageBilling;

/** P10: the membership page while `account-v3` is on. */
export const MANAGE_BILLING_V3 = { href: MEMBERSHIP_PATH, external: false } as const satisfies ManageBilling;

/** The Manage Billing target for a viewer with `account-v3` on or off. */
export function manageBilling(accountV3: boolean): ManageBilling {
  return accountV3 ? MANAGE_BILLING_V3 : MANAGE_BILLING;
}
