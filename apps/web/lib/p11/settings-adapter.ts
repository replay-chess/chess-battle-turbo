// Phase 10's Settings pages in Phase 11 copy and links: a cross-phase adapter (FIX-2, verify-2 plan m4 and UI m5).
// In this base only /settings/connected exists (P4); /settings (the hub) and /settings/account are P10's and answer 404
// here. Until P10 merges:
//   - the signed-in /reset-password panel says how to reset today instead of linking to Settings · Account;
//   - the pricing banner's "Go back" never lands on /settings (goBackHref skips it, lib/billing/pricing-state.ts).
// The help answers that name Settings · Account (content/help.ts: delete account, change email, sign out) describe
// P10's screens; the v3 site is switched on only after P10 merges (docs/decisions.md P11-D7).
//
// Swap when P10 merges (hand-back FIX-2 "cross-phase integration"): SETTINGS_ACCOUNT.available = true and
// PAGELESS_SETTINGS empty (pricing-state.test.ts then checks /settings against the app directory as usual).
export const SETTINGS_ACCOUNT = { available: false, href: "/settings/account" } as const satisfies { available: boolean; href: string };

/** Settings paths that have no page in this base (P10 adds them). */
export const PAGELESS_SETTINGS: ReadonlySet<string> = new Set(["/settings"]);
