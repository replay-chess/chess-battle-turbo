// Where "Manage Billing" goes (pricing for a member, the contact page's billing line). Cross-phase adapter, FIX-1
// (verify-1 plan M5): P10's Settings · Membership page (/settings/membership) is not in this base, so until it merges
// the link opens today's billing portal route (GET /api/customer-portal: the member's own customer, resolved server
// side; no customer yet → /pricing), as the legacy pricing card and the account menu do. It is a document navigation
// (an API route, not a page), so it is a plain <a> in a new tab, never a client-side Link.
//
// Swap when P10 merges (hand-back FIX-1 "cross-phase integration"): href "/settings/membership", external false.
export const MANAGE_BILLING = { href: "/api/customer-portal", external: true } as const satisfies { href: string; external: boolean };
